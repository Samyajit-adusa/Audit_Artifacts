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
const db_mysql_1 = require("../db-mysql");
const jiraService_1 = require("../services/jiraService");
const aiService_1 = require("../services/aiService");
const documentService_1 = require("../services/documentService");
const emailService_1 = require("../services/emailService");
const projectJiraMapping_1 = require("../services/projectJiraMapping");
const riskService_1 = require("../services/riskService");
const auditService_1 = require("../services/auditService");
const logger_1 = require("../services/logger");
const sharepointService_1 = require("../services/sharepointService");
exports.signoffRouter = (0, express_1.Router)();
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;
function normalizeCcEmails(value) {
    let rawEntries = [];
    if (Array.isArray(value)) {
        rawEntries = value;
    }
    else {
        const text = String(value || '').trim();
        if (text.startsWith('[')) {
            try {
                const parsed = JSON.parse(text);
                if (Array.isArray(parsed)) {
                    rawEntries = parsed;
                }
            }
            catch {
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
    const seen = new Set();
    const emails = [];
    const invalid = [];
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
async function resolveRequester(req) {
    const requesterId = resolveRequesterId(req);
    if (!requesterId) {
        return null;
    }
    const requesterResult = await (0, db_mysql_1.query)('SELECT id, role FROM users WHERE id = ?', [requesterId]);
    if (requesterResult.rows.length === 0) {
        return null;
    }
    const requester = requesterResult.rows[0];
    return {
        id: String(requester.id || ''),
        role: String(requester.role || 'qa_engineer').toLowerCase(),
    };
}
async function canAccessSignoff(signoffId, requester) {
    if (!signoffId || !requester.id) {
        return false;
    }
    if (requester.role === 'admin') {
        return true;
    }
    const signoffOwnerResult = await (0, db_mysql_1.query)('SELECT created_by FROM signoff_documents WHERE id = ?', [signoffId]);
    const ownerId = String(signoffOwnerResult.rows[0]?.created_by || '');
    if (ownerId && ownerId === requester.id) {
        return true;
    }
    const approverResult = await (0, db_mysql_1.query)('SELECT 1 FROM approvals WHERE signoff_document_id = ? AND approver_id = ? LIMIT 1', [signoffId, requester.id]);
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
        const projectResult = await (0, db_mysql_1.query)('SELECT prj_id, jira_project_key FROM projects WHERE id = ?', [projectId]);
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
        logger_1.logger.error('Error fetching Jira data', {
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
        // S8: strip CR/LF and quotes to prevent header injection
        const safeFilename = decodedFilename.replace(/[\r\n"\x00-\x1f]/g, '_');
        const safeContentType = (contentType).replace(/[\r\n\x00-\x1f]/g, '');
        res.setHeader('Content-Type', safeContentType);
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
        const result = await (0, aiService_1.generateQuestions)(jiraData || {});
        res.json(result);
    }
    catch (error) {
        logger_1.logger.error('Error generating AI questions, using fallback', {
            route: '/api/signoff/generate-questions',
            message: error.message,
            error,
        });
        // Return fallback questions instead of failing
        const { generateFallbackQuestionsFromRoute } = await Promise.resolve().then(() => __importStar(require('../services/aiService')));
        const fallbackResult = generateFallbackQuestionsFromRoute(jiraData || {});
        res.json(fallbackResult);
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
        const existingProject = await (0, db_mysql_1.query)('SELECT id, prj_id, jira_project_key FROM projects WHERE id = ?', [projectId]);
        if (existingProject.rows.length === 0) {
            const prjId = formData.projectPrjId || `PRJ-${projectId.slice(0, 8)}`;
            console.log('[SignOff] Creating project:', projectId, 'prj_id:', prjId);
            await (0, db_mysql_1.query)(`INSERT IGNORE INTO projects (id, name, prj_id, description) VALUES (?, ?, ?, ?)`, [projectId, formData.projectTitle || 'Unknown Project', prjId, formData.projectDescription || '']);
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
        const existingUser = await (0, db_mysql_1.query)('SELECT id FROM users WHERE id = ?', [userId]);
        if (existingUser.rows.length === 0) {
            console.log('[SignOff] Creating user:', userId);
            await (0, db_mysql_1.query)(`INSERT IGNORE INTO users (id, name, email, role) VALUES (?, ?, ?, ?)`, [userId, 'Unknown User', `user-${userId.slice(0, 8)}@adusa.com`, 'qa_engineer']);
        }
        const creatorResult = await (0, db_mysql_1.query)('SELECT name, email, email_signature FROM users WHERE id = ?', [userId]);
        if (creatorResult.rows.length === 0) {
            return res.status(500).json({ error: 'Failed to retrieve creator email' });
        }
        const creator = creatorResult.rows[0];
        const creatorEmail = creator?.email;
        const creatorName = creator?.name || 'QA Team';
        const creatorSignature = creator?.email_signature || '';
        const projectDefaultsResult = await (0, db_mysql_1.query)('SELECT default_approvers FROM projects WHERE id = ?', [projectId]);
        const defaultApproversRaw = projectDefaultsResult.rows.length > 0 ? projectDefaultsResult.rows[0]?.default_approvers : undefined;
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
            const sourceResult = await (0, db_mysql_1.query)(`SELECT id, created_by, status, cc_emails
         FROM signoff_documents
         WHERE id = ?`, [resubmissionFromSignoffId]);
            const sourceRows = sourceResult.rows;
            if (sourceRows.length > 0) {
                const source = sourceRows[0];
                const isOwner = String(source.created_by || '') === String(userId || '');
                const isRejected = String(source.status || '') === 'rejected';
                if (isOwner && isRejected) {
                    if (resolvedCcEmails.length === 0) {
                        try {
                            const sourceCc = normalizeCcEmails(source.cc_emails).emails;
                            resolvedCcEmails = sourceCc;
                        }
                        catch {
                            resolvedCcEmails = [];
                        }
                    }
                    if (routedApprovers.length === 0) {
                        const sourceApproversResult = await (0, db_mysql_1.query)(`SELECT a.approver_id as id, u.name, u.email, a.position
               FROM approvals a
               JOIN users u ON u.id = a.approver_id
               WHERE a.signoff_document_id = ?
               ORDER BY a.created_at ASC`, [resubmissionFromSignoffId]);
                        const sourceApprovers = sourceApproversResult.rows;
                        for (const approver of sourceApprovers) {
                            routedApprovers.push({
                                id: String(approver.id || ''),
                                name: String(approver.name || ''),
                                email: String(approver.email || ''),
                                position: String(approver.position || 'approver'),
                            });
                        }
                    }
                    const sourceMessageResult = await (0, db_mysql_1.query)(`SELECT message_id
             FROM approvals
             WHERE signoff_document_id = ?
               AND message_id IS NOT NULL
               AND TRIM(message_id) <> ''
             ORDER BY created_at ASC`, [resubmissionFromSignoffId]);
                    const sourceMessageRows = sourceMessageResult.rows;
                    threadMessageId = String(sourceMessageRows[0]?.message_id || '');
                    if (!threadMessageId) {
                        const sourceSubmissionResult = await (0, db_mysql_1.query)(`SELECT message_id
               FROM submissions
               WHERE signoff_document_id = ?
                 AND message_id IS NOT NULL
                 AND TRIM(message_id) <> ''
               ORDER BY created_at ASC`, [resubmissionFromSignoffId]);
                        const sourceSubmissionRows = sourceSubmissionResult.rows;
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
        const signoffId = (0, db_mysql_1.generateId)();
        // Save to database
        // const signoffResult = await query(
        await (0, db_mysql_1.query)(`INSERT INTO signoff_documents (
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
        ]);
        const signoffResult = await (0, db_mysql_1.query)(`SELECT * FROM signoff_documents WHERE id = ?`, [signoffId]);
        const signoffDoc = signoffResult.rows[0];
        (0, auditService_1.logAuditEvent)({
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
            const approverEmails = [];
            const approverNames = [];
            const approverData = [];
            for (const approver of routedApprovers) {
                console.log('[SignOff] Processing approver:', JSON.stringify(approver));
                // Ensure approver exists in users table
                const approverId = approver.id || (0, db_mysql_1.generateId)();
                const approverEmail = approver.email || `${approver.name.replace(/\s/g, '.')}@adusa.com`;
                // Try to find by id first, then by email
                let existing = await (0, db_mysql_1.query)('SELECT id FROM users WHERE id = ?', [approverId]);
                if (existing.rows.length === 0) {
                    existing = await (0, db_mysql_1.query)('SELECT id FROM users WHERE email = ?', [approverEmail]);
                }
                if (existing.rows.length === 0) {
                    console.log('[SignOff] Inserting new user with id:', approverId, 'email:', approverEmail);
                    await (0, db_mysql_1.query)(`INSERT INTO users (id, name, email, role) VALUES (?, ?, ?, ?)`, [approverId, approver.name, approverEmail, 'approver']);
                    approver.id = approverId;
                }
                else {
                    approver.id = existing.rows[0].id;
                    // If the selected approver already exists but is not approver/admin,
                    // promote to approver so they can access approver/admin dashboards.
                    const roleResult = await (0, db_mysql_1.query)('SELECT role FROM users WHERE id = ?', [approver.id]);
                    const existingRole = String(roleResult.rows[0]?.role || '').toLowerCase();
                    if (existingRole !== 'approver' && existingRole !== 'admin') {
                        await (0, db_mysql_1.query)('UPDATE users SET role = ? WHERE id = ?', ['approver', approver.id]);
                    }
                }
                const approvalId = (0, db_mysql_1.generateId)();
                await (0, db_mysql_1.query)(`INSERT INTO approvals (id, signoff_document_id, approver_id, position) VALUES (?, ?, ?, ?)`, [approvalId, signoffDoc.id, approver.id, approver.position]);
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
            const submissionIds = [];
            for (const approver of approverData) {
                const submissionId = (0, db_mysql_1.generateId)();
                await (0, db_mysql_1.query)(`INSERT INTO submissions (
            id, signoff_document_id, user_id, sent_to_email, sent_to_name,
            document_path, sent_date, message_id, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
                    submissionId,
                    signoffDoc.id,
                    userId,
                    approver.email,
                    approver.name,
                    documentPath,
                    null,
                    '',
                    'pending'
                ]);
                submissionIds.push(submissionId);
            }
            // Fetch rejection details if this is a resubmission
            let rejectionDetails = null;
            if (resubmissionFromSignoffId) {
                try {
                    const rejectionResult = await (0, db_mysql_1.query)(`SELECT a.comments, a.rejection_summary, a.rejection_category, a.rejection_severity,
                    a.rejection_checklist, u.name as approver_name
             FROM approvals a
             JOIN users u ON a.approver_id = u.id
             WHERE a.signoff_document_id = ? AND a.status = 'rejected'
             ORDER BY a.approved_at DESC
             LIMIT 1`, [resubmissionFromSignoffId]);
                    if (rejectionResult.rows.length > 0) {
                        const row = rejectionResult.rows[0];
                        const checklist = row.rejection_checklist ? JSON.parse(row.rejection_checklist) : [];
                        const comments = String(row.comments || '').trim();
                        const summary = String(row.rejection_summary || '').trim();
                        rejectionDetails = {
                            comments,
                            summary,
                            category: String(row.rejection_category || ''),
                            severity: String(row.rejection_severity || ''),
                            checklist: checklist.map((item) => item.text),
                            approverName: String(row.approver_name || ''),
                        };
                    }
                }
                catch (error) {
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
                            const aiChecklistResult = await (0, aiService_1.generateResubmissionUpdateChecklist)({
                                creatorName,
                                projectTitle: String(formData.projectTitle || ''),
                                rejectionReason: rejectionReasonText,
                                resubmissionNotes: String(formData.resubmissionNotes || ''),
                                existingChecklist: effectiveRejectionDetails?.checklist || [],
                            });
                            emailResult = await (0, emailService_1.sendResubmissionEmail)(toApproverEmails, toApproverNames, creatorName, formData.projectTitle, signoffDoc.id, rejectionReasonText, formData.resubmissionNotes || 'Updates have been made to address the rejection feedback.', aiChecklistResult.items, documentPath, threadMessageId || undefined, creatorSignature, chainCcEmails);
                            (0, auditService_1.logAuditEvent)({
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
                        }
                        else {
                            emailResult = await (0, emailService_1.sendApprovalRequest)(toApproverEmails, toApproverNames, formData.projectTitle, documentPath, signoffDoc.id, creatorEmail, risk.level, threadMessageId || undefined, creatorSignature, chainCcEmails);
                        }
                        console.log('[SignOff] Approval chain email sent. toApprovers:', toApproverEmails.join(', '), 'ccChain:', chainCcEmails.join(', '), 'messageId:', emailResult.messageId);
                        (0, auditService_1.logAuditEvent)({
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
                            await (0, db_mysql_1.query)(`UPDATE submissions SET message_id = ?, sent_date = CURRENT_TIMESTAMP WHERE id = ?`, [emailResult.messageId, submissionId]);
                        }
                        await (0, db_mysql_1.query)(`UPDATE signoff_documents
               SET thread_message_id = ?
               WHERE id = ?`, [emailResult.messageId, signoffDoc.id]);
                        await (0, db_mysql_1.query)(`UPDATE approvals
               SET message_id = ?, in_reply_to_message_id = ?
               WHERE signoff_document_id = ?`, [emailResult.messageId, threadMessageId || null, signoffDoc.id]);
                    }
                    catch (emailErr) {
                        console.warn('[SignOff] Approval chain email send failed (non-fatal):', emailErr.message);
                        (0, auditService_1.logAuditEvent)({
                            eventType: 'signoff.approval-request-email-failed',
                            entityType: 'signoff_document',
                            entityId: String(signoffDoc.id),
                            actorId: userId,
                            metadata: {
                                toApproverEmails,
                                ccEmails: chainCcEmails,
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
            message: routedApprovers.length > 0
                ? 'Sign-off document generated. Sending to approvers...'
                : 'Sign-off document generated successfully.',
        });
    }
    catch (error) {
        const errorMsg = error instanceof Error ? error.message : 'Unknown error';
        logger_1.logger.error('[SignOff] Error generating sign-off', {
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
exports.signoffRouter.get('/history/:signoffId', async (req, res) => {
    try {
        const { signoffId } = req.params;
        const result = await (0, db_mysql_1.query)(`SELECT ae.*, u.name as actor_name, u.email as actor_email
       FROM audit_events ae
       LEFT JOIN users u ON ae.actor_id = u.id
       WHERE ae.entity_type = 'signoff_document' AND ae.entity_id = ?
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
        const signoffResult = await (0, db_mysql_1.query)(`SELECT sd.*, u.name as creator_name
       FROM signoff_documents sd
       JOIN users u ON sd.created_by = u.id
       WHERE sd.id = ?`, [signoffId]);
        if (signoffResult.rows.length === 0) {
            return res.status(404).json({ error: 'Sign-off document not found' });
        }
        const signoff = signoffResult.rows[0];
        const approvalsResult = await (0, db_mysql_1.query)(`SELECT id, approver_id, position, status, comments,
              rejection_category, rejection_severity, rejection_checklist
       FROM approvals
       WHERE signoff_document_id = ?`, [signoffId]);
        const approvals = approvalsResult.rows;
        const submissionsResult = await (0, db_mysql_1.query)(`SELECT id, status, sent_date, approval_date FROM submissions WHERE signoff_document_id = ?`, [signoffId]);
        const submissions = submissionsResult.rows;
        const auditEventsResult = await (0, db_mysql_1.query)(`SELECT event_type, created_at FROM audit_events
       WHERE entity_type = 'signoff_document' AND entity_id = ?
       ORDER BY created_at ASC`, [signoffId]);
        const auditEvents = auditEventsResult.rows;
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
            // If no approverId specified, admins see all documents
        }
        else {
            // Non-admin approvers only see documents assigned to themselves
            conditions.push(`sd.id IN (SELECT signoff_document_id FROM approvals WHERE approver_id = $${params.length + 1})`);
            params.push(requester.id);
        }
        sql += ' WHERE ' + conditions.join(' AND ');
        sql += ' ORDER BY sd.created_at DESC';
        const result = await (0, db_mysql_1.query)(sql, params);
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
        const sourceResult = await (0, db_mysql_1.query)(`SELECT id, created_by, status, cc_emails
       FROM signoff_documents
       WHERE id = ?`, [signoffId]);
        if (sourceResult.rows.length === 0) {
            return res.status(404).json({ error: 'Source sign-off not found' });
        }
        const source = sourceResult.rows[0];
        if (userId && source.created_by && String(source.created_by) !== userId) {
            return res.status(403).json({ error: 'Not allowed to access this resubmission context' });
        }
        const approversResult = await (0, db_mysql_1.query)(`SELECT a.approver_id as id, u.name, u.email, a.position
       FROM approvals a
       JOIN users u ON u.id = a.approver_id
       WHERE a.signoff_document_id = ?
       ORDER BY a.created_at ASC`, [signoffId]);
        const approvers = approversResult.rows;
        const messageResult = await (0, db_mysql_1.query)(`SELECT message_id
       FROM approvals
       WHERE signoff_document_id = ?
         AND message_id IS NOT NULL
         AND TRIM(message_id) <> ''
       ORDER BY created_at ASC`, [signoffId]);
        const messageRows = messageResult.rows;
        let threadMessageId = String(messageRows[0]?.message_id || '');
        if (!threadMessageId) {
            const submissionResult = await (0, db_mysql_1.query)(`SELECT message_id
         FROM submissions
         WHERE signoff_document_id = ?
           AND message_id IS NOT NULL
           AND TRIM(message_id) <> ''
         ORDER BY created_at ASC`, [signoffId]);
            const submissionRows = submissionResult.rows;
            threadMessageId = String(submissionRows[0]?.message_id || '');
        }
        let ccEmailsList = [];
        try {
            const rawCcEmails = String(source.cc_emails || '[]');
            const parsed = JSON.parse(rawCcEmails);
            ccEmailsList = Array.isArray(parsed) ? parsed : [];
        }
        catch {
            ccEmailsList = [];
        }
        res.json({
            sourceStatus: String(source.status || ''),
            approvers,
            ccEmails: ccEmailsList,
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
        const signoffResult = await (0, db_mysql_1.query)(`SELECT sd.*, p.name as project_name FROM signoff_documents sd 
       JOIN projects p ON sd.project_id = p.id WHERE sd.id = ?`, [req.params.id]);
        if (signoffResult.rows.length === 0) {
            return res.status(404).json({ error: 'Sign-off document not found' });
        }
        const approvalsResult = await (0, db_mysql_1.query)(`SELECT a.*, u.name as approver_name, u.email as approver_email 
       FROM approvals a JOIN users u ON a.approver_id = u.id 
       WHERE a.signoff_document_id = ? ORDER BY a.created_at`, [req.params.id]);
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
        const existing = await (0, db_mysql_1.query)('SELECT id, created_by FROM signoff_documents WHERE id = ?', [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Sign-off document not found' });
        }
        // Soft-delete behavior for tracker only: keep approvals/submissions/dashboard visibility intact.
        await (0, db_mysql_1.query)(`UPDATE signoff_documents
       SET hidden_in_tracker = 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`, [id]);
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
        const params = [resolvedUserId];
        sql += ' ORDER BY s.sent_date DESC';
        const result = await (0, db_mysql_1.query)(sql, params);
        const rows = result.rows;
        // If a submission was later approved for the same story/project, suppress only older rejected rows
        // so the user does not keep seeing stale rejection entries after successful resubmission.
        const latestApprovedByKey = new Map();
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
        const uniqueBySignoff = new Set();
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
        const requester = await resolveRequester(req);
        if (!requester) {
            return res.status(401).json({ error: 'userId is required' });
        }
        if (!(await canAccessSignoff(signoffId, requester))) {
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
        const result = await (0, db_mysql_1.query)(`SELECT document_path, project_title FROM signoff_documents WHERE id = ?`, [signoffId]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Sign-off document not found' });
        }
        const doc = result.rows[0];
        const filePath = doc.document_path;
        // SAST-06: path traversal guard — ensure file is inside the generated-signoffs directory
        const SAFE_DIR = path_1.default.resolve(process.cwd(), '..', 'generated-signoffs');
        const resolvedPath = path_1.default.resolve(filePath);
        if (!resolvedPath.startsWith(SAFE_DIR + path_1.default.sep) && resolvedPath !== SAFE_DIR) {
            return res.status(403).json({ error: 'Access denied' });
        }
        if (!fs_1.default.existsSync(resolvedPath)) {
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
        res.download(resolvedPath, `SignOff_${doc.project_title}.docx`, (err) => {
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
// POST - Upload sign-off document to SharePoint
exports.signoffRouter.post('/document/:signoffId/upload-sharepoint', async (req, res) => {
    try {
        const { signoffId } = req.params;
        const requester = await resolveRequester(req);
        if (!requester) {
            return res.status(401).json({ error: 'userId is required' });
        }
        if (!(await canAccessSignoff(signoffId, requester))) {
            (0, auditService_1.logAuditEvent)({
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
        const sharepointService = (0, sharepointService_1.initializeSharePointService)();
        if (!sharepointService) {
            return res.status(503).json({ error: 'SharePoint service not configured' });
        }
        // Get document info
        const result = await (0, db_mysql_1.query)(`SELECT document_path, project_title, sharepoint_url, sharepoint_uploaded_at FROM signoff_documents WHERE id = ?`, [signoffId]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Sign-off document not found' });
        }
        const doc = result.rows[0];
        const filePath = doc.document_path;
        if (!fs_1.default.existsSync(filePath)) {
            return res.status(404).json({ error: 'Document file not found on disk' });
        }
        // If already uploaded within the last hour, return cached URL
        if (doc.sharepoint_url && doc.sharepoint_uploaded_at) {
            const hourAgo = new Date(Date.now() - 3600000);
            if (new Date(doc.sharepoint_uploaded_at) > hourAgo) {
                (0, auditService_1.logAuditEvent)({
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
            (0, auditService_1.logAuditEvent)({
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
        const pdfBaseName = path_1.default.parse(fileName).name;
        let pdfUploadResult = {
            success: false,
            error: 'Unable to create PDF copy',
        };
        if (uploadResult.driveId && uploadResult.itemId) {
            const graphPdfResult = await sharepointService.uploadPdfCopyFromUploadedDocx(uploadResult.driveId, uploadResult.itemId, `${pdfBaseName}.pdf`);
            if (graphPdfResult.success) {
                pdfUploadResult = graphPdfResult;
            }
            else {
                console.warn('[SharePoint Upload] Graph-based PDF conversion failed; falling back to local conversion:', graphPdfResult.error);
                pdfUploadResult = await sharepointService.uploadPdfCopyFromDocx(filePath, undefined, pdfBaseName);
            }
        }
        else {
            pdfUploadResult = await sharepointService.uploadPdfCopyFromDocx(filePath, undefined, pdfBaseName);
        }
        const pdfSucceeded = Boolean(pdfUploadResult.success);
        const sharepointUploadStatus = pdfSucceeded ? 'success' : 'docx_only';
        if (!pdfSucceeded) {
            console.error('[SharePoint Upload] PDF copy upload failed:', pdfUploadResult.error);
            (0, auditService_1.logAuditEvent)({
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
        await (0, db_mysql_1.query)(`UPDATE signoff_documents SET sharepoint_url = ?, sharepoint_uploaded_at = NOW(), sharepoint_upload_status = ? WHERE id = ?`, [uploadResult.webUrl, sharepointUploadStatus, signoffId]);
        (0, auditService_1.logAuditEvent)({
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
    }
    catch (error) {
        console.error('Error uploading to SharePoint:', error);
        res.status(500).json({ error: 'Failed to upload document to SharePoint' });
    }
});
// GET - SharePoint folder URLs (derived from current backend env/config)
exports.signoffRouter.get('/sharepoint/folders', async (req, res) => {
    try {
        const requester = await resolveRequester(req);
        if (!requester) {
            return res.status(401).json({ error: 'userId is required' });
        }
        const sharepointService = (0, sharepointService_1.initializeSharePointService)();
        if (!sharepointService) {
            return res.status(503).json({ error: 'SharePoint service not configured' });
        }
        const urls = await sharepointService.getConfiguredFolderUrls();
        return res.json(urls);
    }
    catch (error) {
        console.error('Error getting SharePoint folder URLs:', error);
        return res.status(500).json({ error: 'Failed to resolve SharePoint folder URLs' });
    }
});
// GET - Get SharePoint URL for a document
exports.signoffRouter.get('/document/:signoffId/sharepoint-url', async (req, res) => {
    try {
        const { signoffId } = req.params;
        const requester = await resolveRequester(req);
        if (!requester) {
            return res.status(401).json({ error: 'userId is required' });
        }
        if (!(await canAccessSignoff(signoffId, requester))) {
            return res.status(403).json({ error: 'Not authorized to access this document' });
        }
        const result = await (0, db_mysql_1.query)(`SELECT sharepoint_url, sharepoint_uploaded_at FROM signoff_documents WHERE id = ?`, [signoffId]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Sign-off document not found' });
        }
        const doc = result.rows[0];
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
    }
    catch (error) {
        console.error('Error getting SharePoint URL:', error);
        res.status(500).json({ error: 'Failed to get SharePoint URL' });
    }
});
// GET - Download sign-off evidence bundle (zip)
exports.signoffRouter.get('/document/:signoffId/evidence-bundle', async (req, res) => {
    try {
        const { signoffId } = req.params;
        const requester = await resolveRequester(req);
        if (!requester) {
            return res.status(401).json({ error: 'userId is required' });
        }
        if (!(await canAccessSignoff(signoffId, requester))) {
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
        const signoffResult = await (0, db_mysql_1.query)(`SELECT sd.*, p.name as project_name, u.name as creator_name, u.email as creator_email
       FROM signoff_documents sd
       JOIN projects p ON sd.project_id = p.id
       JOIN users u ON sd.created_by = u.id
       WHERE sd.id = ?`, [signoffId]);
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
        const approvalsResult = await (0, db_mysql_1.query)(`SELECT id, approver_id, position, status, approved_at, comments,
              rejection_category, rejection_severity, rejection_tags, rejection_summary,
              rejection_checklist, reminder_count, last_reminder_at, created_at
       FROM approvals
       WHERE signoff_document_id = ?
       ORDER BY created_at ASC`, [signoffId]);
        const auditResult = await (0, db_mysql_1.query)(`SELECT * FROM audit_events
       WHERE entity_type = 'signoff_document' AND entity_id = ?
       ORDER BY created_at ASC`, [signoffId]);
        const bundleName = `EvidenceBundle_${String(signoff.project_title || 'signoff').replace(/[^a-zA-Z0-9_-]/g, '_')}_${signoffId}.zip`;
        // S8: strip control chars from dynamic filename before setting header
        const safeBundleName = bundleName.replace(/[\r\n"\x00-\x1f]/g, '_');
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${safeBundleName}"`);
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
