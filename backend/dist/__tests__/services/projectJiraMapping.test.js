"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const projectJiraMapping_1 = require("../../services/projectJiraMapping");
describe('projectJiraMapping', () => {
    it('resolves keys from static mapping and custom config keys', () => {
        const keys = (0, projectJiraMapping_1.resolveAllowedJiraKeys)('prj01248', ' custom1, custom2 ,CME');
        expect(keys).toEqual(expect.arrayContaining(['CME', 'EDS', 'EDENCORE', 'CUSTOM1', 'CUSTOM2']));
    });
    it('returns true for any key when allowed list is empty', () => {
        expect((0, projectJiraMapping_1.isJiraProjectKeyAllowed)('ANY', [])).toBe(true);
    });
    it('checks key membership case-insensitively', () => {
        const allowed = ['QASEG', 'QADAF'];
        expect((0, projectJiraMapping_1.isJiraProjectKeyAllowed)('qaseg', allowed)).toBe(true);
        expect((0, projectJiraMapping_1.isJiraProjectKeyAllowed)('abc', allowed)).toBe(false);
    });
});
