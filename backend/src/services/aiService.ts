import OpenAI, { AzureOpenAI } from 'openai';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import PizZip from 'pizzip';
import https from 'https';
import dns from 'dns';
import { logger } from './logger';
dotenv.config({ path: path.resolve(__dirname, '..', '..', '..', '.env') });

// Uses Azure OpenAI via APIM gateway
// Deployment name configured via AZURE_DEPLOYMENT_NAME env var
let _openai: AzureOpenAI | null = null;

function asBool(value: string | undefined, defaultValue: boolean): boolean {
  if (value == null) {
    return defaultValue;
  }
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function normalizeProxyUrl(value: string): string {
  const raw = String(value || '').trim();
  if (!raw) {
    return '';
  }

  // Support host:port values such as "zproxy-sal.delhaize.com:443".
  if (!/^https?:\/\//i.test(raw)) {
    return `http://${raw}`;
  }

  return raw;
}

function resolveAiProxyUrl(): string {
  return normalizeProxyUrl(
    process.env.AI_HTTPS_PROXY ||
    process.env.HTTPS_PROXY ||
    process.env.HTTP_PROXY ||
    process.env.https_proxy ||
    process.env.http_proxy ||
    ''
  );
}

function getAiHttpAgent(): https.Agent {
  const proxyUrl = resolveAiProxyUrl();
  if (proxyUrl) {
    try {
      // Loaded lazily so runtime works even when proxy agent package is not installed.
      const { HttpsProxyAgent } = require('https-proxy-agent') as {
        HttpsProxyAgent: new (url: string) => https.Agent;
      };
      logger.info('[AI] Using HTTPS proxy for Azure OpenAI API', {
        proxyConfigured: true,
        proxyUrl,
      });
      return new HttpsProxyAgent(proxyUrl);
    } catch (error) {
      logger.warn('[AI] HTTPS proxy is configured but https-proxy-agent is unavailable. Falling back to direct transport.', {
        message: (error as Error).message,
      });
    }
  }

  const forceIpv4 = asBool(process.env.AI_FORCE_IPV4, true);
  const keepAlive = asBool(process.env.AI_HTTP_KEEP_ALIVE, true);
  const socketTimeoutMs = Math.max(5000, Number(process.env.AI_HTTP_SOCKET_TIMEOUT_MS || 45000));

  const options: https.AgentOptions = {
    keepAlive,
    timeout: socketTimeoutMs,
  };

  if (forceIpv4) {
    options.lookup = (hostname, lookupOptions, callback) => {
      dns.lookup(hostname, { ...lookupOptions, family: 4 }, callback);
    };
  }

  return new https.Agent(options);
}

function getOpenAI(): AzureOpenAI {
  if (!_openai) {
    const apiKey = process.env.AZURE_OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error('AZURE_OPENAI_API_KEY environment variable is not set');
    }
    const endpoint = process.env.AZURE_OPENAI_ENDPOINT;
    if (!endpoint) {
      throw new Error('AZURE_OPENAI_ENDPOINT environment variable is not set');
    }
    const apiVersion = process.env.OPENAI_API_VERSION || '2024-06-01';
    const deployment = process.env.AZURE_DEPLOYMENT_NAME || 'gpt-4o';

    const timeoutMs = Math.max(5000, Number(process.env.AI_HTTP_TIMEOUT_MS || 45000));
    const maxRetries = Math.max(0, Number(process.env.AI_HTTP_MAX_RETRIES || 5));

    logger.info('[AI] Initializing Azure OpenAI client (APIM gateway)', {
      endpoint,
      deployment,
      apiVersion,
      timeoutMs,
      maxRetries,
      forceIpv4: asBool(process.env.AI_FORCE_IPV4, true),
      keepAlive: asBool(process.env.AI_HTTP_KEEP_ALIVE, true),
    });

    _openai = new AzureOpenAI({
      apiKey,
      endpoint,
      apiVersion,
      deployment,
      timeout: timeoutMs,
      maxRetries,
      httpAgent: getAiHttpAgent(),
    });
  }
  return _openai;
}

interface TemplateField {
  templateKeys?: string[];
  name: string;
  description: string;
  required: boolean;
  category: string;
}

interface JiraFetchedData {
  projectName?: string;
  projectKey?: string;
  sprintName?: string;
  summary?: string;
  defectMatrix?: Record<string, unknown>;
  attachments?: { filename: string; url: string }[];
  [key: string]: unknown;
}

interface GeneratedQuestion {
  id: string;
  category: string;
  question: string;
  type: 'text' | 'multiselect' | 'select' | 'textarea';
  options?: string[];
  fieldMapping: string;
  required: boolean;
  meta?: QuestionMeta;
}

type QuestionSource = 'ai' | 'fallback' | 'deterministic';

interface QuestionMeta {
  source: QuestionSource;
  generatedBy: string;
  reason: string;
  autoFilledFrom: 'none' | 'jira';
}

export interface QuestionGenerationSummary {
  totalExpectedFields: number;
  autoFilledFromJira: number;
  aiGeneratedQuestions: number;
  fallbackQuestions: number;
  deterministicQuestions: number;
  aiCoveragePercent: number;
}

export interface QuestionGenerationResult {
  questions: GeneratedQuestion[];
  aiSummary: QuestionGenerationSummary;
}

export interface ResubmissionChecklistInput {
  creatorName: string;
  projectTitle: string;
  rejectionReason: string;
  resubmissionNotes?: string;
  existingChecklist?: string[];
}

export interface ResubmissionChecklistResult {
  items: string[];
  usedAI: boolean;
  modelUsed?: string;
}

const QUESTION_TYPES: Array<GeneratedQuestion['type']> = ['text', 'multiselect', 'select', 'textarea'];
const AI_MAX_RETRIES = Math.max(1, Number(process.env.AI_QUESTION_RETRIES || 3));
const AI_RETRY_BASE_DELAY_MS = Math.max(100, Number(process.env.AI_RETRY_BASE_DELAY_MS || 600));

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function getAiErrorMessage(error: unknown): string {
  const message = String((error as { message?: string } | undefined)?.message || 'Unknown AI error');
  return message.length > 220 ? `${message.slice(0, 220)}...` : message;
}

function getAiErrorStatus(error: unknown): number | undefined {
  const candidate = error as { status?: number; response?: { status?: number } } | undefined;
  const status = Number(candidate?.status || candidate?.response?.status || 0);
  return Number.isFinite(status) && status > 0 ? status : undefined;
}

function isTransientAiError(error: unknown): boolean {
  const status = getAiErrorStatus(error);
  if (status && [408, 409, 425, 429, 500, 502, 503, 504].includes(status)) {
    return true;
  }

  const message = getAiErrorMessage(error).toLowerCase();
  const transientMarkers = [
    'premature close',
    'fetch failed',
    'socket hang up',
    'econnreset',
    'etimedout',
    'enotfound',
    'eai_again',
    'network',
    'temporarily unavailable',
  ];

  return transientMarkers.some((marker) => message.includes(marker));
}

/**
 * Normalize signoff_response to short database-safe value
 * Maps long option text to short canonical form for VARCHAR(50) column
 */
