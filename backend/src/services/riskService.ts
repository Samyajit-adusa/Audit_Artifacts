type SeverityCounts = { blocked?: number; closed?: number };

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
  testEvidenceLinks?: Array<{ label: string; url: string }>;
  testEvidenceFile?: string;
}

export interface RiskAssessment {
  score: number;
  level: 'low' | 'medium' | 'high';
  reasons: string[];
}

function countBlocked(defectMatrix?: DefectMatrix): number {
  if (!defectMatrix) {
    return 0;
  }
  return Object.values(defectMatrix).reduce((sum, counts) => sum + (counts?.blocked || 0), 0);
}

export function assessSignoffRisk(input: RiskInput): RiskAssessment {
  let score = 0;
  const reasons: string[] = [];

  const criticalBlocked = input.defectMatrix?.critical?.blocked || 0;
  const majorBlocked = input.defectMatrix?.major?.blocked || 0;
  const totalBlocked = countBlocked(input.defectMatrix);

  if (criticalBlocked > 0) {
    score += 40;
    reasons.push('Critical blocked defects present');
  }

  if (majorBlocked >= 3) {
    score += 25;
    reasons.push('3 or more major blocked defects');
  }

  if (totalBlocked >= 5) {
    score += 15;
    reasons.push('High total blocked defect count');
  }

  const response = (input.signoffResponse || '').toLowerCase();
  if (response.includes('provisional') || response.includes('not accepted')) {
    score += 10;
    reasons.push('Non-standard signoff response');
  }

  const issues = (input.outstandingIssues || '').trim().toLowerCase();
  if (issues && !['na', 'n/a', 'none'].includes(issues)) {
    score += 10;
    reasons.push('Outstanding issues are documented');
  }

  const evidenceCount = input.testEvidenceLinks?.length || 0;
  if (!input.testEvidenceFile && evidenceCount === 0) {
    score += 10;
    reasons.push('No evidence attachment/link provided');
  }

  const level: RiskAssessment['level'] = score >= 50 ? 'high' : score >= 25 ? 'medium' : 'low';
  return { score, level, reasons };
}
