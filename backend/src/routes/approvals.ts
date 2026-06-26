import { Router, Request, Response } from 'express';
import { query } from '../db-mysql';
import { sendEmail, sendApprovalNotification, sendRejectionNotification } from '../services/emailService';
import { classifyRejectionComments } from '../services/rejectionTaxonomyService';
import { buildResubmissionChecklist } from '../services/resubmissionChecklistService';
import { generateResubmissionUpdateChecklist } from '../services/aiService';
import { logAuditEvent } from '../services/auditService';

export const approvalsRouter = Router();

function checklistItemsFromTexts(texts: string[]) {
  return texts
    .map((text, index) => String(text || '').trim())
    .filter(Boolean)
    .map((text, index) => {
      const slug = text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '')
        .slice(0, 28);
      return {
        id: slug ? `ai-${index + 1}-${slug}` : `ai-${index + 1}`,
        text,
        status: 'pending' as const,
      };
    });
}

function parseCcEmails(value: unknown): string[] {
  if (!value) {
    return [];
  }

  try {
    const parsed = Array.isArray(value) ? value : JSON.parse(String(value));
    if (!Array.isArray(parsed)) {
      return [];
    }

    const seen = new Set<string>();
    const emails: string[] = [];
    for (const entry of parsed) {
      const email = String(entry || '').trim().toLowerCase();
      if (!email || seen.has(email)) {
        continue;
      }
      seen.add(email);
      emails.push(email);
    }
    return emails;
  } catch {
    return [];
  }
}

type KpiApprovalRow = {
  id: string;
  status: string;
  approver_id: string;
  created_at: string;
  approved_at?: string;
  signoff_document_id: string;
  project_id: string;
};

type KpiSignoffRow = {
  id: string;
  status: string;
  created_at: string;
  updated_at: string;
  risk_level?: string;
};

const toMs = (value: unknown): number | null => {
  if (!value) return null;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
};

const avgHours = (durationsMs: number[]): number | null => {
  if (durationsMs.length === 0) return null;
  const avgMs = durationsMs.reduce((sum, v) => sum + v, 0) / durationsMs.length;
  return Number((avgMs / (1000 * 60 * 60)).toFixed(2));
};

type DelayRiskLevel = 'low' | 'medium' | 'high';

interface DelayRiskItem {
  signoffId: string;
  projectId: string;
  projectTitle: string;
  riskLevel: string;
  pendingApprovals: number;
  maxPendingAgeHours: number;
  avgPendingAgeHours: number;
  reminderCount: number;
  rejectedCount: number;
  score: number;
  predictedDelayRisk: DelayRiskLevel;
  factors: string[];
}

const riskWeight = (level: string): number => {
  const normalized = String(level || 'low').toLowerCase();
  if (normalized === 'high') return 25;
  if (normalized === 'medium') return 12;
  return 0;
};

const classifyDelayRisk = (score: number): DelayRiskLevel => {
  if (score >= 70) return 'high';
  if (score >= 40) return 'medium';
  return 'low';
};