export function normalizeSignoffResponse(value: string | unknown): string {
  const text = String(value || '').trim().toLowerCase();
  
  // Map long option text to short canonical values
  if (text.includes('accepted') && !text.includes('not')) {
    return 'Accepted';
  }
  if (text.includes('not accepted') || text.includes('not accepted')) {
    return 'Not Accepted';
  }
  if (text.includes('provisional')) {
    return 'Provisional';
  }
  
  // Fallback to first word or default
  const words = text.split(/\s+/);
  const first = words[0] || 'Accepted';
  return first.charAt(0).toUpperCase() + first.slice(1);
}

const QUESTION_GENERATION_SYSTEM_PROMPT =
  'You are a QA process assistant helping generate a sign-off document. Generate targeted questions to gather the required information. Be concise and professional. Return a JSON object with a "questions" array.';

async function requestQuestionGenerationFromAi(
  modelName: string,
  prompt: string,
  systemPrompt: string = QUESTION_GENERATION_SYSTEM_PROMPT
): Promise<{ content: string | null; modelUsed: string }> {
  const rawFallbackModels = String(process.env.AI_FALLBACK_MODELS || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .filter((entry) => entry !== modelName);
  const modelCandidates = [modelName, ...rawFallbackModels];
  let lastError: unknown;

  for (let modelIndex = 0; modelIndex < modelCandidates.length; modelIndex += 1) {
    const activeModel = modelCandidates[modelIndex];
    const isFinalModel = modelIndex === modelCandidates.length - 1;

    for (let attempt = 1; attempt <= AI_MAX_RETRIES; attempt += 1) {
      try {
        if (attempt > 1) {
          console.warn(`[AI] Retrying question generation (${attempt}/${AI_MAX_RETRIES}) using ${activeModel}`);
        }

        const response = await getOpenAI().chat.completions.create({
          model: activeModel,
          messages: [
            {
              role: 'system',
              content: systemPrompt,
            },
            { role: 'user', content: prompt }
          ],
          temperature: 0.3,
        });

        const content = response.choices[0]?.message?.content || null;
        return { content, modelUsed: activeModel };
      } catch (error) {
        lastError = error;
        const transient = isTransientAiError(error);
        const canRetryAttempt = transient && attempt < AI_MAX_RETRIES;

        if (!canRetryAttempt) {
          if (!isFinalModel && transient) {
            console.warn(
              `[AI] Switching question-generation model from ${activeModel} to ${modelCandidates[modelIndex + 1]} after transient failures.`
            );
            break;
          }
          throw error;
        }

        const waitMs = Math.min(5000, AI_RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1));
        console.warn(
          `[AI] Transient question-generation error (${attempt}/${AI_MAX_RETRIES}) with ${activeModel}: ${getAiErrorMessage(error)}. Waiting ${waitMs}ms before retry.`
        );
        await sleep(waitMs);
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Question generation failed after retries');
}

function sanitizeChecklistItems(values: unknown, maxItems = 8): string[] {
  if (!Array.isArray(values)) {
    return [];
  }

  const normalized = values
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .map((text) => text.length > 180 ? `${text.slice(0, 177).trim()}...` : text);

  return Array.from(new Set(normalized)).slice(0, maxItems);
}

function extractChecklistFromText(content: string, maxItems = 8): string[] {
  const lines = String(content || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^[-*•]\s+/, '').replace(/^\d+[.)]\s+/, '').trim())
    .filter(Boolean)
    .filter((line) => !/^\{.*\}$/.test(line) && !/^\[.*\]$/.test(line));

  return Array.from(new Set(lines)).slice(0, maxItems);
}

function parseChecklistFromAiResponse(content: string): string[] {
  const raw = String(content || '').trim();
  if (!raw) {
    return [];
  }

  const candidates: string[] = [raw];
  const objectMatch = raw.match(/\{[\s\S]*\}/);
  if (objectMatch) {
    candidates.push(objectMatch[0]);
  }
  const arrayMatch = raw.match(/\[[\s\S]*\]/);
  if (arrayMatch) {
    candidates.push(arrayMatch[0]);
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;

      if (Array.isArray(parsed)) {
        const direct = sanitizeChecklistItems(parsed, 8);
        if (direct.length > 0) {
          return direct;
        }

        const objectTextList = sanitizeChecklistItems(
          parsed.map((item) => {
            if (item && typeof item === 'object') {
              const row = item as Record<string, unknown>;
              return row.text || row.item || row.update || '';
            }
            return item;
          }),
          8
        );
        if (objectTextList.length > 0) {
          return objectTextList;
        }
      }

      if (parsed && typeof parsed === 'object') {
        const row = parsed as Record<string, unknown>;
        const fromKnownKeys = sanitizeChecklistItems(
          row.checklist ?? row.updates ?? row.items ?? row.actions,
          8
        );
        if (fromKnownKeys.length > 0) {
          return fromKnownKeys;
        }
      }
    } catch {
      // Continue trying alternate candidates and text extraction.
    }
  }

  return extractChecklistFromText(raw, 8);
}

function buildFallbackResubmissionUpdates(input: ResubmissionChecklistInput): string[] {
  const existing = sanitizeChecklistItems(input.existingChecklist || [], 8);
  if (existing.length > 0) {
    return existing;
  }

  const reason = String(input.rejectionReason || '').trim();
  const notes = String(input.resubmissionNotes || '').trim();
  const fallback: string[] = [
    'Addressed all rejection comments and validated the updated sign-off sections.',
    'Refreshed supporting evidence and linked it to the updated scope.',
    'Updated summary comments to explain what changed and why.',
    'Verified Product Owner and Scrum Master alignment before resubmission.',
  ];

  if (reason.toLowerCase().includes('security')) {
    fallback.push('Included security validation results for the applied fixes.');
  }
  if (reason.toLowerCase().includes('defect') || reason.toLowerCase().includes('test')) {
    fallback.push('Re-ran impacted test scenarios and confirmed defect closure evidence.');
  }
  if (notes) {
    fallback.push(`Captured creator notes for reviewers: ${notes.length > 120 ? `${notes.slice(0, 117)}...` : notes}`);
  }

  return Array.from(new Set(fallback)).slice(0, 8);
}

export async function generateResubmissionUpdateChecklist(
  input: ResubmissionChecklistInput
): Promise<ResubmissionChecklistResult> {
  const modelName = process.env.AZURE_DEPLOYMENT_NAME || 'gpt-4o';
  const rejectionReason = String(input.rejectionReason || '').trim();
  const resubmissionNotes = String(input.resubmissionNotes || '').trim();

  if (!rejectionReason) {
    return {
      items: buildFallbackResubmissionUpdates(input),
      usedAI: false,
    };
  }

  const systemPrompt = `You generate concise QA resubmission checklists for approver emails.
Return strict JSON only: {"checklist": ["item1", "item2", ...]}.
Rules:
- 4 to 6 checklist items.
- Each item must be action-oriented and specific.
- Focus on updates completed by the creator to address rejection feedback.
- Do not include placeholders, apologies, or markdown bullets.
- Keep each item under 150 characters.`;

  const userPrompt = `Creator: ${input.creatorName || 'Creator'}
Project: ${input.projectTitle || 'Project'}
Original rejection reason:
${rejectionReason}

Creator resubmission notes:
${resubmissionNotes || 'No additional notes provided.'}

Existing static checklist context (optional):
${(input.existingChecklist || []).join('\n') || 'None'}

Return only JSON with key "checklist".`;

  try {
    const { content, modelUsed } = await requestQuestionGenerationFromAi(modelName, userPrompt, systemPrompt);
    const aiItems = parseChecklistFromAiResponse(String(content || ''));
    if (aiItems.length === 0) {
      return {
        items: buildFallbackResubmissionUpdates(input),
        usedAI: false,
      };
    }

    return {
      items: aiItems,
      usedAI: true,
      modelUsed,
    };
  } catch (error) {
    logger.warn('[AI] Failed to generate resubmission checklist with AI', {
      message: getAiErrorMessage(error),
      modelName,
      creatorName: input.creatorName,
      projectTitle: input.projectTitle,
      error,
    });
    return {
      items: buildFallbackResubmissionUpdates(input),
      usedAI: false,
    };
  }
}

