interface JiraFetchedData {
    projectName?: string;
    projectKey?: string;
    sprintName?: string;
    summary?: string;
    defectMatrix?: Record<string, unknown>;
    attachments?: {
        filename: string;
        url: string;
    }[];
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
/**
 * Normalize signoff_response to short database-safe value
 * Maps long option text to short canonical form for VARCHAR(50) column
 */
export declare function normalizeSignoffResponse(value: string | unknown): string;
export declare function generateResubmissionUpdateChecklist(input: ResubmissionChecklistInput): Promise<ResubmissionChecklistResult>;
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
    exitCriteria: {
        component: string;
        status: string;
        remarks: string;
    }[];
    defectMatrix: {
        critical: {
            blocked: number;
            closed: number;
        };
        major: {
            blocked: number;
            closed: number;
        };
        medium: {
            blocked: number;
            closed: number;
        };
        minor: {
            blocked: number;
            closed: number;
        };
        trivial: {
            blocked: number;
            closed: number;
        };
    };
    testEvidences: string;
    testEvidenceLinks?: {
        label: string;
        url: string;
    }[];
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
export declare function generateQuestions(jiraData: JiraFetchedData): Promise<QuestionGenerationResult>;
export declare function generateFallbackQuestionsFromRoute(jiraData: JiraFetchedData): QuestionGenerationResult;
export declare function generateStructuredSignoffPayload(jiraData: JiraFetchedData, existingAnswers?: Record<string, unknown>): Promise<SignoffDraftPayload>;
export declare function validateSignoffPayload(payload: Record<string, unknown>): SignoffValidationResult;
export declare function refineNarrativesForTemplate(input: TemplateNarrativeInput, options?: TemplateNarrativeRefinementOptions): Promise<TemplateNarrativeOutput>;
export {};