// GET - Predictive delay risk indicators for pending sign-offs
approvalsRouter.get('/kpi/predictive-delay-risk', async (req: Request, res: Response) => {
  try {
    const daysRaw = Number(req.query.days || 30);
    const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(Math.floor(daysRaw), 365) : 30;
    const projectId = req.query.projectId as string | undefined;

    let sql = `
      SELECT sd.id as signoff_id,
             sd.project_id,
             sd.project_title,
             sd.risk_level,
             a.id as approval_id,
             a.status as approval_status,
             a.created_at as approval_created_at,
             a.reminder_count,
             a.rejection_category
      FROM signoff_documents sd
      JOIN approvals a ON a.signoff_document_id = sd.id
      WHERE sd.created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
    `;

    const params: unknown[] = [days];
    if (projectId) {
      sql += ' AND sd.project_id = ?';
      params.push(projectId);
    }

    const result = await query(sql, params);
    const rows = result.rows as Array<Record<string, unknown>>;

    const grouped: Record<string, DelayRiskItem> = {};
    const nowMs = Date.now();

    for (const row of rows) {
      const signoffId = String(row.signoff_id || '');
      if (!signoffId) continue;

      if (!grouped[signoffId]) {
        grouped[signoffId] = {
          signoffId,
          projectId: String(row.project_id || ''),
          projectTitle: String(row.project_title || ''),
          riskLevel: String(row.risk_level || 'low'),
          pendingApprovals: 0,
          maxPendingAgeHours: 0,
          avgPendingAgeHours: 0,
          reminderCount: 0,
          rejectedCount: 0,
          score: 0,
          predictedDelayRisk: 'low',
          factors: [],
        };
      }

      const item = grouped[signoffId];
      const approvalStatus = String(row.approval_status || '');
      const reminderCount = Number(row.reminder_count || 0);
      if (Number.isFinite(reminderCount) && reminderCount > 0) {
        item.reminderCount += reminderCount;
      }

      if (approvalStatus === 'rejected' || row.rejection_category) {
        item.rejectedCount += 1;
      }

      if (approvalStatus === 'pending') {
        item.pendingApprovals += 1;
        const createdMs = toMs(row.approval_created_at);
        if (createdMs !== null) {
          const ageHours = (nowMs - createdMs) / (1000 * 60 * 60);
          if (ageHours > item.maxPendingAgeHours) {
            item.maxPendingAgeHours = ageHours;
          }
          item.avgPendingAgeHours += ageHours;
        }
      }
    }

    const predictions: DelayRiskItem[] = Object.values(grouped)
      .filter((item) => item.pendingApprovals > 0)
      .map((item) => {
        if (item.pendingApprovals > 0) {
          item.avgPendingAgeHours = Number((item.avgPendingAgeHours / item.pendingApprovals).toFixed(2));
          item.maxPendingAgeHours = Number(item.maxPendingAgeHours.toFixed(2));
        }

        let score = 0;
        const factors: string[] = [];

        score += riskWeight(item.riskLevel);
        if (String(item.riskLevel).toLowerCase() !== 'low') {
          factors.push(`base-risk:${String(item.riskLevel).toLowerCase()}`);
        }

        if (item.maxPendingAgeHours >= 72) {
          score += 30;
          factors.push('pending-age:>=72h');
        } else if (item.maxPendingAgeHours >= 48) {
          score += 22;
          factors.push('pending-age:>=48h');
        } else if (item.maxPendingAgeHours >= 24) {
          score += 12;
          factors.push('pending-age:>=24h');
        }

        if (item.pendingApprovals >= 3) {
          score += 15;
          factors.push('pending-approvals:>=3');
        } else if (item.pendingApprovals === 2) {
          score += 8;
          factors.push('pending-approvals:2');
        }

        if (item.reminderCount >= 3) {
          score += 20;
          factors.push('reminders:>=3');
        } else if (item.reminderCount >= 1) {
          score += 10;
          factors.push('reminders:1+');
        }

        if (item.rejectedCount >= 1) {
          score += 15;
          factors.push('rejection-history:yes');
        }

        item.score = Math.min(100, score);
        item.predictedDelayRisk = classifyDelayRisk(item.score);
        item.factors = factors;
        return item;
      })
      .sort((a, b) => b.score - a.score);

    const summary = {
      totalMonitored: predictions.length,
      high: predictions.filter((p) => p.predictedDelayRisk === 'high').length,
      medium: predictions.filter((p) => p.predictedDelayRisk === 'medium').length,
      low: predictions.filter((p) => p.predictedDelayRisk === 'low').length,
    };

    res.json({
      windowDays: days,
      summary,
      predictions,
    });
  } catch (error) {
    console.error('Error fetching predictive delay risk indicators:', error);
    res.status(500).json({ error: 'Failed to fetch predictive delay risk indicators' });
  }
});

