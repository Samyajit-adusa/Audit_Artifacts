import { buildResubmissionChecklist } from '../../services/resubmissionChecklistService';

describe('buildResubmissionChecklist', () => {
  it('always includes common baseline checklist items', () => {
    const items = buildResubmissionChecklist('other', 'low', '');
    expect(items.map((i) => i.id)).toEqual(
      expect.arrayContaining(['evidence', 'summary', 'owner-signoff'])
    );
  });

  it('adds category and severity specific items', () => {
    const items = buildResubmissionChecklist('security_risk', 'high', 'Address all points');
    const ids = items.map((i) => i.id);

    expect(ids).toEqual(expect.arrayContaining(['security-fix', 'security-review', 'peer-review', 'comment-closure']));
  });

  it('adds test failure tasks for test_failure category', () => {
    const items = buildResubmissionChecklist('test_failure', 'medium', '');
    const ids = items.map((i) => i.id);

    expect(ids).toContain('retest');
    expect(ids).toContain('defect-linkage');
  });

  it('deduplicates repeated item ids', () => {
    const first = buildResubmissionChecklist('documentation_issue', 'high', 'comment');
    const second = buildResubmissionChecklist('documentation_issue', 'high', 'comment');

    const set = new Set(first.map((i) => i.id));
    expect(set.size).toBe(first.length);
    expect(second).toEqual(first);
  });
});
