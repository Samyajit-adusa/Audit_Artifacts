"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.fetchStoryDetails = fetchStoryDetails;
exports.fetchDefectsForStory = fetchDefectsForStory;
exports.buildDefectMatrix = buildDefectMatrix;
exports.fetchAllDataForSignoff = fetchAllDataForSignoff;
exports.extractStoryKey = extractStoryKey;
const dotenv_1 = __importDefault(require("dotenv"));
const path_1 = __importDefault(require("path"));
dotenv_1.default.config({ path: path_1.default.resolve(__dirname, '..', '..', '..', '.env') });
function isDefectIssueType(issueTypeName) {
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
const JIRA_BASE_URL = process.env.JIRA_BASE_URL || '';
const JIRA_EMAIL = process.env.JIRA_EMAIL || '';
const JIRA_API_TOKEN = process.env.JIRA_API_TOKEN || '';
const BACKEND_PUBLIC_URL = process.env.BACKEND_PUBLIC_URL || `http://localhost:${process.env.PORT || '3001'}`;
function extractAttachmentId(contentUrl) {
    const match = contentUrl.match(/\/attachment\/content\/(\d+)/i);
    return match?.[1] || null;
}
function buildBrowserAttachmentUrl(contentUrl, filename) {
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
function buildProxyAttachmentUrl(contentUrl, filename) {
    const attachmentId = extractAttachmentId(contentUrl);
    if (!attachmentId) {
        return buildBrowserAttachmentUrl(contentUrl, filename);
    }
    const encodedFilename = encodeURIComponent(filename).replace(/%20/g, '+');
    return `${BACKEND_PUBLIC_URL}/api/signoff/jira-attachment/${attachmentId}/${encodedFilename}`;
}
function getAuthHeader() {
    const credentials = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64');
    return `Basic ${credentials}`;
}
async function jiraFetch(endpoint) {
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
async function jiraFetchAgile(endpoint) {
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
function parseSprintNameFromRawSprintValue(value) {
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
            if (item && typeof item === 'object' && 'name' in item) {
                return item.name || '';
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
        const asObject = value;
        // Try common property names
        const possibleKeys = ['name', 'sprintName', 'sprint_name', 'displayName', 'display_name'];
        for (const key of possibleKeys) {
            if (typeof asObject[key] === 'string' && asObject[key].trim()) {
                return asObject[key].trim();
            }
        }
    }
    return null;
}
function extractSprintName(fields, names) {
    // Check explicit common sprint field IDs first
    const explicitCandidates = [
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
        if (fieldValue === null || fieldValue === undefined)
            continue;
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
async function fetchSprintNameFromAgileApi(storyKey) {
    try {
        const agileIssue = await jiraFetchAgile(`issue/${storyKey}`);
        const fields = (agileIssue.fields || {});
        const agileCandidates = [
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
    }
    catch (error) {
        console.warn(`[Jira] Agile API sprint fallback failed for ${storyKey}:`, error.message);
        return null;
    }
}
async function fetchStoryDetails(storyKey) {
    // Request common sprint field IDs. In many Jira Cloud instances sprint is customfield_10000.
    const sprintFields = ['sprint', 'customfield_10000', 'customfield_10020', 'customfield_10021', 'customfield_10104', 'customfield_10106', 'customfield_10124'].join(',');
    const issue = await jiraFetch(`issue/${storyKey}?expand=names&fields=summary,description,${sprintFields},project,status,assignee,attachment,issuelinks`);
    const fields = issue.fields;
    const names = (issue.names || {});
    let sprintName = extractSprintName(fields, names);
    if (!sprintName || sprintName === 'Unknown Sprint') {
        const agileSprintName = await fetchSprintNameFromAgileApi(storyKey);
        if (agileSprintName) {
            sprintName = agileSprintName;
        }
    }
    // Get project info
    const project = fields.project;
    // Get attachments
    const attachments = (fields.attachment || []).map((att) => ({
        filename: att.filename,
        url: buildProxyAttachmentUrl(att.content, att.filename),
    }));
    // Get linked test cases (link type "tests" or "is tested by")
    // Also get linked defects (link type "is blocked by", "blocks", "defect", etc.)
    const issueLinks = fields.issuelinks || [];
    const linkedTestCases = [];
    const linkedDefectsFromLinks = [];
    for (const link of issueLinks) {
        const linkType = link.type;
        const linkName = (linkType?.name || '').toLowerCase();
        const inward = (linkType?.inward || '').toLowerCase();
        const outward = (linkType?.outward || '').toLowerCase();
        // Check if this is a test link (various naming conventions)
        const isTestLink = linkName.includes('test') || inward.includes('test') || outward.includes('test');
        // Check if this is a defect/blocker link
        const isDefectLink = linkName.includes('block') || inward.includes('block') || outward.includes('block')
            || linkName.includes('defect') || linkName.includes('bug') || linkName.includes('caused')
            || linkName.includes('depend') || inward.includes('depend') || outward.includes('depend')
            || linkName.includes('imped') || inward.includes('imped') || outward.includes('imped');
        if (isTestLink) {
            // The linked issue can be either inwardIssue or outwardIssue
            const linkedIssue = (link.inwardIssue || link.outwardIssue);
            if (linkedIssue) {
                const linkedFields = linkedIssue.fields;
                const linkedStatus = linkedFields?.status;
                linkedTestCases.push({
                    key: linkedIssue.key,
                    summary: linkedFields?.summary || '',
                    status: linkedStatus?.name || 'Unknown',
                });
            }
        }
        else {
            const linkedIssue = (link.inwardIssue || link.outwardIssue);
            if (linkedIssue) {
                const linkedFields = linkedIssue.fields;
                const linkedStatus = linkedFields?.status;
                const linkedPriority = linkedFields?.priority;
                const linkedIssueType = linkedFields?.issuetype;
                const linkedIssueTypeName = linkedIssueType?.name || '';
                const isDefectByType = isDefectIssueType(linkedIssueTypeName);
                if (isDefectLink || isDefectByType) {
                    linkedDefectsFromLinks.push({
                        key: linkedIssue.key,
                        summary: linkedFields?.summary || '',
                        priority: linkedPriority?.name || 'Medium',
                        status: linkedStatus?.name || 'Open',
                        severity: linkedPriority?.name || 'Medium',
                    });
                }
            }
        }
    }
    console.log(`[Jira] Found ${linkedTestCases.length} linked test cases for ${storyKey}`);
    console.log(`[Jira] Found ${linkedDefectsFromLinks.length} linked defects from issue links for ${storyKey}`);
    return {
        key: issue.key,
        summary: fields.summary,
        description: fields.description || '',
        projectName: project.name,
        projectKey: project.key,
        sprintName,
        status: fields.status.name,
        assignee: fields.assignee?.displayName || 'Unassigned',
        attachments,
        linkedDefects: linkedDefectsFromLinks,
        linkedTestCases,
    };
}
async function fetchDefectsForStory(storyKey) {
    // Search all linked issues, then classify defects by issue type name.
    // This works across projects that use custom defect type names.
    const jql = encodeURIComponent(`issue in linkedIssues("${storyKey}")`);
    const result = await jiraFetch(`search?jql=${jql}&fields=summary,priority,status,issuetype,customfield_10070`);
    const issues = result.issues || [];
    return issues
        .filter((issue) => {
        const fields = issue.fields;
        const issueType = fields.issuetype;
        const issueTypeName = issueType?.name || '';
        return isDefectIssueType(issueTypeName);
    })
        .map((issue) => {
        const fields = issue.fields;
        const priority = fields.priority;
        const status = fields.status;
        return {
            key: issue.key,
            summary: fields.summary,
            priority: priority?.name || 'Medium',
            status: status?.name || 'Open',
            severity: fields.customfield_10070?.value || priority?.name || 'Medium',
        };
    });
}
function buildDefectMatrix(defects) {
    const matrix = {
        critical: { blocked: 0, closed: 0 },
        major: { blocked: 0, closed: 0 },
        medium: { blocked: 0, closed: 0 },
        minor: { blocked: 0, closed: 0 },
        trivial: { blocked: 0, closed: 0 },
    };
    for (const defect of defects) {
        const severity = defect.severity.toLowerCase();
        const status = defect.status.toLowerCase();
        let severityKey = 'medium';
        if (severity.includes('critical'))
            severityKey = 'critical';
        else if (severity.includes('major') || severity.includes('high'))
            severityKey = 'major';
        else if (severity.includes('medium'))
            severityKey = 'medium';
        else if (severity.includes('minor') || severity.includes('low'))
            severityKey = 'minor';
        else if (severity.includes('trivial'))
            severityKey = 'trivial';
        if (status.includes('closed')
            || status.includes('done')
            || status.includes('resolved')
            || status.includes('complete')
            || status.includes('completed')
            || status.includes('fixed')) {
            matrix[severityKey].closed++;
        }
        else if (status.includes('open') || status.includes('blocked') || status.includes('in progress') || status.includes('to do')) {
            matrix[severityKey].blocked++;
        }
        else {
            // Any other status counts as open/blocked
            matrix[severityKey].blocked++;
        }
    }
    return matrix;
}
async function fetchAllDataForSignoff(storyKeyOrUrl) {
    // Extract story key from URL if needed
    const storyKey = extractStoryKey(storyKeyOrUrl);
    const storyData = await fetchStoryDetails(storyKey);
    // Defect fetch via JQL is non-fatal — continue even if it fails
    let defectsFromJql = [];
    try {
        defectsFromJql = await fetchDefectsForStory(storyKey);
    }
    catch (err) {
        console.warn(`[Jira] Could not fetch defects via JQL for ${storyKey}:`, err.message);
    }
    // Merge defects from issue links + JQL search (deduplicate by key)
    const allDefectsMap = new Map();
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
    const cleanSummary = (s) => s.replace(/^TC\d+[_\s-]+/i, '');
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
function extractStoryKey(input) {
    // Handle full URL: https://company.atlassian.net/browse/PRJ-123
    const urlMatch = input.match(/browse\/([A-Z]+-\d+)/);
    if (urlMatch)
        return urlMatch[1];
    // Handle direct key: PRJ-123
    const keyMatch = input.match(/^[A-Z]+-\d+$/);
    if (keyMatch)
        return keyMatch[0];
    // Handle URL with selected issue: /browse/PRJ-123?...
    const paramMatch = input.match(/([A-Z]+-\d+)/);
    if (paramMatch)
        return paramMatch[1];
    throw new Error(`Invalid Jira story key or URL: ${input}`);
}
