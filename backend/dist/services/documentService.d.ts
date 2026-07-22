interface SignOffData {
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
    riskSummary?: string;
}
export declare function generateSignOffDocument(data: SignOffData): Promise<string>;
export declare function getOutputDir(): string;
export declare function invalidateTemplateCache(): void;
export {};
