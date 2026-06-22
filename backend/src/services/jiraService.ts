import dotenv from 'dotenv';
import path from 'path';
dotenv.config({ path: path.resolve(__dirname, '..', '..', '..', '.env') });

interface JiraStoryData {
  key: string;
  summary: string;
  description: string;
  projectName: string;
  projectKey: string;
  sprintName: string;
  status: string;
  assignee: string;
  attachments: { filename: string; url: string }[];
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

function isDefectIssueType(issueTypeName: string): boolean {
  const normalized = (issueTypeName || '').toLowerCase();
  if (!normalized) {
    return false;
  }

  return normalized.includes('bug')
    || normalized.includes('defect')
    || normalized.includes('incident')
    || normalized.includes('problem')
    || normalized.includes('hotfix')
    || normalized.includes('prod issue')
    || normalized.includes('production issue');
}

interface DefectMatrix {
  critical: { blocked: number; closed: number };
  major: { blocked: number; closed: number };
  medium: { blocked: number; closed: number };
  minor: { blocked: number; closed: number };
  trivial: { blocked: number; closed: number };
}

const JIRA_BASE_URL = process.env.JIRA_BASE_URL || '';
const JIRA_EMAIL = process.env.JIRA_EMAIL || '';
const JIRA_API_TOKEN = process.env.JIRA_API_TOKEN || '';
const BACKEND_PUBLIC_URL = process.env.BACKEND_PUBLIC_URL || `http://localhost:${process.env.PORT || '3001'}`;

function extractAttachmentId(contentUrl: string): string | null {
  const match = contentUrl.match(/\/attachment\/content\/(\d+)/i);
  return match?.[1] || null;
}

function buildBrowserAttachmentUrl(contentUrl: string, filename: string): string {
  // Jira API provides URLs like /rest/api/3/attachment/content/{id};
  // for end users in browser, /secure/attachment/{id}/{filename} is more reliable.
  const match = contentUrl.match(/\/attachment\/content\/(\d+)/i);
  if (!match) {
    return contentUrl;
  }
  const attachmentId = match[1];
  const encodedFilename = encodeURIComponent(filename).replace(/%20/g, '+');
  return `${JIRA_BASE_URL}/secure/attachment/${attachmentId}/${encodedFilename}`;
}

function buildProxyAttachmentUrl(contentUrl: string, filename: string): string {
  const attachmentId = extractAttachmentId(contentUrl);
  if (!attachmentId) {
    return buildBrowserAttachmentUrl(contentUrl, filename);
  }

  const encodedFilename = encodeURIComponent(filename).replace(/%20/g, '+');
  return `${BACKEND_PUBLIC_URL}/api/signoff/jira-attachment/${attachmentId}/${encodedFilename}`;
}

function getAuthHeader(): string {
  const credentials = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64');
  return `Basic ${credentials}`;
}

async function jiraFetch(endpoint: string): Promise<unknown> {
  const response = await fetch(`${JIRA_BASE_URL}/rest/api/3/${endpoint}`, {
    headers: {
      'Authorization': getAuthHeader(),
      'Accept': 'application/json',
      'Content-Type': 'application/json',
    },
  });

  if (!response.ok) {
    throw new Error(`Jira API error: ${response.status} ${response.statusText}`);
  }

  return response.json();
}

async function jiraFetchAgile(endpoint: string): Promise<unknown> {
  const response = await fetch(`${JIRA_BASE_URL}/rest/agile/1.0/${endpoint}`, {
    headers: {
      'Authorization': getAuthHeader(),
      'Accept': 'application/json',
      'Content-Type': 'application/json',
    },
  });

  if (!response.ok) {
    throw new Error(`Jira Agile API error: ${response.status} ${response.statusText}`);
  }

  return response.json();
}

function parseSprintNameFromRawSprintValue(value: unknown): string | null {
  if (!value) {
    return null;
  }

  if (typeof value === 'string') {
    // Handle format like: "com.atlassian.greenhopper.service.sprint.Sprint@abc123[id=1234,name=Sprint Name,state=ACTIVE,...]"
    // or "name=Sprint Name,id=1234,..." format
    let match = value.match(/name=([^,\]]+)/i);
    if (match?.[1]) {
      return match[1].trim();
    }
    
    // Try extracting between quotes
    match = value.match(/name[="]+([^"']+)['"]/i);
    if (match?.[1]) {
      return match[1].trim();
    }
    
    // If string looks like a sprint name directly, return it
    if (value.trim() && !value.includes('=')) {
      return value.trim();
    }
    
    return null;
  }

  if (Array.isArray(value)) {
    const withName = value
      .map((item) => {
        if (item && typeof item === 'object' && 'name' in (item as Record<string, unknown>)) {
          return ((item as Record<string, unknown>).name as string) || '';
        }
        return parseSprintNameFromRawSprintValue(item) || '';
      })
      .filter(Boolean);

    if (withName.length > 0) {
      // Return the most recent/last sprint
      return withName[withName.length - 1];
    }

    return null;
  }

  if (typeof value === 'object') {
    const asObject = value as Record<string, unknown>;
    // Try common property names
    const possibleKeys = ['name', 'sprintName', 'sprint_name', 'displayName', 'display_name'];
    for (const key of possibleKeys) {
      if (typeof asObject[key] === 'string' && (asObject[key] as string).trim()) {
        return (asObject[key] as string).trim();
      }
    }
  }

  return null;
}

function extractSprintName(fields: Record<string, unknown>, names?: Record<string, string>): string {
  // Check explicit common sprint field IDs first
  const explicitCandidates: unknown[] = [
    fields.sprint,
    fields.customfield_10000,
    fields.customfield_10020,
    fields.customfield_10021,
    fields.customfield_10104,
    fields.customfield_10106,
    fields.customfield_10124,
  ];
  
  for (const candidate of explicitCandidates) {
    const name = parseSprintNameFromRawSprintValue(candidate);
    if (name) {
      console.log(`[Jira] Found sprint name from explicit field: ${name}`);
      return name;
    }
  }

  // Search through all fields using names mapping for "sprint" keyword
  if (names) {
    for (const [fieldId, displayName] of Object.entries(names)) {
      if (!displayName || !displayName.toLowerCase().includes('sprint')) {
        continue;
      }

      const name = parseSprintNameFromRawSprintValue(fields[fieldId]);
      if (name) {
        console.log(`[Jira] Found sprint name from field ${fieldId} (${displayName}): ${name}`);
        return name;
      }
    }
  }

  // Last resort: search all fields for anything that looks like a sprint
  for (const [fieldId, fieldValue] of Object.entries(fields)) {
    if (fieldValue === null || fieldValue === undefined) continue;
    
    // Check if field name or value hints at sprint
    const fieldIdLower = fieldId.toLowerCase();
    const fieldNameHint = names?.[fieldId]?.toLowerCase() || '';
    
    if (fieldIdLower.includes('sprint') || fieldNameHint.includes('sprint')) {
      const name = parseSprintNameFromRawSprintValue(fieldValue);
      if (name) {
        console.log(`[Jira] Found sprint name from fallback field ${fieldId}: ${name}`);
        return name;
      }
    }
  }

  console.warn(`[Jira] Could not extract sprint name for any field`);
  return 'Unknown Sprint';
}

async function fetchSprintNameFromAgileApi(storyKey: string): Promise<string | null> {
  try {
    const agileIssue = await jiraFetchAgile(`issue/${storyKey}`) as Record<string, unknown>;
    const fields = (agileIssue.fields || {}) as Record<string, unknown>;

    const agileCandidates: unknown[] = [
      fields.sprint,
      fields.closedSprints,
      fields.customfield_10000,
      fields.customfield_10020,
      fields.customfield_10021,
      fields.customfield_10104,
      fields.customfield_10106,
      fields.customfield_10124,
    ];

    for (const candidate of agileCandidates) {
      const sprintName = parseSprintNameFromRawSprintValue(candidate);
      if (sprintName) {
        console.log(`[Jira] Found sprint name from Agile API for ${storyKey}: ${sprintName}`);
        return sprintName;
      }
    }

    return null;
  } catch (error) {
    console.warn(`[Jira] Agile API sprint fallback failed for ${storyKey}:`, (error as Error).message);
    return null;
  }
}

export async function fetchStoryDetails(storyKey: string): Promise<JiraStoryData> {
  // Request common sprint field IDs. In many Jira Cloud instances sprint is customfield_10000.
  const sprintFields = ['sprint', 'customfield_10000', 'customfield_10020', 'customfield_10021', 'customfield_10104', 'customfield_10106', 'customfield_10124'].join(',');
  const issue = await jiraFetch(`issue/${storyKey}?expand=names&fields=summary,description,${sprintFields},project,status,assignee,attachment,issuelinks`) as Record<string, unknown>;
  const fields = issue.fields as Record<string, unknown>;
  const names = (issue.names || {}) as Record<string, string>;

  let sprintName = extractSprintName(fields, names);
  if (!sprintName || sprintName === 'Unknown Sprint') {
    const agileSprintName = await fetchSprintNameFromAgileApi(storyKey);
    if (agileSprintName) {
      sprintName = agileSprintName;
    }
  }

  // Get project info
  const project = fields.project as Record<string, unknown>;

  // Get attachments
  const attachments = (fields.attachment as Array<Record<string, unknown>> || []).map((att) => ({
    filename: att.filename as string,
    url: buildProxyAttachmentUrl(att.content as string, att.filename as string),
  }));

  // Get linked test cases (link type "tests" or "is tested by")
  // Also get linked defects (link type "is blocked by", "blocks", "defect", etc.)
  const issueLinks = (fields.issuelinks as Array<Record<string, unknown>>) || [];
  const linkedTestCases: LinkedTestCase[] = [];
  const linkedDefectsFromLinks: JiraDefect[] = [];

  for (const link of issueLinks) {
    const linkType = link.type as Record<string, unknown>;
    const linkName = (linkType?.name as string || '').toLowerCase();
    const inward = (linkType?.inward as string || '').toLowerCase();
    const outward = (linkType?.outward as string || '').toLowerCase();

    // Check if this is a test link (various naming conventions)
    const isTestLink = linkName.includes('test') || inward.includes('test') || outward.includes('test');

    // Check if this is a defect/blocker link
    const isDefectLink = linkName.includes('block') || inward.includes('block') || outward.includes('block')
      || linkName.includes('defect') || linkName.includes('bug') || linkName.includes('caused')
      || linkName.includes('depend') || inward.includes('depend') || outward.includes('depend')
      || linkName.includes('imped') || inward.includes('imped') || outward.includes('imped');

    if (isTestLink) {
      // The linked issue can be either inwardIssue or outwardIssue
      const linkedIssue = (link.inwardIssue || link.outwardIssue) as Record<string, unknown> | undefined;
      if (linkedIssue) {
        const linkedFields = linkedIssue.fields as Record<string, unknown>;
        const linkedStatus = linkedFields?.status as Record<string, unknown>;
        linkedTestCases.push({
          key: linkedIssue.key as string,
          summary: linkedFields?.summary as string || '',
          status: linkedStatus?.name as string || 'Unknown',
        });
      }
    } else {
      const linkedIssue = (link.inwardIssue || link.outwardIssue) as Record<string, unknown> | undefined;
      if (linkedIssue) {
        const linkedFields = linkedIssue.fields as Record<string, unknown>;
        const linkedStatus = linkedFields?.status as Record<string, unknown>;
        const linkedPriority = linkedFields?.priority as Record<string, unknown>;
        const linkedIssueType = linkedFields?.issuetype as Record<string, unknown>;
        const linkedIssueTypeName = (linkedIssueType?.name as string) || '';
        const isDefectByType = isDefectIssueType(linkedIssueTypeName);

        if (isDefectLink || isDefectByType) {
          linkedDefectsFromLinks.push({
            key: linkedIssue.key as string,
            summary: linkedFields?.summary as string || '',
            priority: linkedPriority?.name as string || 'Medium',
            status: linkedStatus?.name as string || 'Open',
            severity: linkedPriority?.name as string || 'Medium',
          });
        }
      }
    }
  }

  console.log(`[Jira] Found ${linkedTestCases.length} linked test cases for ${storyKey}`);
  console.log(`[Jira] Found ${linkedDefectsFromLinks.length} linked defects from issue links for ${storyKey}`);

  return {
    key: (issue.key as string),
    summary: fields.summary as string,
    description: fields.description as string || '',
    projectName: project.name as string,
    projectKey: project.key as string,
    sprintName,
    status: (fields.status as Record<string, unknown>).name as string,
    assignee: (fields.assignee as Record<string, unknown>)?.displayName as string || 'Unassigned',
    attachments,
    linkedDefects: linkedDefectsFromLinks,
    linkedTestCases,
  };
}

export async function fetchDefectsForStory(storyKey: string): Promise<JiraDefect[]> {
  // Search all linked issues, then classify defects by issue type name.
  // This works across projects that use custom defect type names.
  const jql = encodeURIComponent(`issue in linkedIssues("${storyKey}")`);
  const result = await jiraFetch(`search?jql=${jql}&fields=summary,priority,status,issuetype,customfield_10070`) as Record<string, unknown>;
  const issues = (result.issues as Array<Record<string, unknown>>) || [];

  return issues
    .filter((issue) => {
      const fields = issue.fields as Record<string, unknown>;
      const issueType = fields.issuetype as Record<string, unknown>;
      const issueTypeName = (issueType?.name as string) || '';
      return isDefectIssueType(issueTypeName);
    })
    .map((issue) => {
      const fields = issue.fields as Record<string, unknown>;
      const priority = fields.priority as Record<string, unknown>;
      const status = fields.status as Record<string, unknown>;

      return {
        key: issue.key as string,
        summary: fields.summary as string,
        priority: priority?.name as string || 'Medium',
        status: status?.name as string || 'Open',
        severity: (fields.customfield_10070 as Record<string, unknown>)?.value as string || priority?.name as string || 'Medium',
      };
    });
}

export function buildDefectMatrix(defects: JiraDefect[]): DefectMatrix {
  const matrix: DefectMatrix = {
    critical: { blocked: 0, closed: 0 },
    major: { blocked: 0, closed: 0 },
    medium: { blocked: 0, closed: 0 },
    minor: { blocked: 0, closed: 0 },
    trivial: { blocked: 0, closed: 0 },
  };

  for (const defect of defects) {
    const severity = defect.severity.toLowerCase();
    const status = defect.status.toLowerCase();

    let severityKey: keyof DefectMatrix = 'medium';
    if (severity.includes('critical')) severityKey = 'critical';
    else if (severity.includes('major') || severity.includes('high')) severityKey = 'major';
    else if (severity.includes('medium')) severityKey = 'medium';
    else if (severity.includes('minor') || severity.includes('low')) severityKey = 'minor';
    else if (severity.includes('trivial')) severityKey = 'trivial';

    if (
      status.includes('closed')
      || status.includes('done')
      || status.includes('resolved')
      || status.includes('complete')
      || status.includes('completed')
      || status.includes('fixed')
    ) {
      matrix[severityKey].closed++;
    } else if (status.includes('open') || status.includes('blocked') || status.includes('in progress') || status.includes('to do')) {
      matrix[severityKey].blocked++;
    } else {
      // Any other status counts as open/blocked
      matrix[severityKey].blocked++;
    }
  }

  return matrix;
}

export async function fetchAllDataForSignoff(storyKeyOrUrl: string) {
  // Extract story key from URL if needed
  const storyKey = extractStoryKey(storyKeyOrUrl);

  const storyData = await fetchStoryDetails(storyKey);

  // Defect fetch via JQL is non-fatal — continue even if it fails
  let defectsFromJql: JiraDefect[] = [];
  try {
    defectsFromJql = await fetchDefectsForStory(storyKey);
  } catch (err) {
    console.warn(`[Jira] Could not fetch defects via JQL for ${storyKey}:`, (err as Error).message);
  }

  // Merge defects from issue links + JQL search (deduplicate by key)
  const allDefectsMap = new Map<string, JiraDefect>();
  for (const d of storyData.linkedDefects) {
    allDefectsMap.set(d.key, d);
  }
  for (const d of defectsFromJql) {
    allDefectsMap.set(d.key, d);
  }
  const defects = Array.from(allDefectsMap.values());
  console.log(`[Jira] Total defects for ${storyKey}: ${defects.length} (from links: ${storyData.linkedDefects.length}, from JQL: ${defectsFromJql.length})`);

  const defectMatrix = buildDefectMatrix(defects);

  // Build in-scope items and project description from linked test cases
  // In Scope = test case summaries (what was tested) - matches how manual docs are filled
  // Remove TC### prefix (e.g. "TC001_Validate..." -> "Validate...")
  const cleanSummary = (s: string) => s.replace(/^TC\d+[_\s-]+/i, '');
  const inScopeItems = storyData.linkedTestCases.length > 0
    ? storyData.linkedTestCases.map(tc => cleanSummary(tc.summary)).join('\n')
    : '';

  // Project Description = same as in scope items (test names describing what was validated)
  const projectDescription = storyData.linkedTestCases.length > 0
    ? storyData.linkedTestCases.map(tc => cleanSummary(tc.summary)).join('\n')
    : '';

  // Test case summary for reference
  const testCaseSummary = storyData.linkedTestCases.length > 0
    ? `${storyData.linkedTestCases.length} test cases executed. Passed: ${storyData.linkedTestCases.filter(tc => tc.status.toLowerCase() === 'closed' || tc.status.toLowerCase() === 'done').length}.`
    : '';

  // Test evidences from attachments
  const testEvidences = storyData.attachments.length > 0
    ? storyData.attachments.map(a => a.filename).join(', ')
    : '';

  // Defect summary text listing all defects
  const defectSummary = defects.length > 0
    ? defects.map(d => `${d.key} - ${d.summary} [${d.priority}] (${d.status})`).join('\n')
    : 'NA';

  return {
    ...storyData,
    linkedDefects: defects,
    defectMatrix,
    inScopeItems,
    projectDescription,
    testCaseSummary,
    testEvidences,
    defectSummary,
  };
}

export function extractStoryKey(input: string): string {
  // Handle full URL: https://company.atlassian.net/browse/PRJ-123
  const urlMatch = input.match(/browse\/([A-Z]+-\d+)/);
  if (urlMatch) return urlMatch[1];

  // Handle direct key: PRJ-123
  const keyMatch = input.match(/^[A-Z]+-\d+$/);
  if (keyMatch) return keyMatch[0];

  // Handle URL with selected issue: /browse/PRJ-123?...
  const paramMatch = input.match(/([A-Z]+-\d+)/);
  if (paramMatch) return paramMatch[1];

  throw new Error(`Invalid Jira story key or URL: ${input}`);
}
