"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.classifyRejectionComments = classifyRejectionComments;
const RULES = [
    {
        category: 'security_risk',
        severity: 'high',
        tags: ['security', 'compliance'],
        patterns: [/security/i, /vulnerab/i, /auth/i, /access/i, /pii/i, /gdpr/i],
    },
    {
        category: 'test_failure',
        severity: 'high',
        tags: ['defect', 'quality'],
        patterns: [/test\s*fail/i, /failed/i, /blocking defect/i, /critical defect/i, /bug/i],
    },
    {
        category: 'data_issue',
        severity: 'medium',
        tags: ['data', 'validation'],
        patterns: [/data/i, /mismatch/i, /incorrect/i, /missing value/i, /null/i],
    },
    {
        category: 'environment_issue',
        severity: 'medium',
        tags: ['environment', 'dependency'],
        patterns: [/environment/i, /deploy/i, /infra/i, /server/i, /service down/i],
    },
    {
        category: 'documentation_issue',
        severity: 'low',
        tags: ['documentation'],
        patterns: [/document/i, /template/i, /evidence/i, /missing attachment/i],
    },
    {
        category: 'requirements_gap',
        severity: 'medium',
        tags: ['requirements', 'scope'],
        patterns: [/requirement/i, /acceptance criteria/i, /scope/i, /not implemented/i],
    },
    {
        category: 'process_gap',
        severity: 'low',
        tags: ['process', 'approval-flow'],
        patterns: [/process/i, /workflow/i, /approval flow/i, /missing signoff/i],
    },
];
function toSummary(text) {
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (normalized.length <= 180) {
        return normalized;
    }
    return `${normalized.slice(0, 177)}...`;
}
function classifyRejectionComments(comments) {
    const text = (comments || '').trim();
    if (!text) {
        return {
            category: 'other',
            severity: 'low',
            tags: ['uncategorized'],
            summary: 'No rejection comments provided',
        };
    }
    let bestRule = null;
    let bestScore = 0;
    for (const rule of RULES) {
        const score = rule.patterns.reduce((sum, pattern) => sum + (pattern.test(text) ? 1 : 0), 0);
        if (score > bestScore) {
            bestScore = score;
            bestRule = rule;
        }
    }
    if (!bestRule || bestScore === 0) {
        return {
            category: 'other',
            severity: 'medium',
            tags: ['manual-review'],
            summary: toSummary(text),
        };
    }
    return {
        category: bestRule.category,
        severity: bestRule.severity,
        tags: bestRule.tags,
        summary: toSummary(text),
    };
}
