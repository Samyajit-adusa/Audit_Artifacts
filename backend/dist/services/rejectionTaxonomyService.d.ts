export type RejectionCategory = 'requirements_gap' | 'test_failure' | 'data_issue' | 'environment_issue' | 'security_risk' | 'documentation_issue' | 'process_gap' | 'other';
export type RejectionSeverity = 'low' | 'medium' | 'high';
export interface RejectionTaxonomy {
    category: RejectionCategory;
    severity: RejectionSeverity;
    tags: string[];
    summary: string;
}
export declare function classifyRejectionComments(comments: string): RejectionTaxonomy;
