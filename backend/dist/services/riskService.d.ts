type SeverityCounts = {
    blocked?: number;
    closed?: number;
};
interface DefectMatrix {
    critical?: SeverityCounts;
    major?: SeverityCounts;
    medium?: SeverityCounts;
    minor?: SeverityCounts;
    trivial?: SeverityCounts;
}
interface RiskInput {
    defectMatrix?: DefectMatrix;
    signoffResponse?: string;
    outstandingIssues?: string;
    testEvidenceLinks?: Array<{
        label: string;
        url: string;
    }>;
    testEvidenceFile?: string;
}
export interface RiskAssessment {
    score: number;
    level: 'low' | 'medium' | 'high';
    reasons: string[];
}
export declare function assessSignoffRisk(input: RiskInput): RiskAssessment;
export {};