export interface SignoffDraftPayload {
  projectTitle: string;
  projectPrjId: string;
  projectReleaseName: string;
  sprintName: string;
  projectDescription: string;
  applicationsUnderTest: string[];
  testingPhases: Record<string, boolean>;
  deliverablesCompleted: string[];
  inScopeItems: string;
  outOfScopeItems: string;
  signoffResponse: string;
  outstandingIssues: string;
  additionalComments: string;
  exitCriteria: { component: string; status: string; remarks: string }[];
  defectMatrix: {
    critical: { blocked: number; closed: number };
    major: { blocked: number; closed: number };
    medium: { blocked: number; closed: number };
    minor: { blocked: number; closed: number };
    trivial: { blocked: number; closed: number };
  };
  testEvidences: string;
  testEvidenceLinks?: { label: string; url: string }[];
  testEvidenceFile?: string;
  defectSummary: string;
  executionReportLink: string;
  preparedBy: string;
  preparedDate: string;
  storyName: string;
  storyOwner: string;
  documentOwner?: string;
  productOwner?: string;
  scrumMaster?: string;
  version: string;
  author: string;
  date: string;
}

export interface SignoffValidationResult {
  valid: boolean;
  errors: string[];
  normalizedPayload: SignoffDraftPayload;
}

export interface TemplateNarrativeInput {
  projectDescription: string;
  inScopeItems: string;
  outOfScopeItems: string;
  outstandingIssues: string;
  additionalComments: string;
  defectSummary: string;
  deliverablesCompleted: string[];
}

export interface TemplateNarrativeOutput extends TemplateNarrativeInput {
  usedAI: boolean;
}

interface TemplateNarrativeRefinementOptions {
  preserveJiraTestCaseContent?: boolean;
}

// Known project PRJ IDs for reference
const KNOWN_PROJECTS = [
  'PRJ01954 - FL Reporting Platform Industrialization',
  'PRJ01856 - Commercial Reporting & Analytics',
  'PRJ01855 - ESG Reporting Performance Management',
  'PRJ01248(PRJ00963) - 2024 - Canonical Model Enablement',
  'PRJ01854 - Finance Data Analytics',
  'PRJ02013 - DAF - Finance Data Analytics',
  'PRJ01846 - 2024 - SCA COE Data Analytics Enablement',
  'PRJ01953 - SC WMS MOD D&A',
  'PRJ01974 - Working Capital',
  'PRJ01861 - Fiona Engineering',
  'PRJ01939(PRJ01486) - Digital - Data Foundation (2026)',
  'PRJ01847 - Data Analytics Human Resource',
  'PRJ01848 - Digital Data and Analytics Run',
  'PRJ01853 - 2024 Integration Platform Tooling Sustainment',
  'PRJ00291 - CPP Emerald POS',
  'PRJ00968 - Kronos Dimensions - TGC, GF, S&S',
];

// Template fields that define the sign-off document structure
const TEMPLATE_FIELDS: TemplateField[] = [
  { templateKeys: ['project_prj_id'], name: 'project_prj_id', description: 'Project PRJ ID (e.g. PRJ01974)', required: true, category: 'project_info' },
  { templateKeys: ['story_name'], name: 'reference_document_title', description: 'Reference document title or hyperlink text for the Reference Documents table', required: false, category: 'project_info' },
  { templateKeys: ['story_owner', 'document_owner'], name: 'document_owner', description: 'Document Owner name (owner of the reference document listed in Reference Documents table)', required: true, category: 'project_info' },
  { templateKeys: ['prepared_by'], name: 'prepared_by', description: 'Prepared By (person who prepared this document)', required: true, category: 'project_info' },
  { templateKeys: ['product_owner'], name: 'product_owner', description: 'Product Owner name', required: true, category: 'project_info' },
  { templateKeys: ['scrum_master'], name: 'scrum_master', description: 'Scrum Master name', required: true, category: 'project_info' },
  { templateKeys: ['applications'], name: 'applications_under_test', description: 'Applications/Devices Under Test', required: true, category: 'project_info' },
  { templateKeys: ['testing_phases_system', 'testing_phases_integration', 'testing_phases_security', 'testing_phases_functionality', 'testing_phases_regression', 'testing_phases_ada', 'testing_phases_interface', 'testing_phases_uat', 'testing_phases_performance', 'testing_phases_production'], name: 'testing_phases', description: 'Testing phases performed (System, Integration, Security, Functionality, Regression, ADA Compliance, Interface, UAT, Performance, Production Validation)', required: true, category: 'testing_phases' },
  { templateKeys: ['deliverables'], name: 'deliverables_completed', description: 'List of deliverables completed to test this project', required: true, category: 'deliverables' },
  { templateKeys: ['in_scope'], name: 'in_scope_items', description: 'In scope items that were tested', required: true, category: 'scope' },
  { templateKeys: ['out_of_scope'], name: 'out_of_scope_items', description: 'Out of scope items NOT tested', required: false, category: 'scope' },
  { templateKeys: ['signoff_response'], name: 'signoff_response', description: 'Sign-off/Acceptance Response (Signed off and Accepted, Not Accepted, Provisional)', required: true, category: 'sign_off_decision' },
  { templateKeys: ['outstanding_issues'], name: 'outstanding_issues', description: 'Outstanding issues at time of sign-off', required: false, category: 'issues' },
  { templateKeys: ['additional_comments'], name: 'additional_comments', description: 'Any additional comments', required: false, category: 'comments' },
  { templateKeys: ['exit_criteria'], name: 'exit_criteria_status', description: 'Status and remarks for each exit criteria component', required: true, category: 'exit_criteria' },
];

const TEMPLATE_PATH = path.resolve(process.cwd(), '..', 'Sign-off.docx');

// Fields that MUST ALWAYS have questions - user input is required
const MANDATORY_QUESTION_FIELDS = new Set([
  'applications_under_test',
  'testing_phases',
  'signoff_response',
]);

function extractTemplatePlaceholders(): Set<string> {
  try {
    const templateContent = fs.readFileSync(TEMPLATE_PATH);
    const zip = new PizZip(templateContent);
    const xml = zip.file('word/document.xml')?.asText() || '';
    const placeholders = new Set<string>();
    for (const match of xml.matchAll(/\{([^{}]+)\}/g)) {
      const key = String(match[1] || '').trim();
      if (key) {
        placeholders.add(key);
      }
    }
    return placeholders;
  } catch (error) {
    logger.warn('[AI] Failed to inspect template placeholders', {
      templatePath: TEMPLATE_PATH,
      error,
    });
    return new Set<string>();
  }
}

