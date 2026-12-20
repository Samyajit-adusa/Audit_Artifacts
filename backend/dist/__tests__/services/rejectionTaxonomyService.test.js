"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const rejectionTaxonomyService_1 = require("../../services/rejectionTaxonomyService");
describe('classifyRejectionComments', () => {
    it('returns uncategorized response for empty comments', () => {
        expect((0, rejectionTaxonomyService_1.classifyRejectionComments)('')).toEqual({
            category: 'other',
            severity: 'low',
            tags: ['uncategorized'],
            summary: 'No rejection comments provided',
        });
    });
    it('classifies security risks as high severity', () => {
        const result = (0, rejectionTaxonomyService_1.classifyRejectionComments)('PII access vulnerability in auth module is unresolved.');
        expect(result.category).toBe('security_risk');
        expect(result.severity).toBe('high');
        expect(result.tags).toContain('security');
    });
    it('falls back to other/manual-review when no pattern matches', () => {
        const result = (0, rejectionTaxonomyService_1.classifyRejectionComments)('The review feedback is nuanced and context specific.');
        expect(result.category).toBe('other');
        expect(result.severity).toBe('medium');
        expect(result.tags).toEqual(['manual-review']);
    });
    it('trims summary length to 180 characters', () => {
        const longText = 'a'.repeat(300);
        const result = (0, rejectionTaxonomyService_1.classifyRejectionComments)(longText);
        expect(result.summary.length).toBe(180);
        expect(result.summary.endsWith('...')).toBe(true);
    });
});