// GET - Approval KPI summary for operational dashboards
approvalsRouter.get('/kpi/summary', async (req: Request, res: Response) => {
  try {
    const daysRaw = Number(req.query.days || 30);
    const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(Math.floor(daysRaw), 365) : 30;
    const projectId = req.query.projectId as string | undefined;
    let approvalsSql = `
      SELECT a.id, a.status, a.approver_id, a.created_at, a.approved_at,
             a.signoff_document_id, sd.project_id
      FROM approvals a
      JOIN signoff_documents sd ON sd.id = a.signoff_document_id
      WHERE a.created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
    `;
    const approvalsParams: unknown[] = [days];
    if (projectId) {
      approvalsSql += ' AND sd.project_id = ?';
      approvalsParams.push(projectId);
    }

    let signoffsSql = `
      SELECT sd.id, sd.status, sd.created_at, sd.updated_at, sd.risk_level
      FROM signoff_documents sd
      WHERE sd.created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
    `;
    const signoffsParams: unknown[] = [days];
    if (projectId) {
      signoffsSql += ' AND sd.project_id = ?';
      signoffsParams.push(projectId);
    }

    const approvalsResult = await query(approvalsSql, approvalsParams);
    const approvals = approvalsResult.rows as unknown as KpiApprovalRow[];
    const signoffsResult = await query(signoffsSql, signoffsParams);
    const signoffs = signoffsResult.rows as unknown as KpiSignoffRow[];

    const totalApprovals = approvals.length;
    const approvedCount = approvals.filter((a) => a.status === 'approved').length;
    const rejectedCount = approvals.filter((a) => a.status === 'rejected').length;
    const pendingCount = approvals.filter((a) => a.status === 'pending').length;

    const totalSignoffs = signoffs.length;
    const approvedSignoffs = signoffs.filter((s) => s.status === 'approved').length;
    const rejectedSignoffs = signoffs.filter((s) => s.status === 'rejected').length;
    const pendingSignoffs = signoffs.filter((s) => s.status === 'pending_approval').length;

    const approvalLeadTimesMs: number[] = approvals
      .filter((a) => a.status === 'approved')
      .map((a) => {
        const start = toMs(a.created_at);
        const end = toMs(a.approved_at);
        return start !== null && end !== null ? end - start : null;
      })
      .filter((value): value is number => value !== null && value >= 0);

    const signoffCycleTimesMs: number[] = signoffs
      .filter((s) => s.status === 'approved' || s.status === 'rejected')
      .map((s) => {
        const start = toMs(s.created_at);
        const end = toMs(s.updated_at);
        return start !== null && end !== null ? end - start : null;
      })
      .filter((value): value is number => value !== null && value >= 0);

    const pendingAgesMs: number[] = approvals
      .filter((a) => a.status === 'pending')
      .map((a) => {
        const start = toMs(a.created_at);
        return start !== null ? Date.now() - start : null;
      })
      .filter((value): value is number => value !== null && value >= 0);

    const riskBreakdown: Record<string, number> = {};
    for (const signoff of signoffs) {
      const key = String(signoff.risk_level || 'low').toLowerCase();
      riskBreakdown[key] = (riskBreakdown[key] || 0) + 1;
    }

    const perProject: Record<string, { approvals: number; approved: number; rejected: number; pending: number }> = {};
    for (const row of approvals) {
      const projectKey = String(row.project_id || 'unknown');
      if (!perProject[projectKey]) {
        perProject[projectKey] = { approvals: 0, approved: 0, rejected: 0, pending: 0 };
      }
      perProject[projectKey].approvals += 1;
      if (row.status === 'approved') perProject[projectKey].approved += 1;
      if (row.status === 'rejected') perProject[projectKey].rejected += 1;
      if (row.status === 'pending') perProject[projectKey].pending += 1;
    }

    res.json({
      windowDays: days,
      totals: {
        approvals: totalApprovals,
        signoffs: totalSignoffs,
      },
      approvalStatus: {
        approved: approvedCount,
        rejected: rejectedCount,
        pending: pendingCount,
        approvalRate: totalApprovals > 0 ? Number(((approvedCount / totalApprovals) * 100).toFixed(2)) : 0,
        rejectionRate: totalApprovals > 0 ? Number(((rejectedCount / totalApprovals) * 100).toFixed(2)) : 0,
      },
      signoffStatus: {
        approved: approvedSignoffs,
        rejected: rejectedSignoffs,
        pendingApproval: pendingSignoffs,
        completionRate: totalSignoffs > 0
          ? Number((((approvedSignoffs + rejectedSignoffs) / totalSignoffs) * 100).toFixed(2))
          : 0,
      },
      cycleTimesHours: {
        approvalLeadTimeAvg: avgHours(approvalLeadTimesMs),
        signoffCycleTimeAvg: avgHours(signoffCycleTimesMs),
        pendingApprovalAgeAvg: avgHours(pendingAgesMs),
      },
      riskBreakdown,
      perProject,
    });
  } catch (error) {
    console.error('Error fetching approval KPI summary:', error);
    res.status(500).json({ error: 'Failed to fetch approval KPI summary' });
  }
});