function resolveActiveTemplateFields(): TemplateField[] {
  const placeholders = extractTemplatePlaceholders();
  if (placeholders.size === 0) {
    return TEMPLATE_FIELDS;
  }

  return TEMPLATE_FIELDS.filter((field) =>
    (field.templateKeys || [field.name]).some((templateKey) => placeholders.has(templateKey))
  );
}

export async function generateQuestions(jiraData: JiraFetchedData): Promise<QuestionGenerationResult> {
  logger.info('[AI] generateQuestions called', {
    hasAzureOpenAIKey: !!process.env.AZURE_OPENAI_API_KEY,
    jiraSummaryPresent: !!jiraData.summary,
    sprintPresent: !!jiraData.sprintName,
  });

  // Determine which fields are already populated from Jira
  const populatedFields = new Set<string>();
  if (jiraData.projectName) populatedFields.add('project_title');
  // project_prj_id is NOT auto-populated - Jira key (e.g. WCDA) != PRJ ID (e.g. PRJ01974)
  if (jiraData.sprintName) populatedFields.add('sprint_name');
  if (jiraData.defectMatrix) populatedFields.add('defect_matrix');
  if (jiraData.attachments?.length) populatedFields.add('test_evidences');
  if (jiraData.inScopeItems) populatedFields.add('in_scope_items');

  // Filter to only unpopulated fields, but ALWAYS include mandatory question fields
  const activeFields = resolveActiveTemplateFields();
  
  // Calculate how many fields were auto-filled from Jira (from activeFields only)
  const autoFilledFromJira = activeFields.filter(f => populatedFields.has(f.name)).length;
  
  let missingFields = activeFields.filter(f => 
    !populatedFields.has(f.name) || MANDATORY_QUESTION_FIELDS.has(f.name)
  );
  
  // MANDATORY RULE: Add mandatory fields that are not in template to missingFields
  for (const fieldName of MANDATORY_QUESTION_FIELDS) {
    if (!missingFields.find(f => f.name === fieldName)) {
      const templateField = TEMPLATE_FIELDS.find(f => f.name === fieldName);
      if (templateField) {
        missingFields.push(templateField);
      }
    }
  }
  
  logger.info('[AI] Missing fields to ask about', {
    count: missingFields.length,
    fields: missingFields.map(f => f.name),
    mandatoryFieldsIncluded: missingFields.filter(f => MANDATORY_QUESTION_FIELDS.has(f.name)).map(f => f.name),
  });
  
  const modelName = process.env.AZURE_DEPLOYMENT_NAME || 'gpt-4o';

  // Use AI to generate context-aware questions
  const prompt = buildQuestionPrompt(missingFields, jiraData);
  
  try {
    logger.info('[AI] Calling GitHub Models API', { modelName });
    const { content, modelUsed } = await requestQuestionGenerationFromAi(modelName, prompt);
    logger.info('[AI] Response received', { modelUsed, responseLength: content?.length || 0 });
    if (!content) {
      logger.warn('[AI] Empty response, using fallback', { modelName });
      const fallbackQs = generateFallbackQuestions(missingFields);
      const questions = withQuestionMeta(
        ensureMandatoryQuestions(fallbackQs, missingFields),
        'fallback',
        'rule-engine',
        'ai_empty_response'
      );
      return {
        questions,
        aiSummary: buildQuestionGenerationSummary(activeFields.length, autoFilledFromJira, questions),
      };
    }

    // Extract JSON from response (may be wrapped in markdown code blocks)
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      logger.warn('[AI] Could not extract JSON from response', {
        modelName,
        responsePreview: String(content).slice(0, 240),
      });
      const fallbackQs = generateFallbackQuestions(missingFields);
      const questions = withQuestionMeta(
        ensureMandatoryQuestions(fallbackQs, missingFields),
        'fallback',
        'rule-engine',
        'ai_invalid_json'
      );
      return {
        questions,
        aiSummary: buildQuestionGenerationSummary(activeFields.length, autoFilledFromJira, questions),
      };
    }

    const parsed = JSON.parse(jsonMatch[0]);
    const questions = normalizeAndCompleteQuestions(parsed.questions, missingFields, modelUsed);
    const validatedQuestions = ensureMandatoryQuestions(questions, missingFields);
    return {
      questions: validatedQuestions,
      aiSummary: buildQuestionGenerationSummary(activeFields.length, autoFilledFromJira, validatedQuestions),
    };
  } catch (aiError) {
    const reason = isTransientAiError(aiError) ? 'ai_transient_failure' : 'ai_request_failed';
    logger.error('[AI] API call failed', {
      reason,
      message: getAiErrorMessage(aiError),
      modelName,
      error: aiError,
    });
    const fallbackQs = generateFallbackQuestions(missingFields);
    const questions = withQuestionMeta(
      ensureMandatoryQuestions(fallbackQs, missingFields),
      'fallback',
      'rule-engine',
      reason
    );
    return {
      questions,
      aiSummary: buildQuestionGenerationSummary(activeFields.length, autoFilledFromJira, questions),
    };
  }
}

function buildQuestionGenerationSummary(
  totalExpectedFields: number,
  autoFilledFromJira: number,
  questions: GeneratedQuestion[]
): QuestionGenerationSummary {
  const aiGeneratedQuestions = questions.filter((question) => question.meta?.source === 'ai').length;
  const fallbackQuestions = questions.filter((question) => question.meta?.source === 'fallback').length;
  const deterministicQuestions = questions.filter((question) => question.meta?.source === 'deterministic').length;

  const aiCoverageRaw = totalExpectedFields > 0
    ? ((autoFilledFromJira + aiGeneratedQuestions) / totalExpectedFields) * 100
    : 0;

  return {
    totalExpectedFields,
    autoFilledFromJira,
    aiGeneratedQuestions,
    fallbackQuestions,
    deterministicQuestions,
    aiCoveragePercent: Math.round(aiCoverageRaw * 10) / 10,
  };
}

function withQuestionMeta(
  questions: GeneratedQuestion[],
  source: QuestionSource,
  generatedBy: string,
  reason: string
): GeneratedQuestion[] {
  return questions.map((question) => ({
    ...question,
    meta: {
      source,
      generatedBy,
      reason,
      autoFilledFrom: 'none',
    },
  }));
}

function ensureMandatoryQuestions(
  questions: GeneratedQuestion[],
  missingFields: TemplateField[]
): GeneratedQuestion[] {
  // Check if all mandatory fields have questions
  const questionsByField = new Map(questions.map(q => [q.fieldMapping, q]));
  const fallbackQuestions = generateFallbackQuestions(missingFields);
  const fallbackByField = new Map(fallbackQuestions.map(q => [q.fieldMapping, q]));
  
  for (const fieldName of MANDATORY_QUESTION_FIELDS) {
    if (!questionsByField.has(fieldName) && fallbackByField.has(fieldName)) {
      const fallback = fallbackByField.get(fieldName)!;
      logger.info('[AI] Mandatory question missing, injecting fallback', {
        fieldName,
        questionId: fallback.id,
      });
      questions.push({
        ...fallback,
        meta: {
          source: 'fallback',
          generatedBy: 'rule-engine',
          reason: 'mandatory_field_enforcement',
          autoFilledFrom: 'none',
        },
      });
    }
  }
  
  return questions;
}

