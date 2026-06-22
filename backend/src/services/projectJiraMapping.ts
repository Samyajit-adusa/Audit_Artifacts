const PROJECT_PRJ_TO_JIRA_KEYS: Record<string, string[]> = {
  PRJ00291: ['RBSCPP'],
  PRJ00968: ['KRON'],
  PRJ01248: ['CME', 'EDS', 'EDENCORE'],
  PRJ01846: ['SCARS', 'QASCA'],
  PRJ01847: ['QADAHR'],
  PRJ01848: ['QADAE'],
  PRJ01853: ['INFT'],
  PRJ01854: ['QADAF'],
  PRJ01855: ['QASEG'],
  PRJ01856: ['QACRA'],
  PRJ01861: ['FENGE'],
  PRJ01939: ['TDM'],
  PRJ01953: ['SWMD'],
  PRJ01954: ['FRPI'],
  PRJ01974: ['WCDA'],
  PRJ02013: ['DAF'],
};

function normalizeKey(value: string): string {
  return value.trim().toUpperCase();
}

function parseCommaSeparatedKeys(value: string | null | undefined): string[] {
  if (!value) {
    return [];
  }

  return value
    .split(',')
    .map((item) => normalizeKey(item))
    .filter(Boolean);
}

export function resolveAllowedJiraKeys(projectPrjId: string, projectConfigJiraKey?: string | null): string[] {
  const allowed = new Set<string>();

  const normalizedPrjId = normalizeKey(projectPrjId);
  for (const key of PROJECT_PRJ_TO_JIRA_KEYS[normalizedPrjId] || []) {
    allowed.add(normalizeKey(key));
  }

  for (const key of parseCommaSeparatedKeys(projectConfigJiraKey)) {
    allowed.add(key);
  }

  return Array.from(allowed);
}

export function isJiraProjectKeyAllowed(storyProjectKey: string, allowedProjectKeys: string[]): boolean {
  if (allowedProjectKeys.length === 0) {
    return true;
  }

  return allowedProjectKeys.includes(normalizeKey(storyProjectKey));
}