// GET - Rejection analytics summary
approvalsRouter.get('/rejection-analytics', async (req: Request, res: Response) => {
  try {
    const daysRaw = Number(req.query.days || 30);
    const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(Math.floor(daysRaw), 365) : 30;
    const projectId = req.query.projectId as string | undefined;

    let sql = `
      SELECT a.id, a.created_at, a.rejection_category, a.rejection_severity,
             a.rejection_tags, a.rejection_summary, a.signoff_document_id,
             sd.project_id, sd.project_title
      FROM approvals a
      JOIN signoff_documents sd ON a.signoff_document_id = sd.id
      WHERE a.status = 'rejected'
        AND a.created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
    `;
    const params: unknown[] = [days];

    if (projectId) {
      sql += ' AND sd.project_id = ?';
      params.push(projectId);
    }

    sql += ' ORDER BY a.created_at DESC';

    const result = await query(sql, params);
    const rows = result.rows as Array<Record<string, unknown>>;

    const byCategory: Record<string, number> = {};
    const bySeverity: Record<string, number> = {};
    const trendByDate: Record<string, number> = {};
    const tagCounts: Record<string, number> = {};
    const summaryCounts: Record<string, number> = {};

    for (const row of rows) {
      const category = String(row.rejection_category || 'other');
      const severity = String(row.rejection_severity || 'unknown');
      const createdAt = String(row.created_at || '');
      const dateKey = createdAt ? createdAt.slice(0, 10) : 'unknown';
      const summary = String(row.rejection_summary || '').trim();

      byCategory[category] = (byCategory[category] || 0) + 1;
      bySeverity[severity] = (bySeverity[severity] || 0) + 1;
      trendByDate[dateKey] = (trendByDate[dateKey] || 0) + 1;

      if (summary) {
        summaryCounts[summary] = (summaryCounts[summary] || 0) + 1;
      }

      try {
        const tags = row.rejection_tags ? JSON.parse(String(row.rejection_tags)) : [];
        if (Array.isArray(tags)) {
          for (const tag of tags) {
            const key = String(tag || '').trim().toLowerCase();
            if (!key) continue;
            tagCounts[key] = (tagCounts[key] || 0) + 1;
          }
        }
      } catch {
        // Ignore malformed tag payloads for analytics aggregation.
      }
    }

    const topTags = Object.entries(tagCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([tag, count]) => ({ tag, count }));

    const topSummaries = Object.entries(summaryCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([summary, count]) => ({ summary, count }));

    const trend = Object.entries(trendByDate)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, count]) => ({ date, count }));

    res.json({
      windowDays: days,
      totalRejections: rows.length,
      byCategory,
      bySeverity,
      trend,
      topTags,
      topSummaries,
    });
  } catch (error) {
    console.error('Error fetching rejection analytics:', error);
    res.status(500).json({ error: 'Failed to fetch rejection analytics' });
  }
});