function normalizeAndCompleteQuestions(
  aiQuestions: unknown,
  missingFields: TemplateField[],
  modelName: string
): GeneratedQuestion[] {
  const fallbackQuestions = generateFallbackQuestions(missingFields);
  const fallbackByField = new Map(fallbackQuestions.map((question) => [question.fieldMapping, question]));
  const missingFieldNames = new Set(missingFields.map((field) => field.name));
  const resolvedByField = new Map<string, GeneratedQuestion>();
  const usedQuestionIds = new Set<string>();

  if (Array.isArray(aiQuestions)) {
    for (const candidate of aiQuestions) {
      if (!candidate || typeof candidate !== 'object') {
        continue;
      }

      const question = candidate as Partial<GeneratedQuestion>;
      const fieldMapping = String(question.fieldMapping || '').trim();
      if (!fieldMapping || !missingFieldNames.has(fieldMapping) || resolvedByField.has(fieldMapping)) {
        continue;
      }

      const fallback = fallbackByField.get(fieldMapping);
      if (!fallback) {
        continue;
      }

      const rawType = String(question.type || '').trim().toLowerCase();
      const isValidType = QUESTION_TYPES.includes(rawType as GeneratedQuestion['type']);
      const normalizedType = isValidType ? (rawType as GeneratedQuestion['type']) : fallback.type;
      const normalizedQuestionText = String(question.question || '').trim() || fallback.question;
      const normalizedCategory = String(question.category || '').trim() || fallback.category;
      const aiId = String(question.id || '').trim();
      const fallbackId = String(fallback.id || '').trim() || `q_${fieldMapping}`;
      const normalizedId = aiId && !usedQuestionIds.has(aiId) ? aiId : fallbackId;

      const normalizedOptions =
        normalizedType === 'select' || normalizedType === 'multiselect'
          ? (Array.isArray(question.options) && question.options.length > 0
              ? question.options.map((opt) => String(opt)).filter(Boolean)
              : fallback.options)
          : undefined;

      resolvedByField.set(fieldMapping, {
        id: normalizedId,
        category: normalizedCategory,
        question: normalizedQuestionText,
        type: normalizedType,
        options: normalizedOptions,
        fieldMapping,
        required: fallback.required,
        meta: {
          source: 'ai',
          generatedBy: modelName,
          reason: 'ai_generated',
          autoFilledFrom: 'none',
        },
      });
      usedQuestionIds.add(normalizedId);
    }
  }

  for (const field of missingFields) {
    if (!resolvedByField.has(field.name)) {
      const fallback = fallbackByField.get(field.name);
      if (fallback) {
        const fallbackId = String(fallback.id || '').trim() || `q_${field.name}`;
        const uniqueFallbackId = usedQuestionIds.has(fallbackId)
          ? `${fallbackId}_${field.name}`
          : fallbackId;
        resolvedByField.set(field.name, {
          ...fallback,
          id: uniqueFallbackId,
          meta: {
            source: 'fallback',
            generatedBy: 'rule-engine',
            reason: 'missing_from_ai_payload',
            autoFilledFrom: 'none',
          },
        });
        usedQuestionIds.add(uniqueFallbackId);
      }
    }
  }

  // MANDATORY RULE: Ensure all mandatory question fields have questions
  for (const field of missingFields) {
    if (MANDATORY_QUESTION_FIELDS.has(field.name) && !resolvedByField.has(field.name)) {
      const fallback = fallbackQuestions.find(q => q.fieldMapping === field.name);
      if (fallback) {
        const fallbackId = String(fallback.id || '').trim() || `q_${field.name}`;
        const uniqueFallbackId = usedQuestionIds.has(fallbackId)
          ? `${fallbackId}_mandatory_${field.name}`
          : fallbackId;
        logger.warn('[AI] Mandatory field missing from AI+fallback, forcing rule-based question', {
          fieldName: field.name,
          questionId: uniqueFallbackId,
        });
        resolvedByField.set(field.name, {
          ...fallback,
          id: uniqueFallbackId,
          meta: {
            source: 'fallback',
            generatedBy: 'rule-engine',
            reason: 'mandatory_field_enforcement',
            autoFilledFrom: 'none',
          },
        });
        usedQuestionIds.add(uniqueFallbackId);
      }
    }
  }

  return missingFields
    .map((field) => resolvedByField.get(field.name))
    .filter((question): question is GeneratedQuestion => Boolean(question));
}

function buildQuestionPrompt(missingFields: TemplateField[], jiraData: JiraFetchedData): string {
  const hasDefects = jiraData.defectMatrix && Object.values(jiraData.defectMatrix as Record<string, Record<string, number>>).some(
    (severity) => Object.values(severity).some(count => count > 0)
  );

  const testCaseContext = (jiraData.linkedTestCases as { key: string; summary: string; status: string }[] | undefined)?.length
    ? `\nLinked Test Cases (already fetched from Jira - these describe what was tested):\n${(jiraData.linkedTestCases as { key: string; summary: string; status: string }[]).map(tc => `- ${tc.summary} [${tc.status}]`).join('\n')}`
    : '';

  return `
Context: Generating a QA Test Sign-Off document.
Project: ${jiraData.projectName || 'Unknown'}
Sprint: ${jiraData.sprintName || 'Unknown'}
Story: ${jiraData.summary || 'Unknown'}
Has Defects: ${hasDefects ? 'Yes' : 'No'}
${testCaseContext}

Known project PRJ IDs (offer as suggestions when asking for PRJ ID):
${KNOWN_PROJECTS.map(p => `- ${p}`).join('\n')}

The following fields are ALREADY auto-populated from Jira (DO NOT ask about these):
- Project Title, Sprint Name (from Jira project)
- Project Description (from Jira context)
- Defect Matrix (from linked defects)

IMPORTANT: You MUST ask for these fields (always required, never skip):
- Applications/Devices Under Test (which apps/systems were tested - required for every sign-off)
- Testing Phases performed (System, Integration, Security, etc. - required for every sign-off)
- Sign-off Response/Recommendation (Accepted, Not Accepted, or Provisional - required for every sign-off)
- Project PRJ ID (the PRJ number like PRJ01974, NOT the Jira key)
- Reference Document title/hyperlink text (if user has one; otherwise allow NA)
- Document Owner (owner of the reference document listed in the Reference Documents table)
- Prepared By (person who prepared this document)
- Product Owner name
- Scrum Master name

IMPORTANT QUESTION STYLE:
- Do NOT suggest a person name in parentheses for Document Owner.
- Do NOT ask for uploading/attaching test evidence file. Evidence links are already auto-fetched from Jira.

For additional_comments:
- Ask for concise but meaningful release context, deployment notes, or residual caveats.
- If there is no meaningful comment, user should answer exactly "NA".
- Do not accept one-letter placeholders like "n".

I need questions ONLY for these remaining fields:
${missingFields.map(f => `- ${f.name}: ${f.description} (required: ${f.required})`).join('\n')}

Generate a JSON object with a "questions" array. Each question should have:
- id: unique identifier
- category: one of (project_info, testing_phases, deliverables, scope, sign_off_decision, issues, comments, exit_criteria)
- question: the question text (concise, professional)
- type: one of (text, multiselect, select, textarea)
- options: array of options for select/multiselect types
- fieldMapping: which template field this populates
- required: boolean

For testing_phases, use multiselect with options: System, Integration, Security, Functionality, Regression, ADA Compliance, Interface, User Acceptance, Performance, Production Validation

For signoff_response, use select with options: QA Signed off and Accepted, No QA Sign-off - Not Accepted, QA Sign-off Provisional

For out_of_scope_items, ask what types of testing were NOT performed (e.g., Security Testing, Performance Testing, History Data Validation, Pipeline Validation).

${!hasDefects ? 'Since there are no defects, skip questions about outstanding issues and simplify exit criteria.' : 'There are defects, so ask about their resolution status and impact.'}
`;
}

