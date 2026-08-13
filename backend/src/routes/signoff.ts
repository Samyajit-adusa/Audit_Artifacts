import { Router, Request, Response } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import archiver = require('archiver');
import { query, generateId } from '../db-mysql';
import { extractStoryKey, fetchAllDataForSignoff } from '../services/jiraService';
import {
  generateQuestions,
  generateResubmissionUpdateChecklist,
  generateStructuredSignoffPayload,
  refineNarrativesForTemplate,
  validateSignoffPayload,
} from '../services/aiService';
import { generateSignOffDocument } from '../services/documentService';
import { sendApprovalRequest, sendResubmissionEmail } from '../services/emailService';
import { isJiraProjectKeyAllowed, resolveAllowedJiraKeys } from '../services/projectJiraMapping';
import { assessSignoffRisk } from '../services/riskService';
import { logAuditEvent } from '../services/auditService';
import { logger } from '../services/logger';
import { initializeSharePointService } from '../services/sharepointService';

export const signoffRouter = Router();

type RequesterContext = {
  id: string;
  role: string;
};

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;

function normalizeCcEmails(value: unknown): { emails: string[]; invalid: string[] } {
  let rawEntries: unknown[] = [];
  if (Array.isArray(value)) {
    rawEntries = value;
  } else {
    const text = String(value || '').trim();
    if (text.startsWith('[')) {
      try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) {
          rawEntries = parsed;
        }
      } catch {
        rawEntries = [];
      }
    }

    if (rawEntries.length === 0 && text) {
      rawEntries = text
        .split(/[\n,;]+/)
        .map((entry) => entry.trim())
        .filter(Boolean);
    }
  }

  const seen = new Set<string>();
  const emails: string[] = [];
  const invalid: string[] = [];

  for (const entry of rawEntries) {
    const email = String(entry || '').trim().toLowerCase();
    if (!email) {
      continue;
    }
    if (!EMAIL_REGEX.test(email)) {
      invalid.push(email);
      continue;
    }
    if (seen.has(email)) {
      continue;
    }
    seen.add(email);
    emails.push(email);
  }

  return { emails, invalid };
}

function normalizeAdditionalComments(value: unknown): string {
  const raw = String(value || '').trim();
  if (!raw) return 'NA';

  const normalized = raw.toLowerCase();
  const weakTokens = new Set(['n', 'na', 'n/a', 'none', '-', '--', 'nil']);
  if (weakTokens.has(normalized)) {
    return 'NA';
  }

  // Treat single-character placeholders as empty narrative.
  if (raw.length === 1) {
    return 'NA';
  }

  return raw;
}

function resolveRequesterId(req: Request): string {
  const queryUserId = String(req.query.userId || '').trim();
  const headerUserId = String(req.headers['x-user-id'] || '').trim();
  return queryUserId || headerUserId;
}

async function resolveRequester(req: Request): Promise<RequesterContext | null> {
  const requesterId = resolveRequesterId(req);
  if (!requesterId) {
    return null;
  }

  const requesterResult = await query('SELECT id, role FROM users WHERE id = ?', [requesterId]);
  if (requesterResult.rows.length === 0) {
    return null;
  }

  const requester = requesterResult.rows[0] as Record<string, unknown>;
  return {
    id: String(requester.id || ''),
    role: String(requester.role || 'qa_engineer').toLowerCase(),
  };
}

async function canAccessSignoff(signoffId: string, requester: RequesterContext): Promise<boolean> {
  if (!signoffId || !requester.id) {
    return false;
  }

  if (requester.role === 'admin') {
    return true;
  }

  const signoffOwnerResult = await query('SELECT created_by FROM signoff_documents WHERE id = ?', [signoffId]);
  const ownerId = String((signoffOwnerResult.rows[0] as Record<string, unknown> | undefined)?.created_by || '');
  if (ownerId && ownerId === requester.id) {
    return true;
  }

  const approverResult = await query(
    'SELECT 1 FROM approvals WHERE signoff_document_id = ? AND approver_id = ? LIMIT 1',
    [signoffId, requester.id]
  );
  return approverResult.rows.length > 0;
}

// File upload storage for evidence documents
const evidenceDir = path.resolve(process.cwd(), '..', 'uploads', 'evidence');
if (!fs.existsSync(evidenceDir)) {
  fs.mkdirSync(evidenceDir, { recursive: true });
}
const upload = multer({ dest: evidenceDir });

// POST - Upload evidence file
signoffRouter.post('/upload-evidence', upload.single('file'), (req: Request, res: Response) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }
  // Rename to original filename
  const originalName = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
  const destPath = path.join(evidenceDir, originalName);
  fs.renameSync(req.file.path, destPath);
  res.json({ filePath: destPath, filename: originalName });
});

// POST - Fetch Jira data for a story
signoffRouter.post('/fetch-jira', async (req: Request, res: Response) => {
  const { jiraStoryKeyOrUrl, projectId } = req.body;

  if (!jiraStoryKeyOrUrl || !projectId) {
    return res.status(400).json({ error: 'jiraStoryKeyOrUrl and projectId are required' });
  }

  try {
    const projectResult = await query('SELECT prj_id, jira_project_key FROM projects WHERE id = ?', [projectId]);
    if (projectResult.rows.length === 0) {
      return res.status(404).json({ error: 'Project not found' });
    }

    const project = projectResult.rows[0] as { prj_id: string; jira_project_key?: string | null };
    const allowedProjectKeys = resolveAllowedJiraKeys(project.prj_id, project.jira_project_key);
    const storyKey = extractStoryKey(jiraStoryKeyOrUrl);
    const incomingProjectKey = storyKey.split('-')[0]?.toUpperCase();

    if (incomingProjectKey && !isJiraProjectKeyAllowed(incomingProjectKey, allowedProjectKeys)) {
      return res.status(400).json({
        error: `Not a correct project key for this project. Expected Jira key(s): ${allowedProjectKeys.join(', ')}`,
      });
    }

    const jiraData = await fetchAllDataForSignoff(jiraStoryKeyOrUrl);

    if (!isJiraProjectKeyAllowed(jiraData.projectKey, allowedProjectKeys)) {
      return res.status(400).json({
        error: `Not a correct project key for this project. Expected Jira key(s): ${allowedProjectKeys.join(', ')}`,
      });
    }

    res.json(jiraData);
  } catch (error) {
    logger.error('Error fetching Jira data', {
      route: '/api/signoff/fetch-jira',
      jiraStoryKeyOrUrl,
      projectId,
      error,
    });
    res.status(500).json({ 
      error: 'Failed to fetch Jira data. You can proceed with manual entry.',
      fallbackToManual: true 
    });
  }
});

