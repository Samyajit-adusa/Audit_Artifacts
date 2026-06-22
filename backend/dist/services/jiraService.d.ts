interface JiraStoryData {
    key: string;
    summary: string;
    description: string;
    projectName: string;
    projectKey: string;
    sprintName: string;
    status: string;
    assignee: string;
    attachments: {
        filename: string;
        url: string;
    }[];
    linkedDefects: JiraDefect[];
    linkedTestCases: LinkedTestCase[];
}
interface LinkedTestCase {
    key: string;
    summary: string;
    status: string;
}
interface JiraDefect {
    key: string;
    summary: string;
    priority: string;
    status: string;
    severity: string;
}
interface DefectMatrix {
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
}
export declare function fetchStoryDetails(storyKey: string): Promise<JiraStoryData>;
export declare function fetchDefectsForStory(storyKey: string): Promise<JiraDefect[]>;
export declare function buildDefectMatrix(defects: JiraDefect[]): DefectMatrix;
export declare function fetchAllDataForSignoff(storyKeyOrUrl: string): Promise<{
    linkedDefects: JiraDefect[];
    defectMatrix: DefectMatrix;
    inScopeItems: string;
    projectDescription: string;
    testCaseSummary: string;
    testEvidences: string;
    defectSummary: string;
    key: string;
    summary: string;
    description: string;
    projectName: string;
    projectKey: string;
    sprintName: string;
    status: string;
    assignee: string;
    attachments: {
        filename: string;
        url: string;
    }[];
    linkedTestCases: LinkedTestCase[];
}>;
export declare function extractStoryKey(input: string): string;
export {};