function generateFallbackQuestions(missingFields: TemplateField[]): GeneratedQuestion[] {
  const questions: GeneratedQuestion[] = [];

  for (const field of missingFields) {
    if (field.name === 'project_prj_id') {
      questions.push({
        id: 'q_project_prj_id',
        category: 'project_info',
        question: 'What is the Project PRJ ID? (e.g. PRJ01974)',
        type: 'text',
        fieldMapping: 'project_prj_id',
        required: true,
      });
    } else if (field.name === 'reference_document_title') {
      questions.push({
        id: 'q_reference_document_title',
        category: 'project_info',
        question: 'What should be shown in Reference Documents > Title / Hyperlink? (enter NA if not applicable)',
        type: 'text',
        fieldMapping: 'reference_document_title',
        required: false,
      });
    } else if (field.name === 'document_owner') {
      questions.push({
        id: 'q_document_owner',
        category: 'project_info',
        question: 'Who is the Document Owner for the reference document listed above?',
        type: 'text',
        fieldMapping: 'document_owner',
        required: true,
      });
    } else if (field.name === 'prepared_by') {
      questions.push({
        id: 'q_prepared_by',
        category: 'project_info',
        question: 'Who prepared this document?',
        type: 'text',
        fieldMapping: 'prepared_by',
        required: true,
      });
    } else if (field.name === 'product_owner') {
      questions.push({
        id: 'q_product_owner',
        category: 'project_info',
        question: 'Who is the Product Owner for this project?',
        type: 'text',
        fieldMapping: 'product_owner',
        required: true,
      });
    } else if (field.name === 'scrum_master') {
      questions.push({
        id: 'q_scrum_master',
        category: 'project_info',
        question: 'Who is the Scrum Master for this project?',
        type: 'text',
        fieldMapping: 'scrum_master',
        required: true,
      });
    } else if (field.name === 'testing_phases') {
      questions.push({
        id: 'q_testing_phases',
        category: 'testing_phases',
        question: 'Which testing phases were performed for this project?',
        type: 'multiselect',
        options: ['System', 'Integration', 'Security', 'Functionality', 'Regression', 'ADA Compliance', 'Interface', 'User Acceptance', 'Performance', 'Production Validation'],
        fieldMapping: 'testing_phases',
        required: true,
      });
    } else if (field.name === 'signoff_response') {
      questions.push({
        id: 'q_signoff_response',
        category: 'sign_off_decision',
        question: 'What is your sign-off recommendation?',
        type: 'select',
        options: ['QA Signed off and Accepted', 'No QA Sign-off - Not Accepted until issues below are addressed', 'QA Sign-off Provisional - Accepted provided issues below are addressed'],
        fieldMapping: 'signoff_response',
        required: true,
      });
    } else if (field.name === 'deliverables_completed') {
      questions.push({
        id: 'q_deliverables',
        category: 'deliverables',
        question: 'What deliverables were completed to test this project?',
        type: 'textarea',
        fieldMapping: 'deliverables_completed',
        required: true,
      });
    } else if (field.name === 'applications_under_test') {
      questions.push({
        id: 'q_applications',
        category: 'project_info',
        question: 'Which applications/devices were under test? (comma separated, e.g. Azure Databricks, Azure DevOps)',
        type: 'text',
        fieldMapping: 'applications_under_test',
        required: true,
      });
    } else if (field.name === 'in_scope_items') {
      questions.push({
        id: 'q_in_scope',
        category: 'scope',
        question: 'What items were in scope and tested?',
        type: 'textarea',
        fieldMapping: 'in_scope_items',
        required: true,
      });
    } else if (field.name === 'out_of_scope_items') {
      questions.push({
        id: 'q_out_scope',
        category: 'scope',
        question: 'Were there any items NOT tested (out of scope)? Enter NA if none.',
        type: 'textarea',
        fieldMapping: 'out_of_scope_items',
        required: false,
      });
    } else if (field.name === 'additional_comments') {
      questions.push({
        id: 'q_comments',
        category: 'comments',
        question: 'Provide any additional release context or caveats. If none, enter NA.',
        type: 'textarea',
        fieldMapping: 'additional_comments',
        required: false,
      });
    } else {
      questions.push({
        id: `q_${field.name}`,
        category: field.category,
        question: `Please provide: ${field.description}`,
        type: 'textarea',
        fieldMapping: field.name,
        required: field.required,
      });
    }
  }

  return questions;
}

// Exported fallback for use when AI fails at the route level
export function generateFallbackQuestionsFromRoute(jiraData: JiraFetchedData): QuestionGenerationResult {
  const populatedFields = new Set<string>();
  if (jiraData.projectName) populatedFields.add('project_title');
  // project_prj_id NOT auto-populated from Jira key
  if (jiraData.sprintName) populatedFields.add('sprint_name');
  if (jiraData.defectMatrix) populatedFields.add('defect_matrix');
  if (jiraData.attachments?.length) populatedFields.add('test_evidences');

  const activeFields = resolveActiveTemplateFields();
  
  // Calculate how many fields were auto-filled from Jira (from activeFields only)
  const autoFilledFromJira = activeFields.filter(f => populatedFields.has(f.name)).length;
  
  // Include mandatory fields even if already populated - they always need user input
  let missingFields = activeFields.filter(f => 
    !populatedFields.has(f.name) || MANDATORY_QUESTION_FIELDS.has(f.name)
  );
  
  // MANDATORY RULE: Add mandatory fields that are not in template to missingFields
  for (const fieldName of MANDATORY_QUESTION_FIELDS) {
    if (!missingFields.find(f => f.name === fieldName)) {
      const templateField = TEMPLATE_FIELDS.find(f => f.name === fieldName);
      if (templateField) {
        missingFields.push(templateField);
      }
    }
  }
  
  const fallbackQs = generateFallbackQuestions(missingFields);
  const questions = withQuestionMeta(
    ensureMandatoryQuestions(fallbackQs, missingFields),
    'fallback',
    'rule-engine',
    'route_level_fallback'
  );

  return {
    questions,
    aiSummary: buildQuestionGenerationSummary(activeFields.length, autoFilledFromJira, questions),
  };
}

function toArrayString(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((v) => String(v || '').trim()).filter(Boolean);
  }
  const single = String(value || '').trim();
  return single ? [single] : [];
}

