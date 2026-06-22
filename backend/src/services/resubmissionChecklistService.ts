import type { RejectionCategory, RejectionSeverity } from './rejectionTaxonomyService';

export interface ChecklistItem {
  id: string;
  text: string;
  status: 'pending' | 'done';
}

function baseItems(): ChecklistItem[] {
  return [
    { id: 'evidence', text: 'Attach updated evidence for the fixed scope.', status: 'pending' },
    { id: 'summary', text: 'Update additional comments with what was fixed and why.', status: 'pending' },
    { id: 'owner-signoff', text: 'Confirm Product Owner and Scrum Master are aligned for resubmission.', status: 'pending' },
  ];
}

export function buildResubmissionChecklist(
  category: RejectionCategory,
  severity: RejectionSeverity,
  comments: string
): ChecklistItem[] {
  const items = baseItems();

  if (category === 'security_risk') {
    items.push({ id: 'security-fix', text: 'Address security findings and include validation proof.', status: 'pending' });
    items.push({ id: 'security-review', text: 'Get security reviewer confirmation before resubmission.', status: 'pending' });
  }

  if (category === 'test_failure') {
    items.push({ id: 'retest', text: 'Re-run failed test scenarios and capture pass evidence.', status: 'pending' });
    items.push({ id: 'defect-linkage', text: 'Link resolved defects to the sign-off comments.', status: 'pending' });
  }

  if (category === 'requirements_gap') {
    items.push({ id: 'ac-gap', text: 'Map fixes to acceptance criteria and mention coverage explicitly.', status: 'pending' });
  }

  if (category === 'documentation_issue') {
    items.push({ id: 'doc-refresh', text: 'Refresh sign-off content/template sections that were flagged.', status: 'pending' });
  }

  if (category === 'environment_issue') {
    items.push({ id: 'env-proof', text: 'Include environment stability proof (logs/screenshots).', status: 'pending' });
  }

  if (category === 'data_issue') {
    items.push({ id: 'data-validation', text: 'Provide data validation output and corrected samples.', status: 'pending' });
  }

  if (severity === 'high') {
    items.push({ id: 'peer-review', text: 'Capture peer review approval before resubmission.', status: 'pending' });
  }

  if ((comments || '').trim().length > 0) {
    items.push({ id: 'comment-closure', text: 'Explicitly address each rejection comment in resubmission notes.', status: 'pending' });
  }

  const dedup = new Map<string, ChecklistItem>();
  for (const item of items) {
    dedup.set(item.id, item);
  }
  return Array.from(dedup.values());
}