// GET - Pending approvals for a user
approvalsRouter.get('/pending/:userId', async (req: Request, res: Response) => {
  try {
    const result = await query(
      `SELECT a.*, sd.project_title, sd.sprint_name, sd.document_path, p.name as project_name
       FROM approvals a
       JOIN signoff_documents sd ON a.signoff_document_id = sd.id
       JOIN projects p ON sd.project_id = p.id
       WHERE a.approver_id = ? AND a.status = 'pending' AND sd.status = 'pending_approval'
       ORDER BY a.created_at DESC`,
      [req.params.userId]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching pending approvals:', error);
    res.status(500).json({ error: 'Failed to fetch pending approvals' });
  }
});

// POST - Approve a sign-off document
approvalsRouter.post('/:approvalId/approve', async (req: Request, res: Response) => {
  const { comments } = req.body;

  try {
    const approvalContextResult = await query(
      `SELECT a.id, a.status, a.signoff_document_id, a.approver_id, sd.status as signoff_status
       FROM approvals a
       JOIN signoff_documents sd ON sd.id = a.signoff_document_id
       WHERE a.id = ?`,
      [req.params.approvalId]
    );

    if (approvalContextResult.rows.length === 0) {
      return res.status(404).json({ error: 'Approval not found' });
    }

    const approvalContext = approvalContextResult.rows[0] as Record<string, unknown>;
    const signoffDocumentId = String(approvalContext.signoff_document_id || '');
    const currentApprovalStatus = String(approvalContext.status || '');
    const currentSignoffStatus = String(approvalContext.signoff_status || '');

    if (currentSignoffStatus !== 'pending_approval') {
      return res.status(409).json({ error: 'This sign-off was already finalized. Approve/reject is allowed only once.' });
    }

    if (currentApprovalStatus !== 'pending') {
      return res.status(409).json({ error: 'This approval entry was already processed.' });
    }

    const priorDecisionResult = await query(
      `SELECT id, status, approver_id, approved_at
       FROM approvals
       WHERE signoff_document_id = ? AND status IN ('approved', 'rejected')
       ORDER BY approved_at ASC, created_at ASC
       LIMIT 1`,
      [signoffDocumentId]
    );

    if (priorDecisionResult.rows.length > 0) {
      const priorDecision = priorDecisionResult.rows[0] as Record<string, unknown>;
      return res.status(409).json({
        error: `This sign-off was already ${String(priorDecision.status || 'processed')} by another approver and cannot be changed.`,
      });
    }

    // Update approval status
    await query(
      `UPDATE approvals SET status = 'approved', approved_at = CURRENT_TIMESTAMP, comments = ?
       WHERE id = ? AND status = 'pending'`,
      [comments, req.params.approvalId]
    );

    // Fetch the updated approval
    const result = await query(
      `SELECT * FROM approvals WHERE id = ?`,
      [req.params.approvalId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Approval not found or already processed' });
    }

    const approval = result.rows[0] as Record<string, unknown>;

    if (String(approval.status || '') !== 'approved') {
      return res.status(409).json({ error: 'This sign-off was already finalized by another approver.' });
    }

    // For multiple approvers: ANY approval marks the document as approved
    // Update document status immediately on first approval
    await query(
      `UPDATE signoff_documents
       SET status = 'approved', updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = 'pending_approval'`,
      [approval.signoff_document_id]
    );

    // Send approval notification email to the creator (in reply to original)
    let approverName = 'Approver';
    let approverSignature = '';
    try {
      const docResult = await query(
        `SELECT sd.project_title, sd.created_by, sd.cc_emails, sd.thread_message_id, u.name as creator_name, u.email as creator_email
         FROM signoff_documents sd JOIN users u ON sd.created_by = u.id
         WHERE sd.id = ?`,
        [approval.signoff_document_id]
      );
      
      if (docResult.rows.length > 0) {
        const doc = docResult.rows[0] as Record<string, string>;
        const ccEmails = parseCcEmails((doc as Record<string, unknown>).cc_emails);
        const approversResult = await query(
  `SELECT u.email
   FROM approvals a
   JOIN users u ON a.approver_id = u.id
   WHERE a.signoff_document_id = ?`,
  [approval.signoff_document_id]
);
        const approverEmails = approversResult.rows
  .map((row: any) => row.email)
  .filter(Boolean);
        const approverResult = await query('SELECT name, email, email_signature FROM users WHERE id = ?', [approval.approver_id]);
        approverName = (approverResult.rows[0] as Record<string, string>)?.name || 'Approver';
        approverSignature = (approverResult.rows[0] as Record<string, string>)?.email_signature || '';

        // Get the original message ID for threading (try multiple sources)
        let originalMessageId = String((doc as Record<string, unknown>).thread_message_id || '');

        if (!originalMessageId) {
          originalMessageId = String((approval.message_id as string) || '');
        }

        if (!originalMessageId) {
          const messageIdResult = await query(
            `SELECT message_id FROM approvals WHERE id = ?`,
            [req.params.approvalId]
          );
          originalMessageId = String((messageIdResult.rows[0] as Record<string, unknown>)?.message_id || '');
        }

        if (!originalMessageId) {
          const submissionMessageResult = await query(
            `SELECT message_id FROM submissions WHERE signoff_document_id = ? AND message_id IS NOT NULL AND TRIM(message_id) <> '' ORDER BY sent_date ASC LIMIT 1`,
            [approval.signoff_document_id]
          );
          originalMessageId = String((submissionMessageResult.rows[0] as Record<string, unknown>)?.message_id || '');
        }

        // Send reply using original message ID for threading
        try {
          const emailResult = await sendApprovalNotification(
            approverEmails,
            doc.creator_email,
            doc.creator_name,
            approverName,
            doc.project_title,
            originalMessageId,
            approverSignature,
            ccEmails
          );
          console.log('[Approvals] Approval notification sent to creator:', doc.creator_email, 'messageId:', emailResult.messageId, 'threadedTo:', originalMessageId || '(new thread)');
        } catch (emailErr) {
          console.warn('[Approvals] Approval notification email failed (non-fatal):', (emailErr as Error).message);
        }

        // Update ALL submission rows for this document to approved
        // (document-level decision — one approval marks the whole doc approved)
        await query(
          `UPDATE submissions SET status = 'approved', approval_date = CURRENT_TIMESTAMP,
           approved_by_name = ? WHERE signoff_document_id = ?`,
          [approverName, approval.signoff_document_id]
        );
      }
    } catch (emailErr) {
      console.warn('[Approvals] Approval notification processing failed (non-fatal):', (emailErr as Error).message);
    }

    logAuditEvent({
      eventType: 'approval.approved',
      entityType: 'signoff_document',
      entityId: String(approval.signoff_document_id),
      actorId: String(approval.approver_id),
      metadata: {
        approvalId: req.params.approvalId,
        comments: comments || '',
      },
    });

    res.json({ 
      message: 'Sign-off approved successfully. Notification has been sent to the creator.', 
      approval: result.rows[0],
      notificationStatus: 'sent'
    });
  } catch (error) {
    console.error('Error approving:', error);
    res.status(500).json({ error: 'Failed to approve' });
  }
});

// POST - Reject a sign-off document
approvalsRouter.post('/:approvalId/reject', async (req: Request, res: Response) => {
  const { comments } = req.body;

  if (!comments) {
    return res.status(400).json({ error: 'Comments are required when rejecting' });
  }

  try {
    const approvalContextResult = await query(
      `SELECT a.id, a.status, a.signoff_document_id, a.approver_id, sd.status as signoff_status
       FROM approvals a
       JOIN signoff_documents sd ON sd.id = a.signoff_document_id
       WHERE a.id = ?`,
      [req.params.approvalId]
    );

    if (approvalContextResult.rows.length === 0) {
      return res.status(404).json({ error: 'Approval not found' });
    }

    const approvalContext = approvalContextResult.rows[0] as Record<string, unknown>;
    const signoffDocumentId = String(approvalContext.signoff_document_id || '');
    const currentApprovalStatus = String(approvalContext.status || '');
    const currentSignoffStatus = String(approvalContext.signoff_status || '');

    if (currentSignoffStatus !== 'pending_approval') {
      return res.status(409).json({ error: 'This sign-off was already finalized. Approve/reject is allowed only once.' });
    }

    if (currentApprovalStatus !== 'pending') {
      return res.status(409).json({ error: 'This approval entry was already processed.' });
    }

    const priorDecisionResult = await query(
      `SELECT id, status, approver_id, approved_at
       FROM approvals
       WHERE signoff_document_id = ? AND status IN ('approved', 'rejected')
       ORDER BY approved_at ASC, created_at ASC
       LIMIT 1`,
      [signoffDocumentId]
    );

    if (priorDecisionResult.rows.length > 0) {
      const priorDecision = priorDecisionResult.rows[0] as Record<string, unknown>;
      return res.status(409).json({
        error: `This sign-off was already ${String(priorDecision.status || 'processed')} by another approver and cannot be changed.`,
      });
    }

    const taxonomy = classifyRejectionComments(comments);
    const staticChecklist = buildResubmissionChecklist(taxonomy.category, taxonomy.severity, comments);

    const aiChecklist = await generateResubmissionUpdateChecklist({
      creatorName: 'Creator',
      projectTitle: 'QA Sign-Off',
      rejectionReason: comments,
      existingChecklist: staticChecklist.map((item) => item.text),
    });

    const checklist = aiChecklist.usedAI
      ? checklistItemsFromTexts(aiChecklist.items)
      : staticChecklist;
    
    // Update approval with rejection details
    await query(
      `UPDATE approvals SET status = 'rejected', approved_at = CURRENT_TIMESTAMP, comments = ?,
        rejection_category = ?, rejection_severity = ?, rejection_tags = ?, rejection_summary = ?,
        rejection_checklist = ?
       WHERE id = ? AND status = 'pending'`,
      [
        comments,
        taxonomy.category,
        taxonomy.severity,
        JSON.stringify(taxonomy.tags),
        taxonomy.summary,
        JSON.stringify(checklist),
        req.params.approvalId,
      ]
    );

    // Fetch the updated approval
    const result = await query(
      `SELECT * FROM approvals WHERE id = ?`,
      [req.params.approvalId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Approval not found or already processed' });
    }

    const approval = result.rows[0] as Record<string, unknown>;

    if (String(approval.status || '') !== 'rejected') {
      return res.status(409).json({ error: 'This sign-off was already finalized by another approver.' });
    }

    // Update document status to rejected
    await query(
      `UPDATE signoff_documents
       SET status = 'rejected', updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = 'pending_approval'`,
      [approval.signoff_document_id]
    );

    const approverResult = await query('SELECT name, email_signature FROM users WHERE id = ?', [approval.approver_id]);
    const approverName = (approverResult.rows[0] as Record<string, string>)?.name || 'Approver';
    const approverSignature = (approverResult.rows[0] as Record<string, string>)?.email_signature || '';

    // Always sync submission rows regardless of email lookup/sending outcome.
    await query(
      `UPDATE submissions SET status = 'rejected', approval_date = CURRENT_TIMESTAMP,
       approved_by_name = ? WHERE signoff_document_id = ?`,
      [approverName, approval.signoff_document_id]
    );

    // Notify creator about rejection (non-fatal if email fails)
    try {
      const docResult = await query(
        `SELECT sd.project_title, sd.created_by, sd.cc_emails, sd.thread_message_id, u.name as creator_name, u.email as creator_email
         FROM signoff_documents sd LEFT JOIN users u ON sd.created_by = u.id
         WHERE sd.id = ?`,
        [approval.signoff_document_id]
      );

      if (docResult.rows.length > 0) {
        const doc = docResult.rows[0] as Record<string, string>;
        const ccEmails = parseCcEmails((doc as Record<string, unknown>).cc_emails);
        const approversResult = await query(
  `SELECT u.email
   FROM approvals a
   JOIN users u ON a.approver_id = u.id
   WHERE a.signoff_document_id = ?`,
  [approval.signoff_document_id]
);

const approverEmails = approversResult.rows
  .map((row: any) => row.email)
  .filter(Boolean);
        let originalMessageId = String((doc as Record<string, unknown>).thread_message_id || '');

        if (!originalMessageId) {
          originalMessageId = String((approval.message_id as string) || '');
        }

        if (!originalMessageId) {
          const messageResult = await query(
            `SELECT message_id
             FROM submissions
             WHERE signoff_document_id = ? AND message_id IS NOT NULL AND TRIM(message_id) <> ''
             ORDER BY sent_date ASC
             LIMIT 1`,
            [approval.signoff_document_id]
          );
          originalMessageId = String((messageResult.rows[0] as Record<string, unknown>)?.message_id || '');
        }

        if (!originalMessageId) {
          const approvalMessageResult = await query(
            `SELECT message_id
             FROM approvals
             WHERE signoff_document_id = ? AND message_id IS NOT NULL AND TRIM(message_id) <> ''
             ORDER BY created_at ASC
             LIMIT 1`,
            [approval.signoff_document_id]
          );
          originalMessageId = String((approvalMessageResult.rows[0] as Record<string, unknown>)?.message_id || '');
        }

        if (doc.creator_email) {
          try {
          const emailResult = await sendRejectionNotification(
            approverEmails,
            doc.creator_email,
            doc.creator_name || 'Requester',
            approverName,
            doc.project_title,
            comments,
            originalMessageId,
            checklist.map((item) => item.text),
            approverSignature,
            ccEmails
          );
          console.log('[Approvals] Rejection notification sent to creator:', doc.creator_email, 'messageId:', emailResult.messageId, 'threadedTo:', originalMessageId || '(new thread)');
            logAuditEvent({
              eventType: 'approval.rejection-notification-sent',
              entityType: 'signoff_document',
              entityId: String(approval.signoff_document_id),
              actorId: String(approval.approver_id),
              metadata: {
                approvalId: req.params.approvalId,
                recipient: doc.creator_email,
                threadMessageId: originalMessageId || null,
              },
            });
          } catch (emailErr) {
            console.warn('[Approvals] Rejection notification email failed (non-fatal):', (emailErr as Error).message);
            logAuditEvent({
              eventType: 'approval.rejection-notification-failed',
              entityType: 'signoff_document',
              entityId: String(approval.signoff_document_id),
              actorId: String(approval.approver_id),
              metadata: {
                approvalId: req.params.approvalId,
                recipient: doc.creator_email,
                error: (emailErr as Error).message,
              },
            });
          }
        }
      }
    } catch (emailErr) {
      console.warn('[Approvals] Rejection notification processing failed (non-fatal):', (emailErr as Error).message);
    }

    logAuditEvent({
      eventType: 'approval.rejected',
      entityType: 'signoff_document',
      entityId: String(approval.signoff_document_id),
      actorId: String(approval.approver_id),
      metadata: {
        approvalId: req.params.approvalId,
        category: taxonomy.category,
        severity: taxonomy.severity,
        summary: taxonomy.summary,
      },
    });

    res.json({ 
      message: 'Sign-off rejected successfully. Notification with resubmission checklist has been sent to the creator.', 
      approval: result.rows[0],
      notificationStatus: 'sent',
      rejectionDetails: {
        category: taxonomy.category,
        severity: taxonomy.severity,
        summary: taxonomy.summary,
        checklistItems: checklist.length,
        checklistGeneratedByAI: aiChecklist.usedAI,
        checklistModel: aiChecklist.modelUsed || null,
      }
    });
  } catch (error) {
    console.error('Error rejecting:', error);
    res.status(500).json({ error: 'Failed to reject' });
  }
});

// GET - Resubmission checklist for a rejected approval
approvalsRouter.get('/:approvalId/resubmission-checklist', async (req: Request, res: Response) => {
  try {
    const result = await query(
      `SELECT id, status, comments, rejection_category, rejection_severity, rejection_tags,
              rejection_summary, rejection_checklist
       FROM approvals WHERE id = ?`,
      [req.params.approvalId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Approval not found' });
    }

    const row = result.rows[0] as Record<string, unknown>;
    const checklist = row.rejection_checklist ? JSON.parse(row.rejection_checklist as string) : [];
    const tags = row.rejection_tags ? JSON.parse(row.rejection_tags as string) : [];

    res.json({
      approvalId: row.id,
      status: row.status,
      comments: row.comments,
      taxonomy: {
        category: row.rejection_category,
        severity: row.rejection_severity,
        tags,
        summary: row.rejection_summary,
      },
      checklist,
    });
  } catch (error) {
    console.error('Error fetching resubmission checklist:', error);
    res.status(500).json({ error: 'Failed to fetch resubmission checklist' });
  }
});

// PUT - Update resubmission checklist progress for a rejected approval
approvalsRouter.put('/:approvalId/resubmission-checklist', async (req: Request, res: Response) => {
  const { checklist } = req.body as { checklist?: Array<{ id: string; text: string; status: 'pending' | 'done' }> };

  if (!Array.isArray(checklist)) {
    return res.status(400).json({ error: 'checklist array is required' });
  }

  try {
    const existing = await query('SELECT id FROM approvals WHERE id = ?', [req.params.approvalId]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Approval not found' });
    }

    await query(
      `UPDATE approvals SET rejection_checklist = ? WHERE id = ?`,
      [JSON.stringify(checklist), req.params.approvalId]
    );

    const rowResult = await query('SELECT signoff_document_id, approver_id FROM approvals WHERE id = ?', [req.params.approvalId]);
    const row = rowResult.rows[0] as Record<string, unknown>;
    if (row?.signoff_document_id) {
      const completedCount = checklist.filter((item) => item.status === 'done').length;
      logAuditEvent({
        eventType: 'approval.rejection-checklist-updated',
        entityType: 'signoff_document',
        entityId: String(row.signoff_document_id),
        actorId: String(row.approver_id || ''),
        metadata: {
          approvalId: req.params.approvalId,
          completedCount,
          totalCount: checklist.length,
        },
      });
      
      // GET - All approvals for a user (pending, approved, rejected) - for access check
      approvalsRouter.get('/document/all/:userId', async (req: Request, res: Response) => {
        try {
          const result = await query(
            `SELECT a.id, a.status, a.signoff_document_id
             FROM approvals a
             WHERE a.approver_id = ?
             ORDER BY a.created_at DESC
             LIMIT 100`,
            [req.params.userId]
          );
          res.json(result.rows);
        } catch (error) {
          console.error('Error fetching all approvals:', error);
          res.status(500).json({ error: 'Failed to fetch approvals' });
        }
      });
      
      // GET - Rejection details for resubmission
      approvalsRouter.get('/rejection-details/:signoffId', async (req: Request, res: Response) => {
        try {
          const result = await query(
            `SELECT a.comments, a.rejection_category, a.rejection_severity,
                    a.rejection_tags, a.rejection_summary, a.rejection_checklist,
                    a.approver_id, u.name as approver_name, u.email as approver_email
             FROM approvals a
             JOIN users u ON a.approver_id = u.id
             WHERE a.signoff_document_id = ? AND a.status = 'rejected'
             ORDER BY a.approved_at DESC
             LIMIT 1`,
            [req.params.signoffId]
          );
      
          if (result.rows.length === 0) {
            return res.status(404).json({ error: 'No rejection found for this sign-off' });
          }
      
          const row = result.rows[0] as Record<string, unknown>;
          const checklist = row.rejection_checklist ? JSON.parse(row.rejection_checklist as string) : [];
      
          res.json({
            comments: row.comments,
            category: row.rejection_category,
            severity: row.rejection_severity,
            tags: row.rejection_tags ? JSON.parse(row.rejection_tags as string) : [],
            summary: row.rejection_summary,
            checklist: checklist.map((item: { text: string }) => item.text),
            approverName: row.approver_name,
            approverEmail: row.approver_email,
          });
        } catch (error) {
          console.error('Error fetching rejection details:', error);
          res.status(500).json({ error: 'Failed to fetch rejection details' });
        }
      });
    }

    res.json({ message: 'Resubmission checklist updated', approvalId: req.params.approvalId, checklist });
  } catch (error) {
    console.error('Error updating resubmission checklist:', error);
    res.status(500).json({ error: 'Failed to update resubmission checklist' });
  }
});

// GET - Approval status for a sign-off document
approvalsRouter.get('/document/:signoffId', async (req: Request, res: Response) => {
  try {
    const result = await query(
      `SELECT a.*, u.name as approver_name, u.email as approver_email 
       FROM approvals a JOIN users u ON a.approver_id = u.id 
       WHERE a.signoff_document_id = ? ORDER BY a.position`,
      [req.params.signoffId]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching approval status:', error);
    res.status(500).json({ error: 'Failed to fetch approval status' });
  }
});