function normalizeDefectMatrix(value: unknown): SignoffDraftPayload['defectMatrix'] {
  const fallback = {
    critical: { blocked: 0, closed: 0 },
    major: { blocked: 0, closed: 0 },
    medium: { blocked: 0, closed: 0 },
    minor: { blocked: 0, closed: 0 },
    trivial: { blocked: 0, closed: 0 },
  };

  if (!value || typeof value !== 'object') {
    return fallback;
  }

  const source = value as Record<string, unknown>;
  const levels: Array<keyof SignoffDraftPayload['defectMatrix']> = ['critical', 'major', 'medium', 'minor', 'trivial'];
  const next = { ...fallback };

  for (const level of levels) {
    const row = (source[level] || {}) as Record<string, unknown>;
    next[level] = {
      blocked: Number(row.blocked || 0),
      closed: Number(row.closed || 0),
    };
  }

  return next;
}

function deriveTestingPhases(jiraData: JiraFetchedData): Record<string, boolean> {
  const summary = `${String(jiraData.summary || '')} ${String(jiraData.inScopeItems || '')}`.toLowerCase();
  return {
    system: true,
    integration: summary.includes('integration'),
    security: summary.includes('security'),
    functionality: true,
    regression: summary.includes('regression'),
    ada: summary.includes('ada') || summary.includes('accessibility'),
    interface: summary.includes('interface') || summary.includes('api'),
    uat: summary.includes('uat') || summary.includes('acceptance'),
    performance: summary.includes('performance'),
    production: summary.includes('production'),
  };
}

function buildBaseDraftFromJira(jiraData: JiraFetchedData): SignoffDraftPayload {
  const projectName = String(jiraData.projectName || '').trim();
  const storySummary = String(jiraData.summary || '').trim();
  const projectKeyOrPrj = String(jiraData.projectKey || '').trim();
  const hasPrjToken = /PRJ\d+/i.exec(projectKeyOrPrj)?.[0]?.toUpperCase() || '';

  const title = hasPrjToken && projectName
    ? `${hasPrjToken}_ ${projectName} _ ${storySummary}`
    : (projectName || storySummary || 'QA Sign-Off');

  return {
    projectTitle: title,
    projectPrjId: hasPrjToken,
    projectReleaseName: projectName,
    sprintName: String(jiraData.sprintName || '').trim(),
    projectDescription: String(jiraData.projectDescription || jiraData.inScopeItems || 'NA').trim(),
    applicationsUnderTest: toArrayString((jiraData as Record<string, unknown>).applicationsUnderTest || 'Azure Databricks'),
    testingPhases: deriveTestingPhases(jiraData),
    deliverablesCompleted: toArrayString((jiraData as Record<string, unknown>).deliverablesCompleted || jiraData.inScopeItems || storySummary || 'Regression and validation completed'),
    inScopeItems: String(jiraData.inScopeItems || storySummary || 'NA').trim(),
    outOfScopeItems: 'NA',
    signoffResponse: 'QA Signed off and Accepted',
    outstandingIssues: 'N/A',
    additionalComments: 'NA',
    exitCriteria: [
      {
        component: 'No Priority-1 or Priority-2 defects outstanding from system integration testing',
        status: 'All Priority-1 and Priority-2 defects are resolved and closed',
        remarks: 'Yes',
      },
      {
        component: 'All medium and low issues accepted and signed-off',
        status: 'All medium and Low issues are resolved and closed',
        remarks: 'Yes',
      },
      {
        component: 'Test Phase Summary completed and signed off',
        status: 'Test Phase Summary completed',
        remarks: 'Yes',
      },
    ],
    defectMatrix: normalizeDefectMatrix(jiraData.defectMatrix),
    testEvidences: (jiraData.attachments || []).map((a) => a.filename).join(', '),
    testEvidenceLinks: (jiraData.attachments || []).map((a) => ({ label: a.filename, url: a.url })),
    testEvidenceFile: '',
    defectSummary: String(jiraData.defectSummary || 'NA').trim(),
    executionReportLink: '',
    preparedBy: '',
    preparedDate: new Date().toLocaleDateString('en-US'),
    storyName: 'NA',
    storyOwner: String((jiraData as Record<string, unknown>).assignee || '').trim(),
    documentOwner: 'NA',
    productOwner: '',
    scrumMaster: '',
    version: '0.1',
    author: '',
    date: new Date().toLocaleDateString('en-US'),
  };
}

function mergeDraftWithExisting(base: SignoffDraftPayload, existing: Record<string, unknown>): SignoffDraftPayload {
  const merged = { ...base, ...existing } as SignoffDraftPayload;
  merged.applicationsUnderTest = toArrayString(existing.applicationsUnderTest ?? base.applicationsUnderTest);
  merged.deliverablesCompleted = toArrayString(existing.deliverablesCompleted ?? base.deliverablesCompleted);
  merged.testingPhases = (existing.testingPhases as Record<string, boolean>) || base.testingPhases;
  merged.defectMatrix = normalizeDefectMatrix(existing.defectMatrix ?? base.defectMatrix);
  if (!Array.isArray(merged.exitCriteria) || merged.exitCriteria.length === 0) {
    merged.exitCriteria = base.exitCriteria;
  }
  return merged;
}

function buildDraftPrompt(base: SignoffDraftPayload, jiraData: JiraFetchedData): string {
  return `You are generating a fully structured QA sign-off payload as strict JSON.
Return only JSON object matching the exact keys from the schema below.

Context:
- Project: ${String(jiraData.projectName || 'Unknown')}
- Story: ${String(jiraData.summary || 'Unknown')}
- Sprint: ${String(jiraData.sprintName || 'Unknown')}
- Linked defects: ${Array.isArray(jiraData.linkedDefects) ? jiraData.linkedDefects.length : 0}
- Existing defaults: ${JSON.stringify(base)}

Requirements:
- Preserve technical accuracy from Jira context.
- Fill missing narrative fields with concise enterprise QA language.
- For unknown optional text, use "NA".
- Keep signoffResponse one of:
  - "QA Signed off and Accepted"
  - "No QA Sign-off - Not Accepted until issues below are addressed"
  - "QA Sign-off Provisional - Accepted provided issues below are addressed"
- Keep arrays as arrays and defectMatrix with numeric counts.
- Do not include markdown or explanation.
`;
}

export async function generateStructuredSignoffPayload(
  jiraData: JiraFetchedData,
  existingAnswers?: Record<string, unknown>
): Promise<SignoffDraftPayload> {
  const base = buildBaseDraftFromJira(jiraData);
  const mergedBase = mergeDraftWithExisting(base, existingAnswers || {});

  try {
    const response = await getOpenAI().chat.completions.create({
      model: process.env.AZURE_DEPLOYMENT_NAME || 'gpt-4o',
      messages: [
        {
          role: 'system',
          content: 'You generate strict JSON payloads for QA sign-off automation. Output JSON only.',
        },
        {
          role: 'user',
          content: buildDraftPrompt(mergedBase, jiraData),
        },
      ],
      temperature: 0.2,
    });

    const content = response.choices[0]?.message?.content || '';
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return mergedBase;
    }
    const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
    return mergeDraftWithExisting(mergedBase, parsed);
  } catch (error) {
    logger.error('[AI] Structured sign-off generation failed', {
      message: (error as Error).message,
      error,
    });
    return mergedBase;
  }
}

