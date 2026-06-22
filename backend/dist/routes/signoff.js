"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.signoffRouter = void 0;
const express_1 = require("express");
const multer_1 = __importDefault(require("multer"));
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const archiver = require("archiver");
const db_1 = require("../db");
const jiraService_1 = require("../services/jiraService");
const aiService_1 = require("../services/aiService");
const documentService_1 = require("../services/documentService");
const emailService_1 = require("../services/emailService");
const projectJiraMapping_1 = require("../services/projectJiraMapping");
const riskService_1 = require("../services/riskService");
const auditService_1 = require("../services/auditService");
exports.signoffRouter = (0, express_1.Router)();
function normalizeAdditionalComments(value) {
    const raw = String(value || '').trim();
    if (!raw)
        return 'NA';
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
function resolveRequesterId(req) {
    const queryUserId = String(req.query.userId || '').trim();
    const headerUserId = String(req.headers['x-user-id'] || '').trim();
    return queryUserId || headerUserId;
}
function resolveRequester(req) {
    const requesterId = resolveRequesterId(req);
    if (!requesterId) {
        return null;
    }
    const requesterResult = (0, db_1.query)('SELECT id, role FROM users WHERE id = $1', [requesterId]);
    if (requesterResult.rows.length === 0) {
        return null;
    }
    const requester = requesterResult.rows[0];
    return {
        id: String(requester.id || ''),
        role: String(requester.role || 'qa_engineer').toLowerCase(),
    };
}
function canAccessSignoff(signoffId, requester) {
    if (!signoffId || !requester.id) {
        return false;
    }
    if (requester.role === 'admin') {
        return true;
    }
    const signoffOwnerResult = (0, db_1.query)('SELECT created_by FROM signoff_documents WHERE id = $1', [signoffId]);
    const ownerId = String(signoffOwnerResult.rows[0]?.created_by || '');
    if (ownerId && ownerId === requester.id) {
        return true;
    }
    const approverResult = (0, db_1.query)('SELECT 1 FROM approvals WHERE signoff_document_id = $1 AND approver_id = $2 LIMIT 1', [signoffId, requester.id]);
    return approverResult.rows.length > 0;
}
// File upload storage for evidence documents
const evidenceDir = path_1.default.resolve(process.cwd(), '..', 'uploads', 'evidence');
if (!fs_1.default.existsSync(evidenceDir)) {
    fs_1.default.mkdirSync(evidenceDir, { recursive: true });
}
const upload = (0, multer_1.default)({ dest: evidenceDir });
// POST - Upload evidence file
exports.signoffRouter.post('/upload-evidence', upload.single('file'), (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: 'No file uploaded' });
    }
    // Rename to original filename
    const originalName = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    const destPath = path_1.default.join(evidenceDir, originalName);
    fs_1.default.renameSync(req.file.path, destPath);
    res.json({ filePath: destPath, filename: originalName });
});
// POST - Fetch Jira data for a story
exports.signoffRouter.post('/fetch-jira', async (req, res) => {
    const { jiraStoryKeyOrUrl, projectId } = req.body;
    if (!jiraStoryKeyOrUrl || !projectId) {
        return res.status(400).json({ error: 'jiraStoryKeyOrUrl and projectId are required' });
    }
    try {
        const projectResult = (0, db_1.query)('SELECT prj_id, jira_project_key FROM projects WHERE id = $1', [projectId]);
        if (projectResult.rows.length === 0) {
            return res.status(404).json({ error: 'Project not found' });
        }
        const project = projectResult.rows[0];
        const allowedProjectKeys = (0, projectJiraMapping_1.resolveAllowedJiraKeys)(project.prj_id, project.jira_project_key);
        const storyKey = (0, jiraService_1.extractStoryKey)(jiraStoryKeyOrUrl);
        const incomingProjectKey = storyKey.split('-')[0]?.toUpperCase();
        if (incomingProjectKey && !(0, projectJiraMapping_1.isJiraProjectKeyAllowed)(incomingProjectKey, allowedProjectKeys)) {
            return res.status(400).json({
                error: `Not a correct project key for this project. Expected Jira key(s): ${allowedProjectKeys.join(', ')}`,
            });
        }
        const jiraData = await (0, jiraService_1.fetchAllDataForSignoff)(jiraStoryKeyOrUrl);
        if (!(0, projectJiraMapping_1.isJiraProjectKeyAllowed)(jiraData.projectKey, allowedProjectKeys)) {
            return res.status(400).json({
                error: `Not a correct project key for this project. Expected Jira key(s): ${allowedProjectKeys.join(', ')}`,
            });
        }
        res.json(jiraData);
    }
    catch (error) {
        console.error('Error fetching Jira data:', error);
        res.status(500).json({
            error: 'Failed to fetch Jira data. You can proceed with manual entry.',
            fallbackToManual: true
        });
    }
});
// GET - Proxy Jira attachment download via service credentials
exports.signoffRouter.get('/jira-attachment/:attachmentId/:filename?', async (req, res) => {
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
        const safeFilename = decodedFilename.replace(/[\r\n"]/g, '_');
        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
        res.setHeader('Cache-Control', 'no-store');
        return res.send(fileBuffer);
    }
    catch (error) {
        console.error('Error proxying Jira attachment:', error);
        return res.status(500).json({ error: 'Failed to proxy Jira attachment' });
    }
});
// POST - Generate AI questions for missing fields
exports.signoffRouter.post('/generate-questions', async (req, res) => {
    const { jiraData } = req.body;
    try {
        const questions = await (0, aiService_1.generateQuestions)(jiraData || {});
        res.json({ questions });
    }
    catch (error) {
        console.error('Error generating AI questions, using fallback:', error.message);
        // Return fallback questions instead of failing
        const { generateFallbackQuestionsFromRoute } = await Promise.resolve().then(() => __importStar(require('../services/aiService')));
        const fallbackQuestions = generateFallbackQuestionsFromRoute(jiraData || {});
        res.json({ questions: fallbackQuestions });
    }
});
// POST - Generate full AI draft payload for sign-off document (manual review remains in UI)
exports.signoffRouter.post('/generate-draft', async (req, res) => {
    const { jiraData, existingAnswers } = req.body;
    try {
        const payload = await (0, aiService_1.generateStructuredSignoffPayload)(jiraData || {}, existingAnswers || {});
        const validation = (0, aiService_1.validateSignoffPayload)(payload);
        res.json({ payload: validation.normalizedPayload, validation });
    }
    catch (error) {
        console.error('Error generating AI draft payload:', error);
        res.status(500).json({ error: 'Failed to generate AI draft payload' });
    }
});
// POST - Generate sign-off document
exports.signoffRouter.post('/generate', async (req, res) => {
    const { projectId, userId, jiraStoryKey, jiraStoryUrl, formData, approverIds, resubmissionFromSignoffId } = req.body;
    if (!projectId || !userId || !formData) {
        return res.status(400).json({ error: 'projectId, userId, and formData are required' });
    }
    try {
        // Ensure project exists
        const existingProject = (0, db_1.query)('SELECT id, prj_id, jira_project_key FROM projects WHERE id = $1', [projectId]);
        if (existingProject.rows.length === 0) {
            const prjId = formData.projectPrjId || `PRJ-${projectId.slice(0, 8)}`;
            console.log('[SignOff] Creating project:', projectId, 'prj_id:', prjId);
            (0, db_1.query)(`INSERT OR IGNORE INTO projects (id, name, prj_id, description) VALUES ($1, $2, $3, $4)`, [projectId, formData.projectTitle || 'Unknown Project', prjId, formData.projectDescription || '']);
        }
        else if (jiraStoryKey) {
            const existingProjectData = existingProject.rows[0];
            const allowedProjectKeys = (0, projectJiraMapping_1.resolveAllowedJiraKeys)(existingProjectData.prj_id, existingProjectData.jira_project_key);
            const storyKeys = String(jiraStoryKey)
                .split(',')
                .map((value) => value.trim())
                .filter(Boolean);
            const invalidStory = storyKeys.find((key) => {
                const storyProjectKey = key.split('-')[0]?.toUpperCase();
                return storyProjectKey && !(0, projectJiraMapping_1.isJiraProjectKeyAllowed)(storyProjectKey, allowedProjectKeys);
            });
            if (invalidStory) {
                return res.status(400).json({
                    error: `Not a correct project key for this project. Expected Jira key(s): ${allowedProjectKeys.join(', ')}`,
                });
            }
        }
        // Ensure user exists
        const existingUser = (0, db_1.query)('SELECT id FROM users WHERE id = $1', [userId]);
        if (existingUser.rows.length === 0) {
            console.log('[SignOff] Creating user:', userId);
            (0, db_1.query)(`INSERT OR IGNORE INTO users (id, name, email, role) VALUES ($1, $2, $3, $4)`, [userId, 'Unknown User', `user-${userId.slice(0, 8)}@adusa.com`, 'creator']);
        }
        const creatorResult = (0, db_1.query)('SELECT email FROM users WHERE id = $1', [userId]);
        const creatorEmail = creatorResult.rows[0]?.email;
        const projectDefaultsResult = (0, db_1.query)('SELECT default_approvers FROM projects WHERE id = $1', [projectId]);
        const defaultApproversRaw = projectDefaultsResult.rows[0]?.default_approvers;
        let defaultApprovers = [];
        if (defaultApproversRaw) {
            try {
                const parsed = JSON.parse(defaultApproversRaw);
                if (Array.isArray(parsed)) {
                    defaultApprovers = parsed;
                }
            }
            catch {
                defaultApprovers = [];
            }
        }
        const normalize = (value) => (value || '').trim().toLowerCase();
        const hasRole = (list, roleName) => list.some((a) => normalize(a.position).includes(roleName));
        const hasIdentity = (list, candidate) => {
            const cEmail = normalize(candidate.email);
            const cName = normalize(candidate.name);
            return list.some((a) => normalize(a.email) === cEmail || normalize(a.name) === cName);
        };
        const routedApprovers = (approverIds || []).map((a) => ({ ...a }));
        let threadMessageId = '';
        if (resubmissionFromSignoffId) {
            const sourceRows = (0, db_1.query)(`SELECT id, created_by, status
         FROM signoff_documents
         WHERE id = $1`, [resubmissionFromSignoffId]).rows;
            if (sourceRows.length > 0) {
                const source = sourceRows[0];
                const isOwner = String(source.created_by || '') === String(userId || '');
                const isRejected = String(source.status || '') === 'rejected';
                if (isOwner && isRejected) {
                    if (routedApprovers.length === 0) {
                        const sourceApprovers = (0, db_1.query)(`SELECT a.approver_id as id, u.name, u.email, a.position
               FROM approvals a
               JOIN users u ON u.id = a.approver_id
               WHERE a.signoff_document_id = $1
               ORDER BY a.created_at ASC`, [resubmissionFromSignoffId]).rows;
                        for (const approver of sourceApprovers) {
                            routedApprovers.push({
                                id: String(approver.id || ''),
                                name: String(approver.name || ''),
                                email: String(approver.email || ''),
                                position: String(approver.position || 'approver'),
                            });
                        }
                    }
                    const sourceMessageRows = (0, db_1.query)(`SELECT message_id
             FROM approvals
             WHERE signoff_document_id = $1
               AND message_id IS NOT NULL
               AND TRIM(message_id) <> ''
             ORDER BY created_at ASC`, [resubmissionFromSignoffId]).rows;
                    threadMessageId = String(sourceMessageRows[0]?.message_id || '');
                    if (!threadMessageId) {
                        const sourceSubmissionRows = (0, db_1.query)(`SELECT message_id
               FROM submissions
               WHERE signoff_document_id = $1
                 AND message_id IS NOT NULL
                 AND TRIM(message_id) <> ''
               ORDER BY created_at ASC`, [resubmissionFromSignoffId]).rows;
                        threadMessageId = String(sourceSubmissionRows[0]?.message_id || '');
                    }
                }
            }
        }
        const risk = (0, riskService_1.assessSignoffRisk)(formData || {});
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
            const po = routedApprovers.find((a) => a.position?.toLowerCase().includes('product owner'));
            const sm = routedApprovers.find((a) => a.position?.toLowerCase().includes('scrum master'));
            if (po)
                formData.productOwner = po.name;
            if (sm)
                formData.scrumMaster = sm.name;
        }
        // Enforce strict schema before rendering the document template.
        const validation = (0, aiService_1.validateSignoffPayload)((formData || {}));
        if (!validation.valid) {
            return res.status(400).json({
                error: 'Invalid sign-off payload',
                details: validation.errors,
            });
        }
        const validatedFormData = validation.normalizedPayload;
        // Compact long narrative sections for template safety; uses AI when available.
        const refinedNarratives = await (0, aiService_1.refineNarrativesForTemplate)({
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
        const documentPath = await (0, documentService_1.generateSignOffDocument)({
            ...preparedFormData,
            additionalComments: normalizedComments,
            riskSummary,
        });
        const signoffId = (0, db_1.generateId)();
        // Save to database
        const signoffResult = (0, db_1.query)(`INSERT INTO signoff_documents (
        id, project_id, created_by, jira_story_key, jira_story_url, status,
        project_title, project_prj_id, project_release_name, sprint_name,
        project_description, applications_under_test, testing_phases,
        deliverables_completed, in_scope_items, out_of_scope_items,
        signoff_response, outstanding_issues, additional_comments,
        exit_criteria, defect_matrix, test_evidences, defect_summary,
        execution_report_link, risk_level, document_path, generated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,datetime('now'))
      RETURNING *`, [
            signoffId, projectId, userId, jiraStoryKey, jiraStoryUrl, 'pending_approval',
            preparedFormData.projectTitle, preparedFormData.projectPrjId, preparedFormData.projectReleaseName,
            preparedFormData.sprintName, preparedFormData.projectDescription, JSON.stringify(preparedFormData.applicationsUnderTest || []),
            JSON.stringify(preparedFormData.testingPhases || {}), JSON.stringify(preparedFormData.deliverablesCompleted || []),
            preparedFormData.inScopeItems, preparedFormData.outOfScopeItems, preparedFormData.signoffResponse,
            preparedFormData.outstandingIssues, normalizedComments,
            JSON.stringify(preparedFormData.exitCriteria || []), JSON.stringify(preparedFormData.defectMatrix || {}),
            preparedFormData.testEvidences, preparedFormData.defectSummary, preparedFormData.executionReportLink, risk.level,
            documentPath
        ]);
        const signoffDoc = signoffResult.rows[0];
        (0, auditService_1.logAuditEvent)({
            eventType: 'signoff.generated',
            entityType: 'signoff_document',
            entityId: String(signoffDoc.id),
            actorId: userId,
            metadata: {
                projectId,
                riskLevel: risk.level,
                approverCount: routedApprovers.length,
                jiraStoryKey: jiraStoryKey || null,
                narrativeCompactionWithAI: refinedNarratives.usedAI,
            },
        });
        // Create approval records and send emails
        if (routedApprovers.length > 0) {
            const approverEmails = [];
            const approverNames = [];
            const approverData = [];
            for (const approver of routedApprovers) {
                console.log('[SignOff] Processing approver:', JSON.stringify(approver));
                // Ensure approver exists in users table
                const approverId = approver.id || (0, db_1.generateId)();
                const approverEmail = approver.email || `${approver.name.replace(/\s/g, '.')}@adusa.com`;
                // Try to find by id first, then by email
                let existing = (0, db_1.query)('SELECT id FROM users WHERE id = $1', [approverId]);
                if (existing.rows.length === 0) {
                    existing = (0, db_1.query)('SELECT id FROM users WHERE email = $1', [approverEmail]);
                }
                if (existing.rows.length === 0) {
                    console.log('[SignOff] Inserting new user with id:', approverId, 'email:', approverEmail);
                    (0, db_1.query)(`INSERT INTO users (id, name, email, role) VALUES ($1, $2, $3, $4)`, [approverId, approver.name, approverEmail, approver.position || 'approver']);
                    approver.id = approverId;
                }
                else {
                    approver.id = existing.rows[0].id;
                }
                const approvalId = (0, db_1.generateId)();
                (0, db_1.query)(`INSERT INTO approvals (id, signoff_document_id, approver_id, position) VALUES ($1, $2, $3, $4)`, [approvalId, signoffDoc.id, approver.id, approver.position]);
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
            const submissionByEmail = new Map();
            for (const approver of approverData) {
                const submissionId = (0, db_1.generateId)();
                (0, db_1.query)(`INSERT INTO submissions (
            id, signoff_document_id, user_id, sent_to_email, sent_to_name,
            document_path, message_id, status
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [
                    submissionId,
                    signoffDoc.id,
                    userId,
                    approver.email,
                    approver.name,
                    documentPath,
                    '',
                    'pending'
                ]);
                submissionByEmail.set(approver.email.trim().toLowerCase(), submissionId);
            }
            // Send emails asynchronously so generation is not blocked by SMTP retry latency.
            for (const approver of approverData) {
                void (async () => {
                    try {
                        const emailResult = await (0, emailService_1.sendApprovalRequest)([approver.email], [approver.name], formData.projectTitle, documentPath, signoffDoc.id, creatorEmail, risk.level, threadMessageId || undefined);
                        console.log('[SignOff] Email sent to approver:', approver.email, 'messageId:', emailResult.messageId);
                        (0, auditService_1.logAuditEvent)({
                            eventType: 'signoff.approval-request-sent',
                            entityType: 'signoff_document',
                            entityId: String(signoffDoc.id),
                            actorId: userId,
                            metadata: {
                                approverEmail: approver.email,
                                messageId: emailResult.messageId,
                                riskLevel: risk.level,
                            },
                        });
                        const submissionId = submissionByEmail.get(approver.email.trim().toLowerCase()) || '';
                        if (submissionId) {
                            (0, db_1.query)(`UPDATE submissions SET message_id = $1 WHERE id = $2`, [emailResult.messageId, submissionId]);
                        }
                        // Update approval record with message ID for threading
                        (0, db_1.query)(`UPDATE approvals SET message_id = $1, in_reply_to_message_id = $2
               WHERE signoff_document_id = $3 AND approver_id = $4`, [emailResult.messageId, threadMessageId || null, signoffDoc.id, approver.id]);
                    }
                    catch (emailErr) {
                        console.warn('[SignOff] Email sending failed for approver (non-fatal):', approver.email, emailErr.message);
                        (0, auditService_1.logAuditEvent)({
                            eventType: 'signoff.approval-request-email-failed',
                            entityType: 'signoff_document',
                            entityId: String(signoffDoc.id),
                            actorId: userId,
                            metadata: {
                                approverEmail: approver.email,
                                error: emailErr.message,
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
            message: 'Sign-off document generated and sent to approvers successfully',
        });
    }
    catch (error) {
        console.error('Error generating sign-off:', error);
        res.status(500).json({ error: 'Failed to generate sign-off document' });
    }
});
// GET - Audit history for a sign-off document
exports.signoffRouter.get('/history/:signoffId', async (req, res) => {
    try {
        const { signoffId } = req.params;
        const result = (0, db_1.query)(`SELECT ae.*, u.name as actor_name, u.email as actor_email
       FROM audit_events ae
       LEFT JOIN users u ON ae.actor_id = u.id
       WHERE ae.entity_type = 'signoff_document' AND ae.entity_id = $1
       ORDER BY ae.created_at DESC`, [signoffId]);
        const rows = result.rows.map((row) => {
            const metadataRaw = row.metadata || '{}';
            let metadata = {};
            try {
                metadata = JSON.parse(metadataRaw);
            }
            catch {
                metadata = {};
            }
            return { ...row, metadata };
        });
        res.json(rows);
    }
    catch (error) {
        console.error('Error fetching sign-off history:', error);
        res.status(500).json({ error: 'Failed to fetch sign-off history' });
    }
});
// GET - Traceability matrix for a sign-off document
exports.signoffRouter.get('/traceability/:signoffId', async (req, res) => {
    try {
        const { signoffId } = req.params;
        const signoffResult = (0, db_1.query)(`SELECT sd.*, u.name as creator_name
       FROM signoff_documents sd
       JOIN users u ON sd.created_by = u.id
       WHERE sd.id = $1`, [signoffId]);
        if (signoffResult.rows.length === 0) {
            return res.status(404).json({ error: 'Sign-off document not found' });
        }
        const signoff = signoffResult.rows[0];
        const approvals = (0, db_1.query)(`SELECT id, approver_id, position, status, comments,
              rejection_category, rejection_severity, rejection_checklist
       FROM approvals
       WHERE signoff_document_id = $1`, [signoffId]).rows;
        const submissions = (0, db_1.query)(`SELECT id, status, sent_date, approval_date FROM submissions WHERE signoff_document_id = $1`, [signoffId]).rows;
        const auditEvents = (0, db_1.query)(`SELECT event_type, created_at FROM audit_events
       WHERE entity_type = 'signoff_document' AND entity_id = $1
       ORDER BY created_at ASC`, [signoffId]).rows;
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
            }
            catch {
                return [];
            }
        });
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
                status: String(signoff.document_path || '').trim() && fs_1.default.existsSync(String(signoff.document_path || '')) ? 'pass' : 'fail',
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
        (0, auditService_1.logAuditEvent)({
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
    }
    catch (error) {
        console.error('Error generating traceability matrix:', error);
        res.status(500).json({ error: 'Failed to generate traceability matrix' });
    }
});
// GET - List all sign-off documents (with optional project/approver filter)
exports.signoffRouter.get('/', async (req, res) => {
    const { projectId, approverId } = req.query;
    try {
        const requester = resolveRequester(req);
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
        const params = [];
        const conditions = ['COALESCE(sd.hidden_in_tracker, 0) = 0'];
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
        }
        else {
            // Non-admin users only see signoffs assigned to themselves.
            conditions.push(`sd.id IN (SELECT signoff_document_id FROM approvals WHERE approver_id = $${params.length + 1})`);
            params.push(requester.id);
        }
        sql += ' WHERE ' + conditions.join(' AND ');
        sql += ' ORDER BY sd.created_at DESC';
        const result = (0, db_1.query)(sql, params);
        res.json(result.rows);
    }
    catch (error) {
        console.error('Error fetching sign-offs:', error);
        res.status(500).json({ error: 'Failed to fetch sign-off documents' });
    }
});
// GET - Resubmission context from a rejected sign-off (approvers + email thread id)
exports.signoffRouter.get('/resubmission-context/:signoffId', async (req, res) => {
    try {
        const { signoffId } = req.params;
        const userId = String(req.query.userId || '');
        const sourceResult = (0, db_1.query)(`SELECT id, created_by, status
       FROM signoff_documents
       WHERE id = $1`, [signoffId]);
        if (sourceResult.rows.length === 0) {
            return res.status(404).json({ error: 'Source sign-off not found' });
        }
        const source = sourceResult.rows[0];
        if (userId && source.created_by && String(source.created_by) !== userId) {
            return res.status(403).json({ error: 'Not allowed to access this resubmission context' });
        }
        const approvers = (0, db_1.query)(`SELECT a.approver_id as id, u.name, u.email, a.position
       FROM approvals a
       JOIN users u ON u.id = a.approver_id
       WHERE a.signoff_document_id = $1
       ORDER BY a.created_at ASC`, [signoffId]).rows;
        const messageRows = (0, db_1.query)(`SELECT message_id
       FROM approvals
       WHERE signoff_document_id = $1
         AND message_id IS NOT NULL
         AND TRIM(message_id) <> ''
       ORDER BY created_at ASC`, [signoffId]).rows;
        let threadMessageId = String(messageRows[0]?.message_id || '');
        if (!threadMessageId) {
            const submissionRows = (0, db_1.query)(`SELECT message_id
         FROM submissions
         WHERE signoff_document_id = $1
           AND message_id IS NOT NULL
           AND TRIM(message_id) <> ''
         ORDER BY created_at ASC`, [signoffId]).rows;
            threadMessageId = String(submissionRows[0]?.message_id || '');
        }
        res.json({
            sourceStatus: String(source.status || ''),
            approvers,
            threadMessageId,
        });
    }
    catch (error) {
        console.error('Error fetching resubmission context:', error);
        res.status(500).json({ error: 'Failed to fetch resubmission context' });
    }
});
// GET - Single sign-off with approvals
exports.signoffRouter.get('/:id', async (req, res) => {
    try {
        const signoffResult = (0, db_1.query)(`SELECT sd.*, p.name as project_name FROM signoff_documents sd 
       JOIN projects p ON sd.project_id = p.id WHERE sd.id = $1`, [req.params.id]);
        if (signoffResult.rows.length === 0) {
            return res.status(404).json({ error: 'Sign-off document not found' });
        }
        const approvalsResult = (0, db_1.query)(`SELECT a.*, u.name as approver_name, u.email as approver_email 
       FROM approvals a JOIN users u ON a.approver_id = u.id 
       WHERE a.signoff_document_id = $1 ORDER BY a.created_at`, [req.params.id]);
        res.json({
            ...signoffResult.rows[0],
            approvals: approvalsResult.rows,
        });
    }
    catch (error) {
        console.error('Error fetching sign-off:', error);
        res.status(500).json({ error: 'Failed to fetch sign-off document' });
    }
});
// DELETE - Hide a sign-off record from Approval Tracker without deleting source data
exports.signoffRouter.delete('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        // Check if document exists
        const existing = (0, db_1.query)('SELECT id, created_by FROM signoff_documents WHERE id = $1', [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Sign-off document not found' });
        }
        // Soft-delete behavior for tracker only: keep approvals/submissions/dashboard visibility intact.
        (0, db_1.query)(`UPDATE signoff_documents
       SET hidden_in_tracker = 1, updated_at = datetime('now')
       WHERE id = $1`, [id]);
        const actorId = String(existing.rows[0].created_by || '');
        (0, auditService_1.logAuditEvent)({
            eventType: 'signoff.hidden-from-tracker',
            entityType: 'signoff_document',
            entityId: id,
            actorId,
            metadata: {
                reason: 'approval_tracker_remove',
            },
        });
        res.json({ message: 'Sign-off record removed from Approval Tracker view' });
    }
    catch (error) {
        console.error('Error deleting sign-off:', error);
        res.status(500).json({ error: 'Failed to update sign-off visibility' });
    }
});
// GET - List user's submissions (sent sign-offs with approval status)
exports.signoffRouter.get('/submissions/my/:userId', async (req, res) => {
    try {
        const { userId } = req.params;
        const { status } = req.query;
        let sql = `
      SELECT 
        s.id, s.signoff_document_id, s.sent_to_name, s.sent_to_email, 
        s.sent_date, s.status, s.approval_date, s.approved_by_name,
        sd.project_title, sd.jira_story_key, sd.project_id, p.name as project_name
      FROM submissions s
      JOIN signoff_documents sd ON s.signoff_document_id = sd.id
      JOIN projects p ON sd.project_id = p.id
      WHERE s.user_id = $1
    `;
        const params = [userId];
        sql += ' ORDER BY s.sent_date DESC';
        const result = (0, db_1.query)(sql, params);
        const rows = result.rows;
        // If a submission was later approved for the same story/project, suppress older rejected rows
        // so the user does not keep seeing stale rejection entries after successful resubmission.
        const approvedKeys = new Set();
        for (const row of rows) {
            if (String(row.status || '') === 'approved') {
                const key = `${String(row.project_id || '')}::${String(row.jira_story_key || '')}`;
                approvedKeys.add(key);
            }
        }
        const normalizedRows = rows.filter((row) => {
            if (String(row.status || '') !== 'rejected') {
                return true;
            }
            const key = `${String(row.project_id || '')}::${String(row.jira_story_key || '')}`;
            return !approvedKeys.has(key);
        });
        const filteredRows = status
            ? normalizedRows.filter((row) => String(row.status || '') === String(status))
            : normalizedRows;
        res.json(filteredRows);
    }
    catch (error) {
        console.error('Error fetching user submissions:', error);
        res.status(500).json({ error: 'Failed to fetch submissions' });
    }
});
// GET - Download sign-off document
exports.signoffRouter.get('/document/:signoffId/download', async (req, res) => {
    try {
        const { signoffId } = req.params;
        const requester = resolveRequester(req);
        if (!requester) {
            return res.status(401).json({ error: 'userId is required' });
        }
        if (!canAccessSignoff(signoffId, requester)) {
            (0, auditService_1.logAuditEvent)({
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
        const result = (0, db_1.query)(`SELECT document_path, project_title FROM signoff_documents WHERE id = $1`, [signoffId]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Sign-off document not found' });
        }
        const doc = result.rows[0];
        const filePath = doc.document_path;
        if (!fs_1.default.existsSync(filePath)) {
            return res.status(404).json({ error: 'Document file not found on disk' });
        }
        (0, auditService_1.logAuditEvent)({
            eventType: 'signoff.document-downloaded',
            entityType: 'signoff_document',
            entityId: signoffId,
            actorId: requester.id,
            metadata: {
                source: 'api.signoff.document.download',
            },
        });
        res.download(filePath, `SignOff_${doc.project_title}.docx`, (err) => {
            if (err) {
                console.error('Error downloading document:', err);
            }
        });
    }
    catch (error) {
        console.error('Error downloading document:', error);
        res.status(500).json({ error: 'Failed to download document' });
    }
});
// GET - Download sign-off evidence bundle (zip)
exports.signoffRouter.get('/document/:signoffId/evidence-bundle', async (req, res) => {
    try {
        const { signoffId } = req.params;
        const requester = resolveRequester(req);
        if (!requester) {
            return res.status(401).json({ error: 'userId is required' });
        }
        if (!canAccessSignoff(signoffId, requester)) {
            (0, auditService_1.logAuditEvent)({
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
        const signoffResult = (0, db_1.query)(`SELECT sd.*, p.name as project_name, u.name as creator_name, u.email as creator_email
       FROM signoff_documents sd
       JOIN projects p ON sd.project_id = p.id
       JOIN users u ON sd.created_by = u.id
       WHERE sd.id = $1`, [signoffId]);
        if (signoffResult.rows.length === 0) {
            return res.status(404).json({ error: 'Sign-off document not found' });
        }
        const signoff = signoffResult.rows[0];
        const documentPath = String(signoff.document_path || '');
        if (!documentPath || !fs_1.default.existsSync(documentPath)) {
            return res.status(404).json({ error: 'Document file not found on disk' });
        }
        const evidenceCandidates = new Set();
        const addIfExists = (candidatePath) => {
            if (candidatePath && fs_1.default.existsSync(candidatePath)) {
                evidenceCandidates.add(path_1.default.resolve(candidatePath));
            }
        };
        const docDir = path_1.default.dirname(documentPath);
        addIfExists(documentPath);
        const namedEvidences = String(signoff.test_evidences || '')
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean);
        for (const filename of namedEvidences) {
            addIfExists(path_1.default.join(docDir, filename));
            addIfExists(path_1.default.resolve(process.cwd(), '..', 'uploads', 'evidence', filename));
            addIfExists(path_1.default.resolve(process.cwd(), '..', 'generated-signoffs', filename));
        }
        // Include sibling copied evidence files generated with naming convention: <docname>_Evidence.*
        const docBase = path_1.default.basename(documentPath, path_1.default.extname(documentPath));
        const siblingFiles = fs_1.default.readdirSync(docDir);
        for (const sibling of siblingFiles) {
            if (sibling.startsWith(`${docBase}_Evidence`)) {
                addIfExists(path_1.default.join(docDir, sibling));
            }
        }
        const approvalsResult = (0, db_1.query)(`SELECT id, approver_id, position, status, approved_at, comments,
              rejection_category, rejection_severity, rejection_tags, rejection_summary,
              rejection_checklist, reminder_count, last_reminder_at, created_at
       FROM approvals
       WHERE signoff_document_id = $1
       ORDER BY created_at ASC`, [signoffId]);
        const auditResult = (0, db_1.query)(`SELECT * FROM audit_events
       WHERE entity_type = 'signoff_document' AND entity_id = $1
       ORDER BY created_at ASC`, [signoffId]);
        const bundleName = `EvidenceBundle_${String(signoff.project_title || 'signoff').replace(/[^a-zA-Z0-9_-]/g, '_')}_${signoffId}.zip`;
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${bundleName}"`);
        const archive = archiver('zip', { zlib: { level: 9 } });
        archive.on('error', (error) => {
            console.error('Error creating evidence bundle:', error);
            if (!res.headersSent) {
                res.status(500).json({ error: 'Failed to create evidence bundle' });
            }
            else {
                res.end();
            }
        });
        archive.pipe(res);
        // Add files
        let docAdded = false;
        for (const absPath of evidenceCandidates) {
            const filename = path_1.default.basename(absPath);
            if (path_1.default.resolve(absPath) === path_1.default.resolve(documentPath)) {
                archive.file(absPath, { name: `document/${filename}` });
                docAdded = true;
            }
            else {
                archive.file(absPath, { name: `evidence/${filename}` });
            }
        }
        if (!docAdded) {
            archive.file(documentPath, { name: `document/${path_1.default.basename(documentPath)}` });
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
            includedFiles: Array.from(evidenceCandidates).map((p) => path_1.default.basename(p)),
            approvalsCount: approvalsResult.rows.length,
            auditEventCount: auditResult.rows.length,
        };
        archive.append(JSON.stringify(manifest, null, 2), { name: 'metadata/manifest.json' });
        archive.append(JSON.stringify(approvalsResult.rows, null, 2), { name: 'metadata/approvals.json' });
        archive.append(JSON.stringify(auditResult.rows, null, 2), { name: 'metadata/audit-history.json' });
        (0, auditService_1.logAuditEvent)({
            eventType: 'signoff.evidence-bundle-downloaded',
            entityType: 'signoff_document',
            entityId: signoffId,
            actorId: requester.id,
            metadata: {
                source: 'api.signoff.document.evidence-bundle',
            },
        });
        await archive.finalize();
    }
    catch (error) {
        console.error('Error exporting evidence bundle:', error);
        res.status(500).json({ error: 'Failed to export evidence bundle' });
    }
});
