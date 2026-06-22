"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.approvalsRouter = void 0;
const express_1 = require("express");
const db_1 = require("../db");
const emailService_1 = require("../services/emailService");
const rejectionTaxonomyService_1 = require("../services/rejectionTaxonomyService");
const resubmissionChecklistService_1 = require("../services/resubmissionChecklistService");
const auditService_1 = require("../services/auditService");
exports.approvalsRouter = (0, express_1.Router)();
const toMs = (value) => {
    if (!value)
        return null;
    const parsed = Date.parse(String(value));
    return Number.isFinite(parsed) ? parsed : null;
};
const avgHours = (durationsMs) => {
    if (durationsMs.length === 0)
        return null;
    const avgMs = durationsMs.reduce((sum, v) => sum + v, 0) / durationsMs.length;
    return Number((avgMs / (1000 * 60 * 60)).toFixed(2));
};
const riskWeight = (level) => {
    const normalized = String(level || 'low').toLowerCase();
    if (normalized === 'high')
        return 25;
    if (normalized === 'medium')
        return 12;
    return 0;
};
const classifyDelayRisk = (score) => {
    if (score >= 70)
        return 'high';
    if (score >= 40)
        return 'medium';
    return 'low';
};
// GET - Predictive delay risk indicators for pending sign-offs
exports.approvalsRouter.get('/kpi/predictive-delay-risk', async (req, res) => {
    try {
        const daysRaw = Number(req.query.days || 30);
        const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(Math.floor(daysRaw), 365) : 30;
        const projectId = req.query.projectId;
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
      WHERE sd.created_at >= datetime('now', $1)
    `;
        const params = [`-${days} days`];
        if (projectId) {
            sql += ' AND sd.project_id = $2';
            params.push(projectId);
        }
        const rows = (0, db_1.query)(sql, params).rows;
        const grouped = {};
        const nowMs = Date.now();
        for (const row of rows) {
            const signoffId = String(row.signoff_id || '');
            if (!signoffId)
                continue;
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
        const predictions = Object.values(grouped)
            .filter((item) => item.pendingApprovals > 0)
            .map((item) => {
            if (item.pendingApprovals > 0) {
                item.avgPendingAgeHours = Number((item.avgPendingAgeHours / item.pendingApprovals).toFixed(2));
                item.maxPendingAgeHours = Number(item.maxPendingAgeHours.toFixed(2));
            }
            let score = 0;
            const factors = [];
            score += riskWeight(item.riskLevel);
            if (String(item.riskLevel).toLowerCase() !== 'low') {
                factors.push(`base-risk:${String(item.riskLevel).toLowerCase()}`);
            }
            if (item.maxPendingAgeHours >= 72) {
                score += 30;
                factors.push('pending-age:>=72h');
            }
            else if (item.maxPendingAgeHours >= 48) {
                score += 22;
                factors.push('pending-age:>=48h');
            }
            else if (item.maxPendingAgeHours >= 24) {
                score += 12;
                factors.push('pending-age:>=24h');
            }
            if (item.pendingApprovals >= 3) {
                score += 15;
                factors.push('pending-approvals:>=3');
            }
            else if (item.pendingApprovals === 2) {
                score += 8;
                factors.push('pending-approvals:2');
            }
            if (item.reminderCount >= 3) {
                score += 20;
                factors.push('reminders:>=3');
            }
            else if (item.reminderCount >= 1) {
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
    }
    catch (error) {
        console.error('Error fetching predictive delay risk indicators:', error);
        res.status(500).json({ error: 'Failed to fetch predictive delay risk indicators' });
    }
});
// GET - Approval KPI summary for operational dashboards
exports.approvalsRouter.get('/kpi/summary', async (req, res) => {
    try {
        const daysRaw = Number(req.query.days || 30);
        const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(Math.floor(daysRaw), 365) : 30;
        const projectId = req.query.projectId;
        const sinceExpr = `-${days} days`;
        let approvalsSql = `
      SELECT a.id, a.status, a.approver_id, a.created_at, a.approved_at,
             a.signoff_document_id, sd.project_id
      FROM approvals a
      JOIN signoff_documents sd ON sd.id = a.signoff_document_id
      WHERE a.created_at >= datetime('now', $1)
    `;
        const approvalsParams = [sinceExpr];
        if (projectId) {
            approvalsSql += ' AND sd.project_id = $2';
            approvalsParams.push(projectId);
        }
        let signoffsSql = `
      SELECT sd.id, sd.status, sd.created_at, sd.updated_at, sd.risk_level
      FROM signoff_documents sd
      WHERE sd.created_at >= datetime('now', $1)
    `;
        const signoffsParams = [sinceExpr];
        if (projectId) {
            signoffsSql += ' AND sd.project_id = $2';
            signoffsParams.push(projectId);
        }
        const approvals = (0, db_1.query)(approvalsSql, approvalsParams).rows;
        const signoffs = (0, db_1.query)(signoffsSql, signoffsParams).rows;
        const totalApprovals = approvals.length;
        const approvedCount = approvals.filter((a) => a.status === 'approved').length;
        const rejectedCount = approvals.filter((a) => a.status === 'rejected').length;
        const pendingCount = approvals.filter((a) => a.status === 'pending').length;
        const totalSignoffs = signoffs.length;
        const approvedSignoffs = signoffs.filter((s) => s.status === 'approved').length;
        const rejectedSignoffs = signoffs.filter((s) => s.status === 'rejected').length;
        const pendingSignoffs = signoffs.filter((s) => s.status === 'pending_approval').length;
        const approvalLeadTimesMs = approvals
            .filter((a) => a.status === 'approved')
            .map((a) => {
            const start = toMs(a.created_at);
            const end = toMs(a.approved_at);
            return start !== null && end !== null ? end - start : null;
        })
            .filter((value) => value !== null && value >= 0);
        const signoffCycleTimesMs = signoffs
            .filter((s) => s.status === 'approved' || s.status === 'rejected')
            .map((s) => {
            const start = toMs(s.created_at);
            const end = toMs(s.updated_at);
            return start !== null && end !== null ? end - start : null;
        })
            .filter((value) => value !== null && value >= 0);
        const pendingAgesMs = approvals
            .filter((a) => a.status === 'pending')
            .map((a) => {
            const start = toMs(a.created_at);
            return start !== null ? Date.now() - start : null;
        })
            .filter((value) => value !== null && value >= 0);
        const riskBreakdown = {};
        for (const signoff of signoffs) {
            const key = String(signoff.risk_level || 'low').toLowerCase();
            riskBreakdown[key] = (riskBreakdown[key] || 0) + 1;
        }
        const perProject = {};
        for (const row of approvals) {
            const projectKey = String(row.project_id || 'unknown');
            if (!perProject[projectKey]) {
                perProject[projectKey] = { approvals: 0, approved: 0, rejected: 0, pending: 0 };
            }
            perProject[projectKey].approvals += 1;
            if (row.status === 'approved')
                perProject[projectKey].approved += 1;
            if (row.status === 'rejected')
                perProject[projectKey].rejected += 1;
            if (row.status === 'pending')
                perProject[projectKey].pending += 1;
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
    }
    catch (error) {
        console.error('Error fetching approval KPI summary:', error);
        res.status(500).json({ error: 'Failed to fetch approval KPI summary' });
    }
});
// GET - Rejection analytics summary
exports.approvalsRouter.get('/rejection-analytics', async (req, res) => {
    try {
        const daysRaw = Number(req.query.days || 30);
        const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(Math.floor(daysRaw), 365) : 30;
        const projectId = req.query.projectId;
        let sql = `
      SELECT a.id, a.created_at, a.rejection_category, a.rejection_severity,
             a.rejection_tags, a.rejection_summary, a.signoff_document_id,
             sd.project_id, sd.project_title
      FROM approvals a
      JOIN signoff_documents sd ON a.signoff_document_id = sd.id
      WHERE a.status = 'rejected'
        AND a.created_at >= datetime('now', $1)
    `;
        const params = [`-${days} days`];
        if (projectId) {
            sql += ' AND sd.project_id = $2';
            params.push(projectId);
        }
        sql += ' ORDER BY a.created_at DESC';
        const rows = (0, db_1.query)(sql, params).rows;
        const byCategory = {};
        const bySeverity = {};
        const trendByDate = {};
        const tagCounts = {};
        const summaryCounts = {};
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
                        if (!key)
                            continue;
                        tagCounts[key] = (tagCounts[key] || 0) + 1;
                    }
                }
            }
            catch {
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
    }
    catch (error) {
        console.error('Error fetching rejection analytics:', error);
        res.status(500).json({ error: 'Failed to fetch rejection analytics' });
    }
});
// GET - Pending approvals for a user
exports.approvalsRouter.get('/pending/:userId', async (req, res) => {
    try {
        const result = (0, db_1.query)(`SELECT a.*, sd.project_title, sd.sprint_name, sd.document_path, p.name as project_name
       FROM approvals a
       JOIN signoff_documents sd ON a.signoff_document_id = sd.id
       JOIN projects p ON sd.project_id = p.id
       WHERE a.approver_id = $1 AND a.status = 'pending'
       ORDER BY a.created_at DESC`, [req.params.userId]);
        res.json(result.rows);
    }
    catch (error) {
        console.error('Error fetching pending approvals:', error);
        res.status(500).json({ error: 'Failed to fetch pending approvals' });
    }
});
// POST - Approve a sign-off document
exports.approvalsRouter.post('/:approvalId/approve', async (req, res) => {
    const { comments } = req.body;
    try {
        const result = (0, db_1.query)(`UPDATE approvals SET status = 'approved', approved_at = datetime('now'), comments = $1 
       WHERE id = $2 AND status = 'pending' RETURNING *`, [comments, req.params.approvalId]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Approval not found or already processed' });
        }
        const approval = result.rows[0];
        // For multiple approvers: ANY approval marks the document as approved
        // Update document status immediately on first approval
        (0, db_1.query)(`UPDATE signoff_documents SET status = 'approved', updated_at = datetime('now') WHERE id = $1`, [approval.signoff_document_id]);
        // Send approval notification email to the creator (in reply to original)
        try {
            const docResult = (0, db_1.query)(`SELECT sd.project_title, sd.created_by, u.name as creator_name, u.email as creator_email
         FROM signoff_documents sd JOIN users u ON sd.created_by = u.id
         WHERE sd.id = $1`, [approval.signoff_document_id]);
            if (docResult.rows.length > 0) {
                const doc = docResult.rows[0];
                const approverResult = (0, db_1.query)('SELECT name FROM users WHERE id = $1', [approval.approver_id]);
                const approverName = approverResult.rows[0]?.name || 'Approver';
                // Get the original message ID for threading
                const messageIdResult = (0, db_1.query)(`SELECT message_id FROM approvals WHERE id = $1`, [req.params.approvalId]);
                const originalMessageId = messageIdResult.rows[0]?.message_id;
                // Send reply using original message ID for threading
                try {
                    await (0, emailService_1.sendApprovalNotification)(doc.creator_email, doc.creator_name, approverName, doc.project_title, originalMessageId || '');
                }
                catch (emailErr) {
                    console.warn('[Approvals] Approval notification email failed (non-fatal):', emailErr.message);
                }
                // Update ALL submission rows for this document to approved
                // (document-level decision — one approval marks the whole doc approved)
                (0, db_1.query)(`UPDATE submissions SET status = 'approved', approval_date = datetime('now'),
           approved_by_name = $1 WHERE signoff_document_id = $2`, [approverName, approval.signoff_document_id]);
            }
        }
        catch (emailErr) {
            console.warn('[Approvals] Approval notification processing failed (non-fatal):', emailErr.message);
        }
        (0, auditService_1.logAuditEvent)({
            eventType: 'approval.approved',
            entityType: 'signoff_document',
            entityId: String(approval.signoff_document_id),
            actorId: String(approval.approver_id),
            metadata: {
                approvalId: req.params.approvalId,
                comments: comments || '',
            },
        });
        res.json({ message: 'Approved successfully', approval: result.rows[0] });
    }
    catch (error) {
        console.error('Error approving:', error);
        res.status(500).json({ error: 'Failed to approve' });
    }
});
// POST - Reject a sign-off document
exports.approvalsRouter.post('/:approvalId/reject', async (req, res) => {
    const { comments } = req.body;
    if (!comments) {
        return res.status(400).json({ error: 'Comments are required when rejecting' });
    }
    try {
        const taxonomy = (0, rejectionTaxonomyService_1.classifyRejectionComments)(comments);
        const checklist = (0, resubmissionChecklistService_1.buildResubmissionChecklist)(taxonomy.category, taxonomy.severity, comments);
        const result = (0, db_1.query)(`UPDATE approvals SET status = 'rejected', approved_at = datetime('now'), comments = $1,
        rejection_category = $2, rejection_severity = $3, rejection_tags = $4, rejection_summary = $5,
        rejection_checklist = $6
       WHERE id = $7 AND status = 'pending' RETURNING *`, [
            comments,
            taxonomy.category,
            taxonomy.severity,
            JSON.stringify(taxonomy.tags),
            taxonomy.summary,
            JSON.stringify(checklist),
            req.params.approvalId,
        ]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Approval not found or already processed' });
        }
        const approval = result.rows[0];
        // Update document status to rejected
        (0, db_1.query)(`UPDATE signoff_documents SET status = 'rejected', updated_at = datetime('now') WHERE id = $1`, [approval.signoff_document_id]);
        const approverResult = (0, db_1.query)('SELECT name FROM users WHERE id = $1', [approval.approver_id]);
        const approverName = approverResult.rows[0]?.name || 'Approver';
        // Always sync submission rows regardless of email lookup/sending outcome.
        (0, db_1.query)(`UPDATE submissions SET status = 'rejected', approval_date = datetime('now'),
       approved_by_name = $1 WHERE signoff_document_id = $2`, [approverName, approval.signoff_document_id]);
        // Notify creator about rejection (non-fatal if email fails)
        try {
            const docResult = (0, db_1.query)(`SELECT sd.project_title, sd.created_by, u.name as creator_name, u.email as creator_email
         FROM signoff_documents sd LEFT JOIN users u ON sd.created_by = u.id
         WHERE sd.id = $1`, [approval.signoff_document_id]);
            if (docResult.rows.length > 0) {
                const doc = docResult.rows[0];
                let originalMessageId = approval.message_id || '';
                if (!originalMessageId) {
                    const messageResult = (0, db_1.query)(`SELECT message_id
             FROM submissions
             WHERE signoff_document_id = $1 AND message_id IS NOT NULL AND TRIM(message_id) <> ''
             ORDER BY sent_date ASC
             LIMIT 1`, [approval.signoff_document_id]);
                    originalMessageId = String(messageResult.rows[0]?.message_id || '');
                }
                if (!originalMessageId) {
                    const approvalMessageResult = (0, db_1.query)(`SELECT message_id
             FROM approvals
             WHERE signoff_document_id = $1 AND message_id IS NOT NULL AND TRIM(message_id) <> ''
             ORDER BY created_at ASC
             LIMIT 1`, [approval.signoff_document_id]);
                    originalMessageId = String(approvalMessageResult.rows[0]?.message_id || '');
                }
                if (doc.creator_email) {
                    try {
                        await (0, emailService_1.sendRejectionNotification)(doc.creator_email, doc.creator_name || 'Requester', approverName, doc.project_title, comments, originalMessageId, checklist.map((item) => item.text));
                        (0, auditService_1.logAuditEvent)({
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
                    }
                    catch (emailErr) {
                        console.warn('[Approvals] Rejection notification email failed (non-fatal):', emailErr.message);
                        (0, auditService_1.logAuditEvent)({
                            eventType: 'approval.rejection-notification-failed',
                            entityType: 'signoff_document',
                            entityId: String(approval.signoff_document_id),
                            actorId: String(approval.approver_id),
                            metadata: {
                                approvalId: req.params.approvalId,
                                recipient: doc.creator_email,
                                error: emailErr.message,
                            },
                        });
                    }
                }
            }
        }
        catch (emailErr) {
            console.warn('[Approvals] Rejection notification processing failed (non-fatal):', emailErr.message);
        }
        (0, auditService_1.logAuditEvent)({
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
        res.json({ message: 'Rejected', approval: result.rows[0] });
    }
    catch (error) {
        console.error('Error rejecting:', error);
        res.status(500).json({ error: 'Failed to reject' });
    }
});
// GET - Resubmission checklist for a rejected approval
exports.approvalsRouter.get('/:approvalId/resubmission-checklist', async (req, res) => {
    try {
        const result = (0, db_1.query)(`SELECT id, status, comments, rejection_category, rejection_severity, rejection_tags,
              rejection_summary, rejection_checklist
       FROM approvals WHERE id = $1`, [req.params.approvalId]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Approval not found' });
        }
        const row = result.rows[0];
        const checklist = row.rejection_checklist ? JSON.parse(row.rejection_checklist) : [];
        const tags = row.rejection_tags ? JSON.parse(row.rejection_tags) : [];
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
    }
    catch (error) {
        console.error('Error fetching resubmission checklist:', error);
        res.status(500).json({ error: 'Failed to fetch resubmission checklist' });
    }
});
// PUT - Update resubmission checklist progress for a rejected approval
exports.approvalsRouter.put('/:approvalId/resubmission-checklist', async (req, res) => {
    const { checklist } = req.body;
    if (!Array.isArray(checklist)) {
        return res.status(400).json({ error: 'checklist array is required' });
    }
    try {
        const existing = (0, db_1.query)('SELECT id FROM approvals WHERE id = $1', [req.params.approvalId]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Approval not found' });
        }
        (0, db_1.query)(`UPDATE approvals SET rejection_checklist = $1 WHERE id = $2`, [JSON.stringify(checklist), req.params.approvalId]);
        const row = (0, db_1.query)('SELECT signoff_document_id, approver_id FROM approvals WHERE id = $1', [req.params.approvalId]).rows[0];
        if (row?.signoff_document_id) {
            const completedCount = checklist.filter((item) => item.status === 'done').length;
            (0, auditService_1.logAuditEvent)({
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
        }
        res.json({ message: 'Resubmission checklist updated', approvalId: req.params.approvalId, checklist });
    }
    catch (error) {
        console.error('Error updating resubmission checklist:', error);
        res.status(500).json({ error: 'Failed to update resubmission checklist' });
    }
});
// GET - Approval status for a sign-off document
exports.approvalsRouter.get('/document/:signoffId', async (req, res) => {
    try {
        const result = (0, db_1.query)(`SELECT a.*, u.name as approver_name, u.email as approver_email 
       FROM approvals a JOIN users u ON a.approver_id = u.id 
       WHERE a.signoff_document_id = $1 ORDER BY a.position`, [req.params.signoffId]);
        res.json(result.rows);
    }
    catch (error) {
        console.error('Error fetching approval status:', error);
        res.status(500).json({ error: 'Failed to fetch approval status' });
    }
});