// GET - Proxy Jira attachment download via service credentials
signoffRouter.get('/jira-attachment/:attachmentId/:filename?', async (req: Request, res: Response) => {
  const { attachmentId } = req.params;
  const requestedFilename = req.params.filename || `attachment-${attachmentId}`;

  if (!/^\d+$/.test(attachmentId)) {
    return res.status(400).json({ error: 'Invalid attachment id' });
  }

  const jiraBaseUrl = process.env.JIRA_BASE_URL || '';
  const jiraEmail = process.env.JIRA_EMAIL || '';
  const jiraApiToken = process.env.JIRA_API_TOKEN || '';

  if (!jiraBaseUrl || !jiraEmail || !jiraApiToken) {
    return res.status(500).json({ error: 'Jira integration is not configured' });
  }

  try {
    const authHeader = `Basic ${Buffer.from(`${jiraEmail}:${jiraApiToken}`).toString('base64')}`;
    const jiraUrl = `${jiraBaseUrl}/rest/api/3/attachment/content/${attachmentId}`;

    const jiraResponse = await fetch(jiraUrl, {
      headers: {
        Authorization: authHeader,
        Accept: '*/*',
      },
    });

    if (!jiraResponse.ok) {
      const errorBody = await jiraResponse.text();
      return res.status(jiraResponse.status).json({
        error: 'Failed to retrieve Jira attachment',
        details: errorBody,
      });
    }

    const contentType = jiraResponse.headers.get('content-type') || 'application/octet-stream';
    const fileBuffer = Buffer.from(await jiraResponse.arrayBuffer());
    const decodedFilename = decodeURIComponent(requestedFilename.replace(/\+/g, '%20'));
    // S8: strip CR/LF and quotes to prevent header injection
    const safeFilename = decodedFilename.replace(/[\r\n"\x00-\x1f]/g, '_');
    const safeContentType = (contentType).replace(/[\r\n\x00-\x1f]/g, '');

    res.setHeader('Content-Type', safeContentType);
    res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(fileBuffer);
  } catch (error) {
    console.error('Error proxying Jira attachment:', error);
    return res.status(500).json({ error: 'Failed to proxy Jira attachment' });
  }
});

// POST - Generate AI questions for missing fields
signoffRouter.post('/generate-questions', async (req: Request, res: Response) => {
  const { jiraData } = req.body;

  try {
    const result = await generateQuestions(jiraData || {});
    res.json(result);
  } catch (error) {
    logger.error('Error generating AI questions, using fallback', {
      route: '/api/signoff/generate-questions',
      message: (error as Error).message,
      error,
    });
    // Return fallback questions instead of failing
    const { generateFallbackQuestionsFromRoute } = await import('../services/aiService');
    const fallbackResult = generateFallbackQuestionsFromRoute(jiraData || {});
    res.json(fallbackResult);
  }
});

// POST - Generate full AI draft payload for sign-off document (manual review remains in UI)
signoffRouter.post('/generate-draft', async (req: Request, res: Response) => {
  const { jiraData, existingAnswers } = req.body;

  try {
    const payload = await generateStructuredSignoffPayload(jiraData || {}, existingAnswers || {});
    const validation = validateSignoffPayload(payload as unknown as Record<string, unknown>);
    res.json({ payload: validation.normalizedPayload, validation });
  } catch (error) {
    console.error('Error generating AI draft payload:', error);
    res.status(500).json({ error: 'Failed to generate AI draft payload' });
  }
});

// POST - Generate sign-off document
signoffRouter.post('/generate', async (req: Request, res: Response) => {
  const { projectId, userId, jiraStoryKey, jiraStoryUrl, formData, approverIds, resubmissionFromSignoffId, ccEmails } = req.body;

  if (!projectId || !userId || !formData) {
    return res.status(400).json({ error: 'projectId, userId, and formData are required' });
  }

  try {
    const parsedCc = normalizeCcEmails(ccEmails);
    if (parsedCc.invalid.length > 0) {
      return res.status(400).json({
        error: `Invalid CC email address(es): ${parsedCc.invalid.slice(0, 5).join(', ')}`,
      });
    }
    if (parsedCc.emails.length > 25) {
      return res.status(400).json({ error: 'Too many CC addresses. Maximum allowed is 25.' });
    }
    let resolvedCcEmails = [...parsedCc.emails];

    // Ensure project exists
    const existingProject = await query('SELECT id, prj_id, jira_project_key FROM projects WHERE id = ?', [projectId]);
    if (existingProject.rows.length === 0) {
      const prjId = formData.projectPrjId || `PRJ-${projectId.slice(0, 8)}`;
      console.log('[SignOff] Creating project:', projectId, 'prj_id:', prjId);
      await query(
        `INSERT IGNORE INTO projects (id, name, prj_id, description) VALUES (?, ?, ?, ?)`,
        [projectId, formData.projectTitle || 'Unknown Project', prjId, formData.projectDescription || '']
      );
    } else if (jiraStoryKey) {
      const existingProjectData = existingProject.rows[0] as { prj_id: string; jira_project_key?: string | null };
      const allowedProjectKeys = resolveAllowedJiraKeys(existingProjectData.prj_id, existingProjectData.jira_project_key);

      const storyKeys = String(jiraStoryKey)
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);

      const invalidStory = storyKeys.find((key) => {
        const storyProjectKey = key.split('-')[0]?.toUpperCase();
        return storyProjectKey && !isJiraProjectKeyAllowed(storyProjectKey, allowedProjectKeys);
      });

      if (invalidStory) {
        return res.status(400).json({
          error: `Not a correct project key for this project. Expected Jira key(s): ${allowedProjectKeys.join(', ')}`,
        });
      }
    }

    // Ensure user exists
    const existingUser = await query('SELECT id FROM users WHERE id = ?', [userId]);
    if (existingUser.rows.length === 0) {
      console.log('[SignOff] Creating user:', userId);
      await query(
        `INSERT IGNORE INTO users (id, name, email, role) VALUES (?, ?, ?, ?)`,
        [userId, 'Unknown User', `user-${userId.slice(0, 8)}@adusa.com`, 'qa_engineer']
      );
    }

    const creatorResult = await query('SELECT name, email, email_signature FROM users WHERE id = ?', [userId]);
    if (creatorResult.rows.length === 0) {
      return res.status(500).json({ error: 'Failed to retrieve creator email' });
    }
    const creator = creatorResult.rows[0] as { name?: string; email?: string; email_signature?: string } | undefined;
    const creatorEmail = creator?.email;
    const creatorName = creator?.name || 'QA Team';
    const creatorSignature = creator?.email_signature || '';


    const projectDefaultsResult = await query('SELECT default_approvers FROM projects WHERE id = ?', [projectId]);
    const defaultApproversRaw = projectDefaultsResult.rows.length > 0 ? (projectDefaultsResult.rows[0] as { default_approvers?: string } | undefined)?.default_approvers : undefined;
    let defaultApprovers: Array<Record<string, string>> = [];
    if (defaultApproversRaw) {
      try {
        const parsed = JSON.parse(defaultApproversRaw);
        if (Array.isArray(parsed)) {
          defaultApprovers = parsed as Array<Record<string, string>>;
        }
      } catch {
        defaultApprovers = [];
      }
    }

    const normalize = (value: string | undefined): string => (value || '').trim().toLowerCase();
    const hasRole = (list: Array<Record<string, string>>, roleName: string): boolean =>
      list.some((a) => normalize(a.position).includes(roleName));
    const hasIdentity = (list: Array<Record<string, string>>, candidate: Record<string, string>): boolean => {
      const cEmail = normalize(candidate.email);
      const cName = normalize(candidate.name);
      return list.some((a) => normalize(a.email) === cEmail || normalize(a.name) === cName);
    };

    const routedApprovers = ((approverIds || []) as Array<Record<string, string>>).map((a) => ({ ...a }));
    let threadMessageId = '';

    if (resubmissionFromSignoffId) {
      const sourceResult = await query(
        `SELECT id, created_by, status, cc_emails
         FROM signoff_documents
         WHERE id = ?`,
        [resubmissionFromSignoffId]
      );
      const sourceRows = sourceResult.rows as Array<Record<string, unknown>>;

      if (sourceRows.length > 0) {
        const source = sourceRows[0];
        const isOwner = String(source.created_by || '') === String(userId || '');
        const isRejected = String(source.status || '') === 'rejected';

        if (isOwner && isRejected) {
          if (resolvedCcEmails.length === 0) {
            try {
              const sourceCc = normalizeCcEmails(source.cc_emails).emails;
              resolvedCcEmails = sourceCc;
            } catch {
              resolvedCcEmails = [];
            }
          }

          if (routedApprovers.length === 0) {
            const sourceApproversResult = await query(
              `SELECT a.approver_id as id, u.name, u.email, a.position
               FROM approvals a
               JOIN users u ON u.id = a.approver_id
               WHERE a.signoff_document_id = ?
               ORDER BY a.created_at ASC`,
              [resubmissionFromSignoffId]
            );
            const sourceApprovers = sourceApproversResult.rows as Array<Record<string, unknown>>;

            for (const approver of sourceApprovers) {
              routedApprovers.push({
                id: String(approver.id || ''),
                name: String(approver.name || ''),
                email: String(approver.email || ''),
                position: String(approver.position || 'approver'),
              });
            }
          }

          const sourceMessageResult = await query(
            `SELECT message_id
             FROM approvals
             WHERE signoff_document_id = ?
               AND message_id IS NOT NULL
               AND TRIM(message_id) <> ''
             ORDER BY created_at ASC`,
            [resubmissionFromSignoffId]
          );
          const sourceMessageRows = sourceMessageResult.rows as Array<Record<string, unknown>>;

          threadMessageId = String(sourceMessageRows[0]?.message_id || '');
          if (!threadMessageId) {
            const sourceSubmissionResult = await query(
              `SELECT message_id
               FROM submissions
               WHERE signoff_document_id = ?
                 AND message_id IS NOT NULL
                 AND TRIM(message_id) <> ''
               ORDER BY created_at ASC`,
              [resubmissionFromSignoffId]
            );
            const sourceSubmissionRows = sourceSubmissionResult.rows as Array<Record<string, unknown>>;
            threadMessageId = String(sourceSubmissionRows[0]?.message_id || '');
          }
        }
      }
    }

    const risk = assessSignoffRisk(formData || {});

    if (risk.level === 'medium' || risk.level === 'high') {
      const requiredRoles = ['product owner', 'scrum master'];
      for (const role of requiredRoles) {
        if (hasRole(routedApprovers, role)) {
          continue;
        }

        const fromDefaults = defaultApprovers.find((a) => normalize(a.position).includes(role));
        if (fromDefaults && !hasIdentity(routedApprovers, fromDefaults)) {
          routedApprovers.push({ ...fromDefaults });
        }
      }
    }

    if (risk.level === 'high' && routedApprovers.length < 2) {
      for (const candidate of defaultApprovers) {
        if (!hasIdentity(routedApprovers, candidate)) {
          routedApprovers.push({ ...candidate });
        }
        if (routedApprovers.length >= 2) {
          break;
        }
      }
    }

    const hasProductOwner = hasRole(routedApprovers, 'product owner');
    const hasScrumMaster = hasRole(routedApprovers, 'scrum master');

    if (risk.level === 'high') {
      if (routedApprovers.length < 2) {
        return res.status(400).json({
          error: 'High-risk sign-off requires at least 2 approvers. Configure project default approvers or select more approvers.',
          risk,
        });
      }
      if (!hasProductOwner || !hasScrumMaster) {
        return res.status(400).json({
          error: 'High-risk sign-off must include both Product Owner and Scrum Master approvers. Add them in selection or project default approvers.',
          risk,
        });
      }
    }

    // Extract product owner and scrum master from approvers
    if (routedApprovers.length > 0) {
      const po = routedApprovers.find((a: Record<string, string>) =>
        a.position?.toLowerCase().includes('product owner'));
      const sm = routedApprovers.find((a: Record<string, string>) =>
        a.position?.toLowerCase().includes('scrum master'));
      if (po) formData.productOwner = po.name;
      if (sm) formData.scrumMaster = sm.name;
    }

    // Enforce strict schema before rendering the document template.
    const validation = validateSignoffPayload((formData || {}) as Record<string, unknown>);
    if (!validation.valid) {
      return res.status(400).json({
        error: 'Invalid sign-off payload',
        details: validation.errors,
      });
    }
    const validatedFormData = validation.normalizedPayload;

    // Compact long narrative sections for template safety; uses AI when available.
    const refinedNarratives = await refineNarrativesForTemplate({
      projectDescription: validatedFormData.projectDescription,
      inScopeItems: validatedFormData.inScopeItems,
      outOfScopeItems: validatedFormData.outOfScopeItems,
      outstandingIssues: validatedFormData.outstandingIssues,
      additionalComments: validatedFormData.additionalComments,
      defectSummary: validatedFormData.defectSummary,
      deliverablesCompleted: validatedFormData.deliverablesCompleted,
    }, {
      preserveJiraTestCaseContent: !!jiraStoryKey,
    });

    const preparedFormData = {
      ...validatedFormData,
      projectDescription: refinedNarratives.projectDescription,
      inScopeItems: refinedNarratives.inScopeItems,
      outOfScopeItems: refinedNarratives.outOfScopeItems,
      outstandingIssues: refinedNarratives.outstandingIssues,
      additionalComments: refinedNarratives.additionalComments,
      defectSummary: refinedNarratives.defectSummary,
      deliverablesCompleted: refinedNarratives.deliverablesCompleted,
    };

    // Generate the document
    const riskSummary = `Level: ${risk.level.toUpperCase()} (Score: ${risk.score})${risk.reasons.length ? ` | ${risk.reasons.join('; ')}` : ''}`;
    const normalizedComments = normalizeAdditionalComments(preparedFormData.additionalComments);
    const documentPath = await generateSignOffDocument({
      ...preparedFormData,
      additionalComments: normalizedComments,
      riskSummary,
    });

    const signoffId = generateId();
    // Save to database
    // const signoffResult = await query(
    await query(
      `INSERT INTO signoff_documents (
        id, project_id, created_by, jira_story_key, jira_story_url, status,
        project_title, project_prj_id, project_release_name, sprint_name,
        project_description, applications_under_test, testing_phases,
        deliverables_completed, in_scope_items, out_of_scope_items,
        signoff_response, outstanding_issues, additional_comments,
        exit_criteria, defect_matrix, test_evidences, defect_summary,
        execution_report_link, risk_level, cc_emails, document_path, generated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)`,
      // RETURNING *`
      [
        signoffId, projectId, userId, jiraStoryKey, jiraStoryUrl, 'pending_approval',
        preparedFormData.projectTitle, preparedFormData.projectPrjId, preparedFormData.projectReleaseName,
        preparedFormData.sprintName, preparedFormData.projectDescription, JSON.stringify(preparedFormData.applicationsUnderTest || []),
        JSON.stringify(preparedFormData.testingPhases || {}), JSON.stringify(preparedFormData.deliverablesCompleted || []),
        preparedFormData.inScopeItems, preparedFormData.outOfScopeItems, preparedFormData.signoffResponse,
        preparedFormData.outstandingIssues, normalizedComments,
        JSON.stringify(preparedFormData.exitCriteria || []), JSON.stringify(preparedFormData.defectMatrix || {}),
        preparedFormData.testEvidences, preparedFormData.defectSummary, preparedFormData.executionReportLink, risk.level,
        JSON.stringify(resolvedCcEmails),
        documentPath
      ]
    );

    const signoffResult = await query(
  `SELECT * FROM signoff_documents WHERE id = ?`,
  [signoffId]
);

    const signoffDoc = signoffResult.rows[0];

    logAuditEvent({
      eventType: 'signoff.generated',
      entityType: 'signoff_document',
      entityId: String(signoffDoc.id),
      actorId: userId,
      metadata: {
        projectId,
        riskLevel: risk.level,
        ccCount: resolvedCcEmails.length,
        approverCount: routedApprovers.length,
        jiraStoryKey: jiraStoryKey || null,
        narrativeCompactionWithAI: refinedNarratives.usedAI,
      },
    });

    // Create approval records and send emails
    if (routedApprovers.length > 0) {
      const approverEmails: string[] = [];
      const approverNames: string[] = [];
      const approverData: Array<{ id: string; email: string; name: string; position: string }> = [];

      for (const approver of routedApprovers) {
        console.log('[SignOff] Processing approver:', JSON.stringify(approver));
        // Ensure approver exists in users table
        const approverId = approver.id || generateId();
        const approverEmail = approver.email || `${approver.name.replace(/\s/g, '.')}@adusa.com`;
        
        // Try to find by id first, then by email
        let existing = await query('SELECT id FROM users WHERE id = ?', [approverId]);
        if (existing.rows.length === 0) {
          existing = await query('SELECT id FROM users WHERE email = ?', [approverEmail]);
        }
        
        if (existing.rows.length === 0) {
          console.log('[SignOff] Inserting new user with id:', approverId, 'email:', approverEmail);
          await query(
            `INSERT INTO users (id, name, email, role) VALUES (?, ?, ?, ?)`,
            [approverId, approver.name, approverEmail, 'approver']
          );
          approver.id = approverId;
        } else {
          approver.id = existing.rows[0].id as string;

          // If the selected approver already exists but is not approver/admin,
          // promote to approver so they can access approver/admin dashboards.
          const roleResult = await query('SELECT role FROM users WHERE id = ?', [approver.id]);
          const existingRole = String((roleResult.rows[0] as { role?: string } | undefined)?.role || '').toLowerCase();
          if (existingRole !== 'approver' && existingRole !== 'admin') {
            await query('UPDATE users SET role = ? WHERE id = ?', ['approver', approver.id]);
          }
        }

        const approvalId = generateId();
        await query(
          `INSERT INTO approvals (id, signoff_document_id, approver_id, position) VALUES (?, ?, ?, ?)`,
          [approvalId, signoffDoc.id, approver.id, approver.position]
        );
        approverEmails.push(approverEmail);
        approverNames.push(approver.name);
        approverData.push({
          id: approver.id,
          email: approverEmail,
          name: approver.name,
          position: approver.position || 'approver'
        });
      }

      // Always persist submission rows first so UI tracking does not depend on SMTP success.
      const submissionIds: string[] = [];
      for (const approver of approverData) {
        const submissionId = generateId();
        await query(
          `INSERT INTO submissions (
            id, signoff_document_id, user_id, sent_to_email, sent_to_name,
            document_path, sent_date, message_id, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            submissionId,
            signoffDoc.id,
            userId,
            approver.email,
            approver.name,
            documentPath,
            null,
            '',
            'pending'
          ]
        );
        submissionIds.push(submissionId);
      }

      // Fetch rejection details if this is a resubmission
      let rejectionDetails: {
        comments: string;
        summary: string;
        category: string;
        severity: string;
        checklist: string[];
        approverName: string;
      } | null = null;

      if (resubmissionFromSignoffId) {
        try {
          const rejectionResult = await query(
                `SELECT a.comments, a.rejection_summary, a.rejection_category, a.rejection_severity,
                    a.rejection_checklist, u.name as approver_name
             FROM approvals a
             JOIN users u ON a.approver_id = u.id
             WHERE a.signoff_document_id = ? AND a.status = 'rejected'
             ORDER BY a.approved_at DESC
             LIMIT 1`,
            [resubmissionFromSignoffId]
          );

          if (rejectionResult.rows.length > 0) {
            const row = rejectionResult.rows[0] as Record<string, unknown>;
            const checklist = row.rejection_checklist ? JSON.parse(row.rejection_checklist as string) : [];
            const comments = String(row.comments || '').trim();
            const summary = String(row.rejection_summary || '').trim();
            rejectionDetails = {
              comments,
              summary,
              category: String(row.rejection_category || ''),
              severity: String(row.rejection_severity || ''),
              checklist: checklist.map((item: { text: string }) => item.text),
              approverName: String(row.approver_name || ''),
            };
          }
        } catch (error) {
          console.error('[SignOff] Error fetching rejection details:', error);
        }
      }

      // For resubmissions, always send the resubmission template and include rejection reason block.
      const effectiveRejectionDetails = resubmissionFromSignoffId
        ? (rejectionDetails || {
            comments: 'No rejection comments were captured in the original decision.',
            summary: '',
            category: '',
            severity: '',
            checklist: [],
            approverName: '',
          })
        : null;

      // Send exactly one chain email per sign-off:
      // first approver in To, remaining approvers in CC, then custom CC list.
      if (approverData.length > 0) {
        const toApproverEmails = approverData.map((a) => a.email);
        const toApproverNames = approverData.map((a) => a.name);
        const creatorCc = creatorEmail ? [creatorEmail] : [];
        const chainCcEmails = [...creatorCc, ...resolvedCcEmails];

        void (async () => {
          try {
            let emailResult;

            if (resubmissionFromSignoffId) {
              const reasonParts = [
                effectiveRejectionDetails?.summary ? `Summary: ${effectiveRejectionDetails.summary}` : '',
                effectiveRejectionDetails?.comments ? `Comments: ${effectiveRejectionDetails.comments}` : '',
                effectiveRejectionDetails?.category ? `Category: ${effectiveRejectionDetails.category}` : '',
                effectiveRejectionDetails?.severity ? `Severity: ${effectiveRejectionDetails.severity}` : '',
              ].filter(Boolean);

              const rejectionReasonText = reasonParts.length > 0
                ? reasonParts.join(' | ')
                : 'No rejection reason was available from the previous decision.';

              const aiChecklistResult = await generateResubmissionUpdateChecklist({
                creatorName,
                projectTitle: String(formData.projectTitle || ''),
                rejectionReason: rejectionReasonText,
                resubmissionNotes: String(formData.resubmissionNotes || ''),
                existingChecklist: effectiveRejectionDetails?.checklist || [],
              });

              emailResult = await sendResubmissionEmail(
                toApproverEmails,
                toApproverNames,
                creatorName,
                formData.projectTitle,
                signoffDoc.id as string,
                rejectionReasonText,
                formData.resubmissionNotes || 'Updates have been made to address the rejection feedback.',
                aiChecklistResult.items,
                documentPath,
                threadMessageId || undefined,
                creatorSignature,
                chainCcEmails
              );

              logAuditEvent({
                eventType: 'signoff.resubmission-checklist-generated',
                entityType: 'signoff_document',
                entityId: String(signoffDoc.id),
                actorId: userId,
                metadata: {
                  usedAI: aiChecklistResult.usedAI,
                  modelUsed: aiChecklistResult.modelUsed || null,
                  itemCount: aiChecklistResult.items.length,
                  sourceRejectionSignoffId: resubmissionFromSignoffId,
                },
              });
            } else {
              emailResult = await sendApprovalRequest(
                toApproverEmails,
                toApproverNames,
                formData.projectTitle,
                documentPath,
                signoffDoc.id as string,
                creatorEmail,
                risk.level,
                threadMessageId || undefined,
                creatorSignature,
                chainCcEmails
              );
            }

            console.log('[SignOff] Approval chain email sent. toApprovers:', toApproverEmails.join(', '), 'ccChain:', chainCcEmails.join(', '), 'messageId:', emailResult.messageId);

            logAuditEvent({
              eventType: resubmissionFromSignoffId ? 'signoff.resubmission-sent' : 'signoff.approval-request-sent',
              entityType: 'signoff_document',
              entityId: String(signoffDoc.id),
              actorId: userId,
              metadata: {
                toApproverEmails,
                ccEmails: chainCcEmails,
                messageId: emailResult.messageId,
                riskLevel: risk.level,
                isResubmission: !!resubmissionFromSignoffId,
              },
            });

            for (const submissionId of submissionIds) {
              await query(
                `UPDATE submissions SET message_id = ?, sent_date = CURRENT_TIMESTAMP WHERE id = ?`,
                [emailResult.messageId, submissionId]
              );
            }

            await query(
              `UPDATE signoff_documents
               SET thread_message_id = ?
               WHERE id = ?`,
              [emailResult.messageId, signoffDoc.id]
            );

            await query(
              `UPDATE approvals
               SET message_id = ?, in_reply_to_message_id = ?
               WHERE signoff_document_id = ?`,
              [emailResult.messageId, threadMessageId || null, signoffDoc.id]
            );
          } catch (emailErr) {
            console.warn('[SignOff] Approval chain email send failed (non-fatal):', (emailErr as Error).message);

            logAuditEvent({
              eventType: 'signoff.approval-request-email-failed',
              entityType: 'signoff_document',
              entityId: String(signoffDoc.id),
              actorId: userId,
              metadata: {
                toApproverEmails,
                ccEmails: chainCcEmails,
                error: (emailErr as Error).message,
                riskLevel: risk.level,
              },
            });
          }
        })();
      }
    }

    res.status(201).json({
      signoff: signoffDoc,
      documentPath,
      message: routedApprovers.length > 0 
        ? 'Sign-off document generated. Sending to approvers...' 
        : 'Sign-off document generated successfully.',
    });
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : 'Unknown error';
    logger.error('[SignOff] Error generating sign-off', {
      route: '/api/signoff/generate',
      projectId,
      userId,
      jiraStoryKey,
      approverCount: Array.isArray(approverIds) ? approverIds.length : 0,
      hasFormData: !!formData,
      error,
    });
    res.status(500).json({ error: `Failed to generate sign-off document: ${errorMsg}` });
  }
});

// GET - Audit history for a sign-off document
signoffRouter.get('/history/:signoffId', async (req: Request, res: Response) => {
  try {
    const { signoffId } = req.params;
    const result = await query(
      `SELECT ae.*, u.name as actor_name, u.email as actor_email
       FROM audit_events ae
       LEFT JOIN users u ON ae.actor_id = u.id
       WHERE ae.entity_type = 'signoff_document' AND ae.entity_id = ?
       ORDER BY ae.created_at DESC`,
      [signoffId]
    );

    const rows = result.rows.map((row) => {
      const metadataRaw = (row.metadata as string) || '{}';
      let metadata: unknown = {};
      try {
        metadata = JSON.parse(metadataRaw);
      } catch {
        metadata = {};
      }
      return { ...row, metadata };
    });

    res.json(rows);
  } catch (error) {
    console.error('Error fetching sign-off history:', error);
    res.status(500).json({ error: 'Failed to fetch sign-off history' });
  }
});

// GET - Traceability matrix for a sign-off document
signoffRouter.get('/traceability/:signoffId', async (req: Request, res: Response) => {
  try {
    const { signoffId } = req.params;

    const signoffResult = await query(
      `SELECT sd.*, u.name as creator_name
       FROM signoff_documents sd
       JOIN users u ON sd.created_by = u.id
       WHERE sd.id = ?`,
      [signoffId]
    );

    if (signoffResult.rows.length === 0) {
      return res.status(404).json({ error: 'Sign-off document not found' });
    }

    const signoff = signoffResult.rows[0] as Record<string, unknown>;
    const approvalsResult = await query(
      `SELECT id, approver_id, position, status, comments,
              rejection_category, rejection_severity, rejection_checklist
       FROM approvals
       WHERE signoff_document_id = ?`,
      [signoffId]
    );
    const approvals = approvalsResult.rows as Array<Record<string, unknown>>;

    const submissionsResult = await query(
      `SELECT id, status, sent_date, approval_date FROM submissions WHERE signoff_document_id = ?`,
      [signoffId]
    );
    const submissions = submissionsResult.rows as Array<Record<string, unknown>>;

    const auditEventsResult = await query(
      `SELECT event_type, created_at FROM audit_events
       WHERE entity_type = 'signoff_document' AND entity_id = ?
       ORDER BY created_at ASC`,
      [signoffId]
    );
    const auditEvents = auditEventsResult.rows as Array<Record<string, unknown>>;

    const hasRejected = approvals.some((a) => String(a.status) === 'rejected');
    const highRisk = String(signoff.risk_level || 'low').toLowerCase() === 'high';
    const poCount = approvals.filter((a) => String(a.position || '').toLowerCase().includes('product owner')).length;
    const smCount = approvals.filter((a) => String(a.position || '').toLowerCase().includes('scrum master')).length;
    const remindersSent = auditEvents.filter((a) => String(a.event_type) === 'approval.reminder-sent').length;
    const escalationsSent = auditEvents.filter((a) => String(a.event_type) === 'approval.escalated').length;
    const hasAuditTrail = auditEvents.length > 0;

    const checklistRows = approvals
      .filter((a) => a.rejection_checklist)
      .flatMap((a) => {
        try {
          const parsed = JSON.parse(String(a.rejection_checklist || '[]'));
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      }) as Array<Record<string, unknown>>;

    const checklistDone = checklistRows.filter((c) => String(c.status) === 'done').length;

    const matrix = [
      {
        requirement: 'Project-to-Jira key validation enforced',
        status: String(signoff.jira_story_key || '').trim() ? 'pass' : 'partial',
        evidence: ['jira_story_key present on signoff record'],
      },
      {
        requirement: 'Risk assessment recorded',
        status: String(signoff.risk_level || '').trim() ? 'pass' : 'fail',
        evidence: [`risk_level=${String(signoff.risk_level || 'unknown')}`],
      },
      {
        requirement: 'High-risk approval routing policy',
        status: !highRisk ? 'na' : (approvals.length >= 2 && poCount > 0 && smCount > 0 ? 'pass' : 'fail'),
        evidence: [`approvals=${approvals.length}`, `productOwner=${poCount}`, `scrumMaster=${smCount}`],
      },
      {
        requirement: 'Reminder and escalation workflow',
        status: highRisk ? (remindersSent > 0 ? 'pass' : 'fail') : (remindersSent > 0 ? 'pass' : 'na'),
        evidence: [`reminders=${remindersSent}`, `escalations=${escalationsSent}`],
      },
      {
        requirement: 'Structured rejection taxonomy',
        status: !hasRejected
          ? 'na'
          : approvals.every((a) => String(a.status) !== 'rejected' || (a.rejection_category && a.rejection_severity))
            ? 'pass'
            : 'fail',
        evidence: approvals
          .filter((a) => String(a.status) === 'rejected')
          .map((a) => `${a.id}:${String(a.rejection_category || 'none')}/${String(a.rejection_severity || 'none')}`),
      },
      {
        requirement: 'Resubmission checklist captured and tracked',
        status: !hasRejected ? 'na' : (checklistRows.length > 0 ? 'pass' : 'fail'),
        evidence: [`checklist_items=${checklistRows.length}`, `checklist_done=${checklistDone}`],
      },
      {
        requirement: 'Lifecycle audit trail available',
        status: hasAuditTrail ? 'pass' : 'fail',
        evidence: [`audit_events=${auditEvents.length}`],
      },
      {
        requirement: 'Evidence bundle export readiness',
        status: String(signoff.document_path || '').trim() && fs.existsSync(String(signoff.document_path || '')) ? 'pass' : 'fail',
        evidence: [String(signoff.document_path || 'missing')],
      },
      {
        requirement: 'Submission tracking integrity',
        status: submissions.length > 0 ? 'pass' : 'partial',
        evidence: [`submissions=${submissions.length}`],
      },
    ];

    const score = matrix.filter((row) => row.status === 'pass').length;
    const maxScore = matrix.filter((row) => row.status !== 'na').length;

    logAuditEvent({
      eventType: 'signoff.traceability-generated',
      entityType: 'signoff_document',
      entityId: signoffId,
      actorId: String(signoff.created_by || ''),
      metadata: {
        score,
        maxScore,
      },
    });

    res.json({
      signoffId,
      generatedAt: new Date().toISOString(),
      summary: {
        score,
        maxScore,
        passRate: maxScore > 0 ? Number(((score / maxScore) * 100).toFixed(2)) : 0,
      },
      matrix,
    });
  } catch (error) {
    console.error('Error generating traceability matrix:', error);
    res.status(500).json({ error: 'Failed to generate traceability matrix' });
  }
});

// GET - List all sign-off documents (with optional project/approver filter)
signoffRouter.get('/', async (req: Request, res: Response) => {
  const { projectId, approverId } = req.query;

  try {
    const requester = await resolveRequester(req);
    if (!requester) {
      return res.status(401).json({ error: 'userId is required' });
    }

    let sql = `
      SELECT sd.*, p.name as project_name, u.name as creator_name,
        (SELECT COUNT(*) FROM approvals a WHERE a.signoff_document_id = sd.id AND a.status = 'approved') as approved_count,
        (SELECT COUNT(*) FROM approvals a WHERE a.signoff_document_id = sd.id) as total_approvers
      FROM signoff_documents sd
      JOIN projects p ON sd.project_id = p.id
      JOIN users u ON sd.created_by = u.id
    `;
    const params: unknown[] = [];

    const conditions: string[] = ['COALESCE(sd.hidden_in_tracker, 0) = 0'];

    if (projectId) {
      conditions.push(`sd.project_id = $${params.length + 1}`);
      params.push(projectId);
    }

    if (requester.role === 'admin') {
      if (approverId) {
        // Admin can optionally scope by approver.
        conditions.push(`sd.id IN (SELECT signoff_document_id FROM approvals WHERE approver_id = $${params.length + 1})`);
        params.push(approverId);
      }
      // If no approverId specified, admins see all documents
    } else {
      // Non-admin approvers only see documents assigned to themselves
      conditions.push(`sd.id IN (SELECT signoff_document_id FROM approvals WHERE approver_id = $${params.length + 1})`);
      params.push(requester.id);
    }

    sql += ' WHERE ' + conditions.join(' AND ');
    sql += ' ORDER BY sd.created_at DESC';

    const result = await query(sql, params);
    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching sign-offs:', error);
    res.status(500).json({ error: 'Failed to fetch sign-off documents' });
  }
});

// GET - Resubmission context from a rejected sign-off (approvers + email thread id)
signoffRouter.get('/resubmission-context/:signoffId', async (req: Request, res: Response) => {
  try {
    const { signoffId } = req.params;
    const userId = String(req.query.userId || '');

    const sourceResult = await query(
      `SELECT id, created_by, status, cc_emails
       FROM signoff_documents
       WHERE id = ?`,
      [signoffId]
    );

    if (sourceResult.rows.length === 0) {
      return res.status(404).json({ error: 'Source sign-off not found' });
    }

    const source = sourceResult.rows[0] as { created_by?: string; status?: string };
    if (userId && source.created_by && String(source.created_by) !== userId) {
      return res.status(403).json({ error: 'Not allowed to access this resubmission context' });
    }

    const approversResult = await query(
      `SELECT a.approver_id as id, u.name, u.email, a.position
       FROM approvals a
       JOIN users u ON u.id = a.approver_id
       WHERE a.signoff_document_id = ?
       ORDER BY a.created_at ASC`,
      [signoffId]
    );
    const approvers = approversResult.rows;

    const messageResult = await query(
      `SELECT message_id
       FROM approvals
       WHERE signoff_document_id = ?
         AND message_id IS NOT NULL
         AND TRIM(message_id) <> ''
       ORDER BY created_at ASC`,
      [signoffId]
    );
    const messageRows = messageResult.rows as Array<Record<string, unknown>>;

    let threadMessageId = String(messageRows[0]?.message_id || '');
    if (!threadMessageId) {
      const submissionResult = await query(
        `SELECT message_id
         FROM submissions
         WHERE signoff_document_id = ?
           AND message_id IS NOT NULL
           AND TRIM(message_id) <> ''
         ORDER BY created_at ASC`,
        [signoffId]
      );
      const submissionRows = submissionResult.rows as Array<Record<string, unknown>>;
      threadMessageId = String(submissionRows[0]?.message_id || '');
    }

    let ccEmailsList: string[] = [];
    try {
      const rawCcEmails = String((source as Record<string, unknown>).cc_emails || '[]');
      const parsed = JSON.parse(rawCcEmails);
      ccEmailsList = Array.isArray(parsed) ? parsed : [];
    } catch {
      ccEmailsList = [];
    }

    res.json({
      sourceStatus: String(source.status || ''),
      approvers,
      ccEmails: ccEmailsList,
      threadMessageId,
    });
  } catch (error) {
    console.error('Error fetching resubmission context:', error);
    res.status(500).json({ error: 'Failed to fetch resubmission context' });
  }
});

// GET - Single sign-off with approvals
signoffRouter.get('/:id', async (req: Request, res: Response) => {
  try {
    const signoffResult = await query(
      `SELECT sd.*, p.name as project_name FROM signoff_documents sd 
       JOIN projects p ON sd.project_id = p.id WHERE sd.id = ?`,
      [req.params.id]
    );
    if (signoffResult.rows.length === 0) {
      return res.status(404).json({ error: 'Sign-off document not found' });
    }

    const approvalsResult = await query(
      `SELECT a.*, u.name as approver_name, u.email as approver_email 
       FROM approvals a JOIN users u ON a.approver_id = u.id 
       WHERE a.signoff_document_id = ? ORDER BY a.created_at`,
      [req.params.id]
    );

    res.json({
      ...signoffResult.rows[0],
      approvals: approvalsResult.rows,
    });
  } catch (error) {
    console.error('Error fetching sign-off:', error);
    res.status(500).json({ error: 'Failed to fetch sign-off document' });
  }
});

// DELETE - Hide a sign-off record from Approval Tracker without deleting source data
signoffRouter.delete('/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    // Check if document exists
    const existing = await query('SELECT id, created_by FROM signoff_documents WHERE id = ?', [id]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Sign-off document not found' });
    }

    // Soft-delete behavior for tracker only: keep approvals/submissions/dashboard visibility intact.
    await query(
      `UPDATE signoff_documents
       SET hidden_in_tracker = 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [id]
    );

    const actorId = String((existing.rows[0] as { created_by?: string }).created_by || '');
    logAuditEvent({
      eventType: 'signoff.hidden-from-tracker',
      entityType: 'signoff_document',
      entityId: id,
      actorId,
      metadata: {
        reason: 'approval_tracker_remove',
      },
    });

    res.json({ message: 'Sign-off record removed from Approval Tracker view' });
  } catch (error) {
    console.error('Error deleting sign-off:', error);
    res.status(500).json({ error: 'Failed to update sign-off visibility' });
  }
});

// GET - List user's submissions (sent sign-offs with approval status)
signoffRouter.get('/submissions/my/:userId', async (req: Request, res: Response) => {
  try {
    const { userId: urlUserId } = req.params;
    const { status } = req.query;

    // Respect x-user-id header (switched user context) over URL parameter
    const headerUserId = String(req.headers['x-user-id'] || '').trim();
    const resolvedUserId = headerUserId || urlUserId;

    let sql = `
      SELECT 
        s.id, s.signoff_document_id, s.sent_to_name, s.sent_to_email, 
        s.sent_date, s.status, s.approval_date, s.approved_by_name,
        sd.project_title, sd.jira_story_key, sd.project_id, p.name as project_name
      FROM submissions s
      JOIN signoff_documents sd ON s.signoff_document_id = sd.id
      JOIN projects p ON sd.project_id = p.id
      WHERE s.user_id = ?
    `;
    const params: unknown[] = [resolvedUserId];

    sql += ' ORDER BY s.sent_date DESC';

    const result = await query(sql, params);
    const rows = result.rows as Array<Record<string, unknown>>;

    // If a submission was later approved for the same story/project, suppress only older rejected rows
    // so the user does not keep seeing stale rejection entries after successful resubmission.
    const latestApprovedByKey = new Map<string, number>();
    for (const row of rows) {
      if (String(row.status || '') === 'approved') {
        const key = `${String(row.project_id || '')}::${String(row.jira_story_key || '')}`;
        const sentAt = new Date(String(row.sent_date || '')).getTime();
        if (!Number.isNaN(sentAt)) {
          const currentLatest = latestApprovedByKey.get(key) || 0;
          if (sentAt > currentLatest) {
            latestApprovedByKey.set(key, sentAt);
          }
        }
      }
    }

    const normalizedRows = rows.filter((row) => {
      if (String(row.status || '') !== 'rejected') {
        return true;
      }
      const key = `${String(row.project_id || '')}::${String(row.jira_story_key || '')}`;
      const latestApprovedAt = latestApprovedByKey.get(key);
      if (!latestApprovedAt) {
        return true;
      }
      const rejectedSentAt = new Date(String(row.sent_date || '')).getTime();
      if (Number.isNaN(rejectedSentAt)) {
        return true;
      }
      return rejectedSentAt >= latestApprovedAt;
    });

    const filteredRows = status
      ? normalizedRows.filter((row) => String(row.status || '') === String(status))
      : normalizedRows;

    // submissions table stores one row per approver; My Submissions should show one row per sign-off.
    // Rows are already sorted by sent_date DESC, so keep the first (latest) row per signoff_document_id.
    const uniqueBySignoff = new Set<string>();
    const deduplicatedRows = filteredRows.filter((row) => {
      const signoffDocumentId = String(row.signoff_document_id || '').trim();
      if (!signoffDocumentId) {
        return false;
      }
      if (uniqueBySignoff.has(signoffDocumentId)) {
        return false;
      }
      uniqueBySignoff.add(signoffDocumentId);
      return true;
    });

    res.json(deduplicatedRows);
  } catch (error) {
    console.error('Error fetching user submissions:', error);
    res.status(500).json({ error: 'Failed to fetch submissions' });
  }
});

// GET - Download sign-off document
signoffRouter.get('/document/:signoffId/download', async (req: Request, res: Response) => {
  try {
    const { signoffId } = req.params;
    const requester = await resolveRequester(req);
    if (!requester) {
      return res.status(401).json({ error: 'userId is required' });
    }

    if (!(await canAccessSignoff(signoffId, requester))) {
      logAuditEvent({
        eventType: 'signoff.document-download-denied',
        entityType: 'signoff_document',
        entityId: signoffId,
        actorId: requester.id,
        metadata: {
          reason: 'not-authorized',
        },
      });
      return res.status(403).json({ error: 'Not authorized to download this document' });
    }

    const result = await query(
      `SELECT document_path, project_title FROM signoff_documents WHERE id = ?`,
      [signoffId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Sign-off document not found' });
    }

    const doc = result.rows[0] as { document_path: string; project_title: string };
    const filePath = doc.document_path;

    // SAST-06: path traversal guard — ensure file is inside the generated-signoffs directory
    const SAFE_DIR = path.resolve(process.cwd(), '..', 'generated-signoffs');
    const resolvedPath = path.resolve(filePath);
    if (!resolvedPath.startsWith(SAFE_DIR + path.sep) && resolvedPath !== SAFE_DIR) {
      return res.status(403).json({ error: 'Access denied' });
    }

    if (!fs.existsSync(resolvedPath)) {
      return res.status(404).json({ error: 'Document file not found on disk' });
    }

    logAuditEvent({
      eventType: 'signoff.document-downloaded',
      entityType: 'signoff_document',
      entityId: signoffId,
      actorId: requester.id,
      metadata: {
        source: 'api.signoff.document.download',
      },
    });

    res.download(resolvedPath, `SignOff_${doc.project_title}.docx`, (err) => {
      if (err) {
        console.error('Error downloading document:', err);
      }
    });
  } catch (error) {
    console.error('Error downloading document:', error);
    res.status(500).json({ error: 'Failed to download document' });
  }
});

// POST - Upload sign-off document to SharePoint
signoffRouter.post('/document/:signoffId/upload-sharepoint', async (req: Request, res: Response) => {
  try {
    const { signoffId } = req.params;
    const requester = await resolveRequester(req);
    if (!requester) {
      return res.status(401).json({ error: 'userId is required' });
    }

    if (!(await canAccessSignoff(signoffId, requester))) {
      logAuditEvent({
        eventType: 'signoff.sharepoint-upload-denied',
        entityType: 'signoff_document',
        entityId: signoffId,
        actorId: requester.id,
        metadata: {
          reason: 'not-authorized',
        },
      });
      return res.status(403).json({ error: 'Not authorized to upload this document' });
    }

    // Check if SharePoint service is configured
    const sharepointService = initializeSharePointService();
    if (!sharepointService) {
      return res.status(503).json({ error: 'SharePoint service not configured' });
    }

    // Get document info
    const result = await query(
      `SELECT document_path, project_title, sharepoint_url, sharepoint_uploaded_at FROM signoff_documents WHERE id = ?`,
      [signoffId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Sign-off document not found' });
    }

    const doc = result.rows[0] as {
      document_path: string;
      project_title: string;
      sharepoint_url: string | null;
      sharepoint_uploaded_at: Date | null;
    };
    const filePath = doc.document_path;

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Document file not found on disk' });
    }

    // If already uploaded within the last hour, return cached URL
    if (doc.sharepoint_url && doc.sharepoint_uploaded_at) {
      const hourAgo = new Date(Date.now() - 3600000);
      if (new Date(doc.sharepoint_uploaded_at) > hourAgo) {
        logAuditEvent({
          eventType: 'signoff.sharepoint-upload-cached',
          entityType: 'signoff_document',
          entityId: signoffId,
          actorId: requester.id,
          metadata: {
            url: doc.sharepoint_url,
          },
        });
        return res.json({
          success: true,
          webUrl: doc.sharepoint_url,
          cached: true,
          message: 'Using previously uploaded document',
        });
      }
    }

    // Upload to SharePoint
    const fileName = `SignOff_${doc.project_title.replace(/[^a-zA-Z0-9-_]/g, '_')}.docx`;
    const uploadResult = await sharepointService.uploadDocument(filePath, undefined, fileName);

    if (!uploadResult.success) {
      console.error('[SharePoint Upload] Failed:', uploadResult.error);
      logAuditEvent({
        eventType: 'signoff.sharepoint-upload-failed',
        entityType: 'signoff_document',
        entityId: signoffId,
        actorId: requester.id,
        metadata: {
          error: uploadResult.error,
        },
      });
      return res.status(500).json({
        success: false,
        error: uploadResult.error || 'Failed to upload to SharePoint',
      });
    }

    const pdfBaseName = path.parse(fileName).name;
    let pdfUploadResult = {
      success: false,
      error: 'Unable to create PDF copy',
    } as Awaited<ReturnType<typeof sharepointService.uploadPdfCopyFromDocx>>;

    if (uploadResult.driveId && uploadResult.itemId) {
      const graphPdfResult = await sharepointService.uploadPdfCopyFromUploadedDocx(
        uploadResult.driveId,
        uploadResult.itemId,
        `${pdfBaseName}.pdf`
      );
      if (graphPdfResult.success) {
        pdfUploadResult = graphPdfResult;
      } else {
        console.warn('[SharePoint Upload] Graph-based PDF conversion failed; falling back to local conversion:', graphPdfResult.error);
        pdfUploadResult = await sharepointService.uploadPdfCopyFromDocx(filePath, undefined, pdfBaseName);
      }
    } else {
      pdfUploadResult = await sharepointService.uploadPdfCopyFromDocx(filePath, undefined, pdfBaseName);
    }
    const pdfSucceeded = Boolean(pdfUploadResult.success);
    const sharepointUploadStatus = pdfSucceeded ? 'success' : 'docx_only';
    if (!pdfSucceeded) {
      console.error('[SharePoint Upload] PDF copy upload failed:', pdfUploadResult.error);
      logAuditEvent({
        eventType: 'signoff.sharepoint-upload-pdf-failed',
        entityType: 'signoff_document',
        entityId: signoffId,
        actorId: requester.id,
        metadata: {
          docxUrl: uploadResult.webUrl,
          error: pdfUploadResult.error,
        },
      });
    }

    // Update database with SharePoint URL
    await query(
      `UPDATE signoff_documents SET sharepoint_url = ?, sharepoint_uploaded_at = NOW(), sharepoint_upload_status = ? WHERE id = ?`,
      [uploadResult.webUrl, sharepointUploadStatus, signoffId]
    );

    logAuditEvent({
      eventType: 'signoff.sharepoint-uploaded',
      entityType: 'signoff_document',
      entityId: signoffId,
      actorId: requester.id,
      metadata: {
        url: uploadResult.webUrl,
        fileName: uploadResult.name,
        pdfUrl: pdfUploadResult.webUrl || null,
        pdfFileName: pdfUploadResult.name || null,
        pdfStatus: pdfSucceeded ? 'success' : 'failed',
        pdfError: pdfSucceeded ? null : pdfUploadResult.error,
      },
    });

    return res.json({
      success: true,
      webUrl: uploadResult.webUrl,
      fileName: uploadResult.name,
      pdfWebUrl: pdfUploadResult.webUrl,
      pdfFileName: pdfUploadResult.name,
      pdfUploadSuccess: pdfSucceeded,
      pdfError: pdfSucceeded ? undefined : (pdfUploadResult.error || 'PDF conversion/upload failed'),
      message: pdfSucceeded
        ? 'DOCX and PDF copies uploaded to SharePoint successfully'
        : 'DOCX uploaded successfully. PDF conversion/upload failed.',
    });
  } catch (error) {
    console.error('Error uploading to SharePoint:', error);
    res.status(500).json({ error: 'Failed to upload document to SharePoint' });
  }
});

// GET - SharePoint folder URLs (derived from current backend env/config)
signoffRouter.get('/sharepoint/folders', async (req: Request, res: Response) => {
  try {
    const requester = await resolveRequester(req);
    if (!requester) {
      return res.status(401).json({ error: 'userId is required' });
    }

    const sharepointService = initializeSharePointService();
    if (!sharepointService) {
      return res.status(503).json({ error: 'SharePoint service not configured' });
    }

    const urls = await sharepointService.getConfiguredFolderUrls();
    return res.json(urls);
  } catch (error) {
    console.error('Error getting SharePoint folder URLs:', error);
    return res.status(500).json({ error: 'Failed to resolve SharePoint folder URLs' });
  }
});

// GET - Get SharePoint URL for a document
signoffRouter.get('/document/:signoffId/sharepoint-url', async (req: Request, res: Response) => {
  try {
    const { signoffId } = req.params;
    const requester = await resolveRequester(req);
    if (!requester) {
      return res.status(401).json({ error: 'userId is required' });
    }

    if (!(await canAccessSignoff(signoffId, requester))) {
      return res.status(403).json({ error: 'Not authorized to access this document' });
    }

    const result = await query(
      `SELECT sharepoint_url, sharepoint_uploaded_at FROM signoff_documents WHERE id = ?`,
      [signoffId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Sign-off document not found' });
    }

    const doc = result.rows[0] as {
      sharepoint_url: string | null;
      sharepoint_uploaded_at: Date | null;
    };

    if (!doc.sharepoint_url) {
      return res.status(404).json({
        error: 'Document not yet uploaded to SharePoint',
        message: 'Please upload the document first',
      });
    }

    return res.json({
      sharepoint_url: doc.sharepoint_url,
      uploaded_at: doc.sharepoint_uploaded_at,
    });
  } catch (error) {
    console.error('Error getting SharePoint URL:', error);
    res.status(500).json({ error: 'Failed to get SharePoint URL' });
  }
});

// GET - Download sign-off evidence bundle (zip)
signoffRouter.get('/document/:signoffId/evidence-bundle', async (req: Request, res: Response) => {
  try {
    const { signoffId } = req.params;
    const requester = await resolveRequester(req);
    if (!requester) {
      return res.status(401).json({ error: 'userId is required' });
    }

    if (!(await canAccessSignoff(signoffId, requester))) {
      logAuditEvent({
        eventType: 'signoff.evidence-bundle-download-denied',
        entityType: 'signoff_document',
        entityId: signoffId,
        actorId: requester.id,
        metadata: {
          reason: 'not-authorized',
        },
      });
      return res.status(403).json({ error: 'Not authorized to export this evidence bundle' });
    }

    const signoffResult = await query(
      `SELECT sd.*, p.name as project_name, u.name as creator_name, u.email as creator_email
       FROM signoff_documents sd
       JOIN projects p ON sd.project_id = p.id
       JOIN users u ON sd.created_by = u.id
       WHERE sd.id = ?`,
      [signoffId]
    );

    if (signoffResult.rows.length === 0) {
      return res.status(404).json({ error: 'Sign-off document not found' });
    }

    const signoff = signoffResult.rows[0] as Record<string, unknown>;
    const documentPath = String(signoff.document_path || '');
    if (!documentPath || !fs.existsSync(documentPath)) {
      return res.status(404).json({ error: 'Document file not found on disk' });
    }

    const evidenceCandidates = new Set<string>();
    const addIfExists = (candidatePath: string): void => {
      if (candidatePath && fs.existsSync(candidatePath)) {
        evidenceCandidates.add(path.resolve(candidatePath));
      }
    };

    const docDir = path.dirname(documentPath);
    addIfExists(documentPath);

    const namedEvidences = String(signoff.test_evidences || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);

    for (const filename of namedEvidences) {
      addIfExists(path.join(docDir, filename));
      addIfExists(path.resolve(process.cwd(), '..', 'uploads', 'evidence', filename));
      addIfExists(path.resolve(process.cwd(), '..', 'generated-signoffs', filename));
    }

    // Include sibling copied evidence files generated with naming convention: <docname>_Evidence.*
    const docBase = path.basename(documentPath, path.extname(documentPath));
    const siblingFiles = fs.readdirSync(docDir);
    for (const sibling of siblingFiles) {
      if (sibling.startsWith(`${docBase}_Evidence`)) {
        addIfExists(path.join(docDir, sibling));
      }
    }

    const approvalsResult = await query(
      `SELECT id, approver_id, position, status, approved_at, comments,
              rejection_category, rejection_severity, rejection_tags, rejection_summary,
              rejection_checklist, reminder_count, last_reminder_at, created_at
       FROM approvals
       WHERE signoff_document_id = ?
       ORDER BY created_at ASC`,
      [signoffId]
    );

    const auditResult = await query(
      `SELECT * FROM audit_events
       WHERE entity_type = 'signoff_document' AND entity_id = ?
       ORDER BY created_at ASC`,
      [signoffId]
    );

    const bundleName = `EvidenceBundle_${String(signoff.project_title || 'signoff').replace(/[^a-zA-Z0-9_-]/g, '_')}_${signoffId}.zip`;
    // S8: strip control chars from dynamic filename before setting header
    const safeBundleName = bundleName.replace(/[\r\n"\x00-\x1f]/g, '_');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${safeBundleName}"`);

    const archive = archiver('zip', { zlib: { level: 9 } });
    archive.on('error', (error: Error) => {
      console.error('Error creating evidence bundle:', error);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to create evidence bundle' });
      } else {
        res.end();
      }
    });

    archive.pipe(res);

    // Add files
    let docAdded = false;
    for (const absPath of evidenceCandidates) {
      const filename = path.basename(absPath);
      if (path.resolve(absPath) === path.resolve(documentPath)) {
        archive.file(absPath, { name: `document/${filename}` });
        docAdded = true;
      } else {
        archive.file(absPath, { name: `evidence/${filename}` });
      }
    }

    if (!docAdded) {
      archive.file(documentPath, { name: `document/${path.basename(documentPath)}` });
    }

    const manifest = {
      generatedAt: new Date().toISOString(),
      signoff: {
        id: signoff.id,
        projectTitle: signoff.project_title,
        projectName: signoff.project_name,
        projectId: signoff.project_id,
        jiraStoryKey: signoff.jira_story_key,
        status: signoff.status,
        riskLevel: signoff.risk_level,
        creator: {
          id: signoff.created_by,
          name: signoff.creator_name,
          email: signoff.creator_email,
        },
        generatedAt: signoff.generated_at,
      },
      includedFiles: Array.from(evidenceCandidates).map((p) => path.basename(p)),
      approvalsCount: approvalsResult.rows.length,
      auditEventCount: auditResult.rows.length,
    };

    archive.append(JSON.stringify(manifest, null, 2), { name: 'metadata/manifest.json' });
    archive.append(JSON.stringify(approvalsResult.rows, null, 2), { name: 'metadata/approvals.json' });
    archive.append(JSON.stringify(auditResult.rows, null, 2), { name: 'metadata/audit-history.json' });

    logAuditEvent({
      eventType: 'signoff.evidence-bundle-downloaded',
      entityType: 'signoff_document',
      entityId: signoffId,
      actorId: requester.id,
      metadata: {
        source: 'api.signoff.document.evidence-bundle',
      },
    });

    await archive.finalize();
  } catch (error) {
    console.error('Error exporting evidence bundle:', error);
    res.status(500).json({ error: 'Failed to export evidence bundle' });
  }
});
