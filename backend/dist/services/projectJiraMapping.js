"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveAllowedJiraKeys = resolveAllowedJiraKeys;
exports.isJiraProjectKeyAllowed = isJiraProjectKeyAllowed;
const PROJECT_PRJ_TO_JIRA_KEYS = {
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
function normalizeKey(value) {
    return value.trim().toUpperCase();
}
function parseCommaSeparatedKeys(value) {
    if (!value) {
        return [];
    }
    return value
        .split(',')
        .map((item) => normalizeKey(item))
        .filter(Boolean);
}
function resolveAllowedJiraKeys(projectPrjId, projectConfigJiraKey) {
    const allowed = new Set();
    const normalizedPrjId = normalizeKey(projectPrjId);
    for (const key of PROJECT_PRJ_TO_JIRA_KEYS[normalizedPrjId] || []) {
        allowed.add(normalizeKey(key));
    }
    for (const key of parseCommaSeparatedKeys(projectConfigJiraKey)) {
        allowed.add(key);
    }
    return Array.from(allowed);
}
function isJiraProjectKeyAllowed(storyProjectKey, allowedProjectKeys) {
    if (allowedProjectKeys.length === 0) {
        return true;
    }
    return allowedProjectKeys.includes(normalizeKey(storyProjectKey));
}