export function validateSignoffPayload(payload: Record<string, unknown>): SignoffValidationResult {
  const normalized = mergeDraftWithExisting(buildBaseDraftFromJira({}), payload);
  
  // Normalize signoffResponse to short form for database
  const normalizedResponse = normalizeSignoffResponse(normalized.signoffResponse);
  normalized.signoffResponse = normalizedResponse;
  
  const errors: string[] = [];

  const mustBeNonEmpty = [
    ['projectTitle', normalized.projectTitle],
    ['projectPrjId', normalized.projectPrjId],
    ['sprintName', normalized.sprintName],
    ['projectDescription', normalized.projectDescription],
    ['inScopeItems', normalized.inScopeItems],
    ['signoffResponse', normalized.signoffResponse],
    ['preparedBy', normalized.preparedBy],
    ['documentOwner', normalized.documentOwner || ''],
    ['productOwner', normalized.productOwner || ''],
    ['scrumMaster', normalized.scrumMaster || ''],
  ] as Array<[string, string]>;

  for (const [field, value] of mustBeNonEmpty) {
    if (!String(value || '').trim()) {
      errors.push(`${field} is required`);
    }
  }

  if (!Array.isArray(normalized.applicationsUnderTest) || normalized.applicationsUnderTest.length === 0) {
    errors.push('applicationsUnderTest must contain at least one entry');
  }

  if (!Array.isArray(normalized.deliverablesCompleted) || normalized.deliverablesCompleted.length === 0) {
    errors.push('deliverablesCompleted must contain at least one entry');
  }

  if (!Array.isArray(normalized.exitCriteria) || normalized.exitCriteria.length === 0) {
    errors.push('exitCriteria must contain at least one entry');
  }

  // Accept normalized short forms: Accepted, Not Accepted, Provisional
  const allowedResponses = new Set([
    'Accepted',
    'Not Accepted',
    'Provisional',
  ]);

  if (!allowedResponses.has(normalized.signoffResponse)) {
    errors.push(`signoffResponse must be one of: ${Array.from(allowedResponses).join(', ')}`);
  }

  return {
    valid: errors.length === 0,
    errors,
    normalizedPayload: normalized,
  };
}

function clampLine(value: string, maxChars: number): string {
  const normalized = String(value || '').replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return 'NA';
  }
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxChars - 1)).trim()}…`;
}

function extractListItems(text: string): string[] {
  return String(text || '')
    .split(/\r?\n|[;|]+/)
    .flatMap((segment) => segment.split(/,(?=\s*[A-Za-z])/))
    .map((segment) => segment.trim())
    .filter(Boolean)
    .map((segment) => segment.replace(/^TC\d+[_\s-]+/i, '').trim());
}

function compactCaseListText(value: string, maxItems: number, maxCharsPerItem: number): string {
  const uniqueItems = Array.from(new Set(extractListItems(value)))
    .map((item) => clampLine(item, maxCharsPerItem))
    .filter(Boolean)
    .slice(0, maxItems);

  if (uniqueItems.length === 0) {
    return 'NA';
  }

  return uniqueItems.join('\n');
}

function applyNarrativeConstraints(
  input: TemplateNarrativeInput,
  options: TemplateNarrativeRefinementOptions = {}
): TemplateNarrativeInput {
  const preserveJiraTestCaseContent = !!options.preserveJiraTestCaseContent;
  const normalizedDeliverables = (input.deliverablesCompleted || [])
    .flatMap((line) => extractListItems(line))
    .map((line) => clampLine(line, 120))
    .filter(Boolean);
  const deliverables = Array.from(new Set(normalizedDeliverables)).slice(0, 10);

  return {
    projectDescription: preserveJiraTestCaseContent
      ? compactCaseListText(input.projectDescription, 10, 120)
      : clampLine(input.projectDescription, 260),
    inScopeItems: preserveJiraTestCaseContent
      ? compactCaseListText(input.inScopeItems, 12, 120)
      : clampLine(input.inScopeItems, 280),
    outOfScopeItems: clampLine(input.outOfScopeItems, 220),
    outstandingIssues: clampLine(input.outstandingIssues, 220),
    additionalComments: clampLine(input.additionalComments, 220),
    defectSummary: clampLine(input.defectSummary, 240),
    deliverablesCompleted: deliverables.length > 0 ? deliverables : ['NA'],
  };
}

function buildNarrativeRefinementPrompt(
  input: TemplateNarrativeInput,
  options: TemplateNarrativeRefinementOptions = {}
): string {
  const preserveJiraTestCaseContent = !!options.preserveJiraTestCaseContent;
  return `Rewrite and compact the following QA sign-off narrative fields for DOCX output.
Return strict JSON only with keys:
projectDescription, inScopeItems, outOfScopeItems, outstandingIssues, additionalComments, defectSummary, deliverablesCompleted

Rules:
- Keep meaning and facts.
- Remove redundant wording.
- Use concise enterprise QA style.
- Never output empty values; use "NA" when unknown.
- Keep each field under a short paragraph footprint.
- deliverablesCompleted must be an array of short lines.
${preserveJiraTestCaseContent ? '- DO NOT summarize, merge, or paraphrase projectDescription/inScopeItems/deliverablesCompleted. Preserve item-level wording from linked Jira test cases, only clean formatting and remove duplicates.' : ''}

Input:
${JSON.stringify(input)}`;
}

export async function refineNarrativesForTemplate(
  input: TemplateNarrativeInput,
  options: TemplateNarrativeRefinementOptions = {}
): Promise<TemplateNarrativeOutput> {
  const constrainedInput = applyNarrativeConstraints(input, options);
  const apiKeyConfigured = !!process.env.AZURE_OPENAI_API_KEY;

  if (!apiKeyConfigured) {
    return {
      ...constrainedInput,
      usedAI: false,
    };
  }

  try {
    const response = await getOpenAI().chat.completions.create({
      model: process.env.AZURE_DEPLOYMENT_NAME || 'gpt-4o',
      messages: [
        {
          role: 'system',
          content: 'You are a QA writing assistant. Return strict JSON only.',
        },
        {
          role: 'user',
          content: buildNarrativeRefinementPrompt(constrainedInput, options),
        },
      ],
      temperature: 0.2,
    });

    const content = response.choices[0]?.message?.content || '';
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return {
        ...constrainedInput,
        usedAI: false,
      };
    }

    const parsed = JSON.parse(jsonMatch[0]) as Partial<TemplateNarrativeInput>;
    const mergedBase = {
      ...constrainedInput,
      ...parsed,
      deliverablesCompleted: Array.isArray(parsed.deliverablesCompleted)
        ? parsed.deliverablesCompleted.map((value) => String(value || ''))
        : constrainedInput.deliverablesCompleted,
    };
    const merged = applyNarrativeConstraints(mergedBase, options);

    if (options.preserveJiraTestCaseContent) {
      merged.projectDescription = constrainedInput.projectDescription;
      merged.inScopeItems = constrainedInput.inScopeItems;
      merged.deliverablesCompleted = constrainedInput.deliverablesCompleted;
    }

    return {
      ...merged,
      usedAI: true,
    };
  } catch (error) {
    logger.warn('[AI] Narrative refinement failed, using deterministic constraints', {
      message: (error as Error).message,
      error,
    });
    return {
      ...constrainedInput,
      usedAI: false,
    };
  }
}
