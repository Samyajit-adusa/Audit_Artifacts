import { isJiraProjectKeyAllowed, resolveAllowedJiraKeys } from '../../services/projectJiraMapping';

describe('projectJiraMapping', () => {
  it('resolves keys from static mapping and custom config keys', () => {
    const keys = resolveAllowedJiraKeys('prj01248', ' custom1, custom2 ,CME');
    expect(keys).toEqual(expect.arrayContaining(['CME', 'EDS', 'EDENCORE', 'CUSTOM1', 'CUSTOM2']));
  });

  it('returns true for any key when allowed list is empty', () => {
    expect(isJiraProjectKeyAllowed('ANY', [])).toBe(true);
  });

  it('checks key membership case-insensitively', () => {
    const allowed = ['QASEG', 'QADAF'];
    expect(isJiraProjectKeyAllowed('qaseg', allowed)).toBe(true);
    expect(isJiraProjectKeyAllowed('abc', allowed)).toBe(false);
  });
});
