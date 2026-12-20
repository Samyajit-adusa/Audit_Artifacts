"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.generateSignOffDocument = generateSignOffDocument;
exports.getOutputDir = getOutputDir;
exports.invalidateTemplateCache = invalidateTemplateCache;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const pizzip_1 = __importDefault(require("pizzip"));
const docxtemplater_1 = __importDefault(require("docxtemplater"));
const uuid_1 = require("uuid");
const logger_1 = require("./logger");
const sharePointTemplateService_1 = require("./sharePointTemplateService");
const OUTPUT_DIR = path_1.default.resolve(process.cwd(), '..', 'generated-signoffs');
let cachedTemplatePath = null;
async function getTemplatePath() {
    if (cachedTemplatePath) {
        return cachedTemplatePath;
    }
    const { path: templatePath, source } = await (0, sharePointTemplateService_1.loadTemplateFromSharePoint)({
        fallbackToLocal: true,
    });
    logger_1.logger.info('[Document] Using template for sign-off generation', {
        source,
        templatePath,
    });
    cachedTemplatePath = templatePath;
    return templatePath;
}
function formatApplications(apps = []) {
    const cleaned = apps.map((value) => value.trim()).filter(Boolean);
    if (cleaned.length === 0) {
        return 'NA';
    }
    return cleaned.map((value) => `• ${value}`).join('\n');
}
function formatDeliverables(deliverables = []) {
    const cleaned = deliverables.map((value) => value.trim()).filter(Boolean);
    if (cleaned.length === 0) {
        return 'NA';
    }
    return cleaned.join('\n');
}
function normalizeApplicationsParagraphListStyle(docZip, apps = []) {
    const firstApp = apps.map((value) => value.trim()).filter(Boolean)[0];
    if (!firstApp) {
        return 0;
    }
    let docXml = docZip.file('word/document.xml')?.asText() || '';
    const marker = `• ${firstApp}`;
    let affectedParagraphs = 0;
    docXml = docXml.replace(/<w:p[\s\S]*?<\/w:p>/g, (paragraphXml) => {
        if (!paragraphXml.includes(marker)) {
            return paragraphXml;
        }
        affectedParagraphs += 1;
        // Remove Word auto list style for applications paragraph so manual bullets render consistently per line.
        let updated = paragraphXml.replace(/<w:pStyle w:val="ListParagraph"\/>/g, '');
        updated = updated.replace(/<w:numPr>[\s\S]*?<\/w:numPr>/g, '');
        return updated;
    });
    docZip.file('word/document.xml', docXml);
    return affectedParagraphs;
}
function appendRiskAssessmentParagraph(docZip, riskSummary) {
    if (!riskSummary.trim()) {
        return false;
    }
    const bodyClosingTag = '</w:body>';
    let docXml = docZip.file('word/document.xml')?.asText() || '';
    if (!docXml.includes(bodyClosingTag)) {
        return false;
    }
    const riskParagraph = `<w:p>` +
        `<w:pPr><w:spacing w:before="160" w:after="80"/></w:pPr>` +
        `<w:r><w:rPr><w:b/></w:rPr><w:t>Risk Assessment:</w:t></w:r>` +
        `<w:r><w:t xml:space="preserve"> ${sanitizeXml(riskSummary)}</w:t></w:r>` +
        `</w:p>`;
    docXml = docXml.replace(bodyClosingTag, `${riskParagraph}${bodyClosingTag}`);
    docZip.file('word/document.xml', docXml);
    return true;
}
function compactLargeEmptyRows(docZip) {
    let docXml = docZip.file('word/document.xml')?.asText() || '';
    let compactedRows = 0;
    docXml = docXml.replace(/<w:tr[\s\S]*?<\/w:tr>/g, (rowXml) => {
        if (rowXml.includes('<w:ffData') || rowXml.includes('<w:drawing') || rowXml.includes('<w:object')) {
            return rowXml;
        }
        const textValues = Array.from(rowXml.matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)).map((m) => m[1] || '');
        const rowText = textValues.join('').replace(/\s|&nbsp;/g, '');
        if (rowText.length > 0) {
            return rowXml;
        }
        compactedRows += 1;
        let compacted = rowXml;
        // Collapse repeated empty paragraphs in the row to a single minimal paragraph per cell.
        compacted = compacted.replace(/<w:tc[\s\S]*?<\/w:tc>/g, (cellXml) => {
            const hasText = /<w:t(?: [^>]*)?>[^<\s][\s\S]*?<\/w:t>/g.test(cellXml);
            if (hasText || cellXml.includes('<w:ffData') || cellXml.includes('<w:drawing') || cellXml.includes('<w:object')) {
                return cellXml;
            }
            const minimalParagraph = '<w:p><w:r><w:t xml:space="preserve"></w:t></w:r></w:p>';
            return cellXml.replace(/<w:p[\s\S]*?<\/w:p>/g, minimalParagraph);
        });
        // Rows that are effectively empty should always have a compact height.
        if (/<w:trHeight[^>]*\/>/g.test(compacted)) {
            compacted = compacted.replace(/<w:trHeight[^>]*\/>/g, '<w:trHeight w:val="80" w:hRule="atLeast"/>');
        }
        else if (compacted.includes('<w:trPr>')) {
            compacted = compacted.replace('<w:trPr>', '<w:trPr><w:trHeight w:val="80" w:hRule="atLeast"/>');
        }
        else {
            compacted = compacted.replace(/<w:tr([^>]*)>/, '<w:tr$1><w:trPr><w:trHeight w:val="80" w:hRule="atLeast"/></w:trPr>');
        }
        return compacted;
    });
    docZip.file('word/document.xml', docXml);
    return compactedRows;
}
function removeEmptyListParagraphs(docZip) {
    let docXml = docZip.file('word/document.xml')?.asText() || '';
    let removedParagraphs = 0;
    // Remove only paragraphs that are list-style and contain no text.
    docXml = docXml.replace(/<w:p[\s\S]*?<\/w:p>/g, (paragraphXml) => {
        if (!paragraphXml.includes('<w:pStyle w:val="ListParagraph"/>')) {
            return paragraphXml;
        }
        const textValues = Array.from(paragraphXml.matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)).map((m) => m[1] || '');
        const content = textValues.join('').replace(/\s|&nbsp;/g, '');
        if (content.length === 0) {
            removedParagraphs += 1;
            return '';
        }
        return paragraphXml;
    });
    docZip.file('word/document.xml', docXml);
    return removedParagraphs;
}
function removeGreenInstructionParagraphs(docZip) {
    let docXml = docZip.file('word/document.xml')?.asText() || '';
    let removedParagraphs = 0;
    // Matches green AND blue/teal instruction text colors used in this template family.
    const instructionColorPattern = /w:color w:val="(?:00B050|70AD47|A9D08E|92D050|548235|548DD4)"/i;
    const stripColor = /<w:color w:val="(?:00B050|70AD47|A9D08E|92D050|548235|548DD4)"[^>]*\/>/gi;
    // After rendering, strip instruction colors from all paragraphs.
    // Paragraphs that become empty after stripping were pure instructions — remove them.
    docXml = docXml.replace(/<w:p[ >][\s\S]*?<\/w:p>/g, (paragraphXml) => {
        if (!instructionColorPattern.test(paragraphXml)) {
            return paragraphXml;
        }
        const strippedXml = paragraphXml.replace(stripColor, '');
        const textValues = Array.from(strippedXml.matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)).map((m) => m[1] || '');
        const paragraphText = textValues.join('').trim();
        if (paragraphText.length === 0) {
            removedParagraphs += 1;
            return '';
        }
        return strippedXml;
    });
    docZip.file('word/document.xml', docXml);
    return removedParagraphs;
}
// ─── Template Adaptation ────────────────────────────────────────────────────
// The SharePoint master template uses <angle-bracket> instruction hints in green
// and empty cells next to field labels instead of {docxtemplater} placeholders.
// These helpers read the template's structure and inject {placeholder} tags so
// docxtemplater can fill them with real data at render time.
function getCellText(cellXml) {
    return Array.from(cellXml.matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g))
        .map((m) => m[1] || '')
        .join('')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .trim();
}
function injectPlaceholderIntoCell(cellXml, placeholder) {
    // Replace content of first <w:t> run in the cell with the placeholder.
    let injected = false;
    const result = cellXml.replace(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g, (match) => {
        if (!injected) {
            injected = true;
            return `<w:t>${placeholder}</w:t>`;
        }
        return '<w:t></w:t>';
    });
    if (injected)
        return result;
    // Cell has no <w:t> at all — append a minimal paragraph.
    return cellXml.replace(/<\/w:tc>$/, `<w:p><w:r><w:t>${placeholder}</w:t></w:r></w:p></w:tc>`);
}
function removePreRenderGreenInstructions(zip) {
    let docXml = zip.file('word/document.xml')?.asText() || '';
    let removedCount = 0;
    // Matches explicit green AND blue/teal instruction colors used in this template family.
    const GREEN_COLOR = /w:color w:val="(?:00B050|70AD47|A9D08E|92D050|548235|548DD4)"/i;
    const STRIP_GREEN = /<w:color w:val="(?:00B050|70AD47|A9D08E|92D050|548235|548DD4)"[^>]*\/>/gi;
    // ── Step 1: Convert green angle-bracket instruction paragraphs to {placeholders} ──
    // Each entry maps a text pattern found in green paragraphs to the {field_name}
    // that docxtemplater should fill. Empty placeholder → remove the paragraph.
    const greenToPlaceholder = [
        { match: /mention purpose of this document/i, placeholder: '{project_description}' },
        { match: /List the deliverable completed/i, placeholder: '{deliverables}' },
        { match: /List the items which were in scope/i, placeholder: '{in_scope}' },
        { match: /List the items which were out of scope/i, placeholder: '{out_of_scope}' },
        { match: /List out any outstanding issues/i, placeholder: '{outstanding_issues}' },
        { match: /List comments associated to the project/i, placeholder: '{additional_comments}' },
        { match: /list the exit criteria evaluation/i, placeholder: '{exit_criteria}' },
        { match: /List the name.*who prepared this document/i, placeholder: '{prepared_by}' },
        { match: /Attach the final execution report/i, placeholder: '{execution_report}' },
        { match: /Attach the final defect summary/i, placeholder: '{defect_summary}' },
        { match: /List the final defect status/i, placeholder: '' },
        { match: /Project ID Project Name/i, placeholder: '{header_title}' },
        { match: /Add link for reference documents/i, placeholder: '' },
        { match: /List stakeholders required for approval/i, placeholder: '' },
        { match: /List the name.*names.*who prepared/i, placeholder: '{prepared_by}' },
    ];
    docXml = docXml.replace(/<w:p[ >][\s\S]*?<\/w:p>/g, (para) => {
        if (!GREEN_COLOR.test(para))
            return para;
        const text = getCellText(para); // decoded text
        for (const entry of greenToPlaceholder) {
            if (entry.match.test(text)) {
                if (!entry.placeholder) {
                    removedCount++;
                    return '';
                }
                // Swap first <w:t> with placeholder, blank the rest, strip green color.
                let first = true;
                return para
                    .replace(STRIP_GREEN, '')
                    .replace(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g, () => {
                    if (first) {
                        first = false;
                        return `<w:t>${entry.placeholder}</w:t>`;
                    }
                    return '<w:t></w:t>';
                });
            }
        }
        // Green paragraph with no known mapping → pure instruction, remove it.
        removedCount++;
        return '';
    });
    // ── Step 2: Inject {placeholders} into empty data cells using row-level scan ──
    // Rows like ["Project Title:", "", "Project PRJ ID:", ""] have empty value cells.
    // Walk every table row, find label cells, inject the right placeholder into the
    // immediately adjacent empty cell.
    const labelMap = {
        'project title:': '{project_title}',
        'project prj id:': '{project_prj_id}',
        'project name/release name': '{release_name}',
        'cycle/sprint name': '{sprint_name}',
        'project description:': '{project_description}',
        'applications/devicesunder test:': '{applications}',
        'applications/devices under test:': '{applications}',
        'applications/devices\nunder test:': '{applications}',
    };
    docXml = docXml.replace(/<w:tr[\s\S]*?<\/w:tr>/g, (rowXml) => {
        // Extract individual <w:tc>…</w:tc> cells from this row.
        const cellMatches = Array.from(rowXml.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g));
        if (cellMatches.length < 2)
            return rowXml;
        let modifiedRow = rowXml;
        for (let i = 0; i < cellMatches.length - 1; i++) {
            const labelCellXml = cellMatches[i][0];
            const labelText = getCellText(labelCellXml).toLowerCase().replace(/\s+/g, ' ');
            const placeholder = labelMap[labelText];
            if (!placeholder)
                continue;
            const valueCellXml = cellMatches[i + 1][0];
            const valueText = getCellText(valueCellXml);
            // Skip if value cell already has content (don't overwrite previously injected data).
            if (valueText.length > 0)
                continue;
            const injectedCell = injectPlaceholderIntoCell(valueCellXml, placeholder);
            // Replace only this exact cell occurrence (use index-based replacement to avoid
            // accidental replacement of an identical cell later in the row).
            const before = modifiedRow.indexOf(valueCellXml);
            if (before !== -1) {
                modifiedRow = modifiedRow.slice(0, before) + injectedCell + modifiedRow.slice(before + valueCellXml.length);
            }
        }
        return modifiedRow;
    });
    // ── Step 3: Inject {placeholders} into Change Control data row ──
    // The Change Control table header row has ["Version","Date","Author(s)","Contributor(s)","Change Description"]
    // and the data row below it has ["1.0","","","",""].
    // Detect the data row by the presence of "1.0" in the first cell directly after the header row.
    let prevRowWasChangeHeader = false;
    docXml = docXml.replace(/<w:tr[ >][\s\S]*?<\/w:tr>/g, (rowXml) => {
        const cellTexts = Array.from(rowXml.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)).map((c) => getCellText(c[0]).toLowerCase());
        if (cellTexts[0] === 'version' && cellTexts[1] === 'date' && cellTexts[2]?.includes('author')) {
            prevRowWasChangeHeader = true;
            return rowXml;
        }
        if (prevRowWasChangeHeader) {
            prevRowWasChangeHeader = false;
            // Map cell index → placeholder to inject (only into empty cells).
            const changeControlMap = [
                { index: 0, placeholder: '{version}' },
                { index: 1, placeholder: '{date}' },
                { index: 2, placeholder: '{author}' },
            ];
            const cellMatches = Array.from(rowXml.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g));
            let modifiedRow = rowXml;
            for (const entry of changeControlMap) {
                const cellXml = cellMatches[entry.index]?.[0];
                if (!cellXml)
                    continue;
                const injectedCell = injectPlaceholderIntoCell(cellXml, entry.placeholder);
                const pos = modifiedRow.indexOf(cellXml);
                if (pos !== -1) {
                    modifiedRow = modifiedRow.slice(0, pos) + injectedCell + modifiedRow.slice(pos + cellXml.length);
                }
            }
            return modifiedRow;
        }
        prevRowWasChangeHeader = false;
        return rowXml;
    });
    zip.file('word/document.xml', docXml);
    return removedCount;
}
function collapseRepeatedBlankParagraphs(docZip) {
    let docXml = docZip.file('word/document.xml')?.asText() || '';
    const blankParagraphPattern = '<w:p><w:r><w:t xml:space="preserve"></w:t></w:r></w:p>';
    const repeatedPattern = new RegExp(`(?:${blankParagraphPattern}){2,}`, 'g');
    const matches = docXml.match(repeatedPattern) || [];
    if (matches.length === 0) {
        return 0;
    }
    docXml = docXml.replace(repeatedPattern, blankParagraphPattern);
    docZip.file('word/document.xml', docXml);
    return matches.length;
}
function sanitizeXml(value) {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}
function extractTemplatePlaceholders(zip) {
    const placeholders = new Set();
    const files = zip.files || {};
    for (const [filePath, fileRef] of Object.entries(files)) {
        if (fileRef?.dir) {
            continue;
        }
        if (!filePath.startsWith('word/') || !filePath.endsWith('.xml')) {
            continue;
        }
        let content = '';
        try {
            content = fileRef.asText();
        }
        catch {
            continue;
        }
        for (const match of content.matchAll(/\{([^{}]+)\}/g)) {
            const key = String(match[1] || '').trim();
            if (key) {
                placeholders.add(key);
            }
        }
    }
    return placeholders;
}
function normalizePlaceholderKey(key) {
    return String(key || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '');
}
function buildAutoValueIndex(source) {
    const index = new Map();
    for (const [key, value] of Object.entries(source)) {
        index.set(key, value);
        index.set(normalizePlaceholderKey(key), value);
    }
    return index;
}
function buildDynamicRenderData(placeholders, baseTemplateData, sourceData) {
    const result = { ...baseTemplateData };
    const baseIndex = buildAutoValueIndex(baseTemplateData);
    const sourceIndex = buildAutoValueIndex(sourceData);
    // Aliases for common naming variants between templates and code keys.
    const aliasMap = {
        signoffresponse: ['signoff_response'],
        signoffstatus: ['signoff_response'],
        projectname: ['project_title', 'projectTitle'],
        projectid: ['project_prj_id', 'projectPrjId'],
        releasename: ['release_name', 'projectReleaseName'],
        sprint: ['sprint_name', 'sprintName'],
        testevidence: ['test_evidences'],
        prepareddate: ['prepared_date', 'preparedDate'],
        preparedby: ['prepared_by', 'preparedBy'],
    };
    const unresolved = [];
    for (const placeholder of placeholders) {
        if (Object.prototype.hasOwnProperty.call(result, placeholder)) {
            continue;
        }
        const normalized = normalizePlaceholderKey(placeholder);
        let resolved = undefined;
        if (baseIndex.has(placeholder)) {
            resolved = baseIndex.get(placeholder);
        }
        else if (baseIndex.has(normalized)) {
            resolved = baseIndex.get(normalized);
        }
        else if (sourceIndex.has(placeholder)) {
            resolved = sourceIndex.get(placeholder);
        }
        else if (sourceIndex.has(normalized)) {
            resolved = sourceIndex.get(normalized);
        }
        else {
            const aliasCandidates = aliasMap[normalized] || [];
            for (const aliasKey of aliasCandidates) {
                if (baseIndex.has(aliasKey)) {
                    resolved = baseIndex.get(aliasKey);
                    break;
                }
                const aliasNormalized = normalizePlaceholderKey(aliasKey);
                if (baseIndex.has(aliasNormalized)) {
                    resolved = baseIndex.get(aliasNormalized);
                    break;
                }
                if (sourceIndex.has(aliasKey)) {
                    resolved = sourceIndex.get(aliasKey);
                    break;
                }
                if (sourceIndex.has(aliasNormalized)) {
                    resolved = sourceIndex.get(aliasNormalized);
                    break;
                }
            }
        }
        if (resolved === undefined) {
            unresolved.push(placeholder);
            result[placeholder] = '';
        }
        else {
            result[placeholder] = resolved;
        }
    }
    if (unresolved.length > 0) {
        logger_1.logger.warn('[Document] Some template placeholders could not be auto-mapped. Rendering them as blank.', {
            count: unresolved.length,
            placeholders: unresolved.slice(0, 20),
        });
    }
    return result;
}
function setLegacyCheckboxStates(docZip, data) {
    let docXml = docZip.file('word/document.xml')?.asText() || '';
    const response = (data.signoffResponse || '').toLowerCase();
    const checkboxStates = [
        !!data.testingPhases?.system,
        !!data.testingPhases?.integration,
        !!data.testingPhases?.security,
        !!data.testingPhases?.functionality,
        !!data.testingPhases?.regression,
        !!data.testingPhases?.ada,
        !!data.testingPhases?.interface,
        !!data.testingPhases?.uat,
        !!data.testingPhases?.performance,
        !!data.testingPhases?.production,
        // signoffResponse may arrive as the short key ('Accepted') OR the full label ('QA Signed off and Accepted')
        response === 'accepted' || (response.includes('signed off') && response.includes('accepted') && !response.includes('provisional')),
        response === 'not accepted' || (response.includes('not accepted')),
        response === 'provisional' || (response.includes('provisional')),
    ];
    let blockIndex = 0;
    docXml = docXml.replace(/<w:ffData>[\s\S]*?<\/w:ffData>/g, (block) => {
        const checked = checkboxStates[blockIndex] ? '1' : '0';
        blockIndex += 1;
        let updatedBlock = block;
        // Update or insert <w:default w:val="..." />
        if (/<w:default w:val="\d" ?\/>/.test(updatedBlock)) {
            updatedBlock = updatedBlock.replace(/<w:default w:val="\d" ?\/>/, `<w:default w:val="${checked}" />`);
        }
        else {
            updatedBlock = updatedBlock.replace(/<w:sizeAuto ?\/>/, `<w:sizeAuto /><w:default w:val="${checked}" />`);
        }
        // Update or INSERT <w:checked w:val="..." /> — this is what Word uses to display the tick.
        if (/<w:checked w:val="\d" ?\/>/.test(updatedBlock)) {
            updatedBlock = updatedBlock.replace(/<w:checked w:val="\d" ?\/>/, `<w:checked w:val="${checked}" />`);
        }
        else {
            // Inject before <w:sizeAuto/> so it appears first inside <w:checkBox>.
            updatedBlock = updatedBlock.replace(/<w:sizeAuto ?\/>/, `<w:checked w:val="${checked}" /><w:sizeAuto />`);
        }
        return updatedBlock;
    });
    docZip.file('word/document.xml', docXml);
}
function preventProjectHeaderRowSplit(docZip) {
    let docXml = docZip.file('word/document.xml')?.asText() || '';
    let affectedRows = 0;
    docXml = docXml.replace(/<w:tr[\s\S]*?<\/w:tr>/g, (rowXml) => {
        const hasProjectHeader = rowXml.includes('Project Title:') && rowXml.includes('Project PRJ ID:');
        if (!hasProjectHeader) {
            return rowXml;
        }
        if (rowXml.includes('<w:cantSplit')) {
            return rowXml;
        }
        affectedRows += 1;
        if (rowXml.includes('<w:trPr>')) {
            return rowXml.replace('<w:trPr>', '<w:trPr><w:cantSplit/>');
        }
        return rowXml.replace(/<w:tr([^>]*)>/, '<w:tr$1><w:trPr><w:cantSplit/></w:trPr>');
    });
    docZip.file('word/document.xml', docXml);
    return affectedRows;
}
function injectHyperlinks(docZip, evidenceTargetPath, evidenceFilename) {
    try {
        // Read the relationships file to find the highest rId
        let relsXml = docZip.file('word/_rels/document.xml.rels')?.asText() || '';
        const relIdMatches = relsXml.match(/Id="rId(\d+)"/g) || [];
        const maxId = Math.max(...relIdMatches.map(m => parseInt(m.match(/\d+/)[0])), 1);
        const newRelId = `rId${maxId + 1}`;
        // Add relationship for the evidence file (absolute file URI is the most reliable in Word)
        const targetUri = `file:///${evidenceTargetPath.replace(/\\/g, '/')}`;
        const relationshipLine = `  <Relationship Id="${newRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${sanitizeXml(targetUri)}" TargetMode="External"/>`;
        relsXml = relsXml.replace('</Relationships>', relationshipLine + '\n</Relationships>');
        // Read document.xml
        let docXml = docZip.file('word/document.xml')?.asText() || '';
        const hyperlinkXml = `<w:hyperlink r:id="${newRelId}"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/><w:u w:val="single"/><w:color w:val="0563C1"/></w:rPr><w:t>${sanitizeXml(evidenceFilename)}</w:t></w:r></w:hyperlink>`;
        if (docXml.includes(evidenceFilename)) {
            // Replace the specific run containing the evidence label with hyperlink XML.
            const textIndex = docXml.indexOf(evidenceFilename);
            const runStartBare = docXml.lastIndexOf('<w:r>', textIndex);
            const runStartWithAttrs = docXml.lastIndexOf('<w:r ', textIndex);
            const runStart = Math.max(runStartBare, runStartWithAttrs);
            const runEnd = docXml.indexOf('</w:r>', textIndex);
            if (runStart !== -1 && runEnd !== -1 && runEnd > runStart) {
                docXml = `${docXml.slice(0, runStart)}${hyperlinkXml}${docXml.slice(runEnd + '</w:r>'.length)}`;
            }
        }
        // Update the files
        docZip.file('word/document.xml', docXml);
        docZip.file('word/_rels/document.xml.rels', relsXml);
        console.log(`[Doc] Hyperlink injected for evidence file: ${evidenceFilename}`);
    }
    catch (error) {
        console.warn('[Doc] Could not inject hyperlinks:', error.message);
    }
}
function injectHyperlinkByLabel(docZip, targetUrl, label) {
    try {
        let relsXml = docZip.file('word/_rels/document.xml.rels')?.asText() || '';
        const relIdMatches = relsXml.match(/Id="rId(\d+)"/g) || [];
        const maxId = Math.max(...relIdMatches.map((m) => parseInt(m.match(/\d+/)[0])), 1);
        const newRelId = `rId${maxId + 1}`;
        const relationshipLine = `  <Relationship Id="${newRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${sanitizeXml(targetUrl)}" TargetMode="External"/>`;
        relsXml = relsXml.replace('</Relationships>', relationshipLine + '\n</Relationships>');
        let docXml = docZip.file('word/document.xml')?.asText() || '';
        const textIndex = docXml.indexOf(label);
        if (textIndex === -1) {
            return;
        }
        const runStartBare = docXml.lastIndexOf('<w:r>', textIndex);
        const runStartWithAttrs = docXml.lastIndexOf('<w:r ', textIndex);
        const runStart = Math.max(runStartBare, runStartWithAttrs);
        const runEnd = docXml.indexOf('</w:r>', textIndex);
        if (runStart !== -1 && runEnd !== -1 && runEnd > runStart) {
            const hyperlinkXml = `<w:hyperlink r:id="${newRelId}"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/><w:u w:val="single"/><w:color w:val="0563C1"/></w:rPr><w:t>${sanitizeXml(label)}</w:t></w:r></w:hyperlink>`;
            docXml = `${docXml.slice(0, runStart)}${hyperlinkXml}${docXml.slice(runEnd + '</w:r>'.length)}`;
            docZip.file('word/document.xml', docXml);
            docZip.file('word/_rels/document.xml.rels', relsXml);
        }
    }
    catch (error) {
        console.warn('[Doc] Could not inject Jira evidence hyperlink:', error.message);
    }
}
async function generateSignOffDocument(data) {
    // Ensure output directory exists
    if (!fs_1.default.existsSync(OUTPUT_DIR)) {
        fs_1.default.mkdirSync(OUTPUT_DIR, { recursive: true });
    }
    // Pre-calculate the filename so we can reference the evidence file properly
    const baseFilename = `SignOff_${(data.projectPrjId || 'doc').replace(/[^a-zA-Z0-9]/g, '_')}_${(data.sprintName || 'sprint').replace(/[^a-zA-Z0-9]/g, '_')}_${(0, uuid_1.v4)().slice(0, 8)}`;
    const evidenceStoredFilename = data.testEvidenceFile
        ? `${baseFilename}_Evidence${path_1.default.extname(data.testEvidenceFile)}`
        : '';
    const evidenceDisplayName = data.testEvidenceFile
        ? path_1.default.basename(data.testEvidenceFile)
        : '';
    // Read template (SharePoint -> cache -> local fallback)
    const templatePath = await getTemplatePath();
    const templateContent = fs_1.default.readFileSync(templatePath);
    const zip = new pizzip_1.default(templateContent);
    // Remove green instruction-only paragraphs before rendering so docxtemplater
    // never sees them. Paragraphs that contain {placeholders} are kept.
    removePreRenderGreenInstructions(zip);
    const doc = new docxtemplater_1.default(zip, {
        paragraphLoop: true,
        linebreaks: true,
        nullGetter() { return ''; },
    });
    // Format data for template
    // Shorten project title to avoid page breaks: keep only PRJ_ID and ProjectName, drop story summary
    const shortProjectTitle = data.projectPrjId && data.projectTitle
        ? data.projectTitle.split(' _ ')[0] + ' _ ' + (data.projectTitle.split(' _ ')[1] || '')
        : data.projectTitle;
    const templateData = {
        header_title: `${shortProjectTitle} _ Test Sign Off v${data.version || '0.1'}`,
        project_title: shortProjectTitle || '',
        project_prj_id: data.projectPrjId || '',
        release_name: data.projectReleaseName || '',
        sprint_name: data.sprintName || '',
        project_description: data.projectDescription || '',
        applications: formatApplications(data.applicationsUnderTest),
        testing_phases_system: data.testingPhases?.system ? '[X]' : '[ ]',
        testing_phases_integration: data.testingPhases?.integration ? '[X]' : '[ ]',
        testing_phases_security: data.testingPhases?.security ? '[X]' : '[ ]',
        testing_phases_functionality: data.testingPhases?.functionality ? '[X]' : '[ ]',
        testing_phases_regression: data.testingPhases?.regression ? '[X]' : '[ ]',
        testing_phases_ada: data.testingPhases?.ada ? '[X]' : '[ ]',
        testing_phases_interface: data.testingPhases?.interface ? '[X]' : '[ ]',
        testing_phases_uat: data.testingPhases?.uat ? '[X]' : '[ ]',
        testing_phases_performance: data.testingPhases?.performance ? '[X]' : '[ ]',
        testing_phases_production: data.testingPhases?.production ? '[X]' : '[ ]',
        deliverables: formatDeliverables(data.deliverablesCompleted || []),
        in_scope: data.inScopeItems || '',
        out_of_scope: data.outOfScopeItems || 'NA',
        signoff_response: data.signoffResponse || '',
        outstanding_issues: data.outstandingIssues || 'NA',
        additional_comments: data.additionalComments || 'NA',
        exit_criteria: data.exitCriteria || [],
        // Defect matrix
        critical_blocked: data.defectMatrix?.critical?.blocked || 0,
        critical_closed: data.defectMatrix?.critical?.closed || 0,
        critical_total: (data.defectMatrix?.critical?.blocked || 0) + (data.defectMatrix?.critical?.closed || 0),
        major_blocked: data.defectMatrix?.major?.blocked || 0,
        major_closed: data.defectMatrix?.major?.closed || 0,
        major_total: (data.defectMatrix?.major?.blocked || 0) + (data.defectMatrix?.major?.closed || 0),
        medium_blocked: data.defectMatrix?.medium?.blocked || 0,
        medium_closed: data.defectMatrix?.medium?.closed || 0,
        medium_total: (data.defectMatrix?.medium?.blocked || 0) + (data.defectMatrix?.medium?.closed || 0),
        minor_blocked: data.defectMatrix?.minor?.blocked || 0,
        minor_closed: data.defectMatrix?.minor?.closed || 0,
        minor_total: (data.defectMatrix?.minor?.blocked || 0) + (data.defectMatrix?.minor?.closed || 0),
        trivial_blocked: data.defectMatrix?.trivial?.blocked || 0,
        trivial_closed: data.defectMatrix?.trivial?.closed || 0,
        trivial_total: (data.defectMatrix?.trivial?.blocked || 0) + (data.defectMatrix?.trivial?.closed || 0),
        total_blocked: data.defectMatrix ? Object.values(data.defectMatrix).reduce((sum, s) => sum + (s?.blocked || 0), 0) : 0,
        total_closed: data.defectMatrix ? Object.values(data.defectMatrix).reduce((sum, s) => sum + (s?.closed || 0), 0) : 0,
        grand_total: data.defectMatrix ? Object.values(data.defectMatrix).reduce((sum, s) => sum + (s?.blocked || 0) + (s?.closed || 0), 0) : 0,
        test_evidences: data.testEvidenceFile ? evidenceDisplayName : (data.testEvidences || ''),
        test_evidence_full_path: data.testEvidenceFile ? evidenceDisplayName : '',
        defect_summary: data.defectSummary || 'NA',
        execution_report: data.executionReportLink || 'Attached',
        prepared_by: data.preparedBy || '',
        prepared_date: data.preparedDate || new Date().toLocaleDateString(),
        story_name: data.storyName || '',
        // Template's "Document Owner" label is bound to {story_owner}.
        story_owner: data.documentOwner || 'NA',
        document_owner: data.documentOwner || '',
        product_owner: data.productOwner || '',
        scrum_master: data.scrumMaster || '',
        version: data.version || '0.1',
        author: data.author || '',
        date: data.date || new Date().toLocaleDateString(),
        checkbox_signoff_accepted: (() => { const r = (data.signoffResponse || '').toLowerCase(); return (r === 'accepted' || (r.includes('accepted') && !r.includes('not accepted') && !r.includes('provisional'))) ? '[X]' : '[ ]'; })(),
        checkbox_signoff_not_accepted: (() => { const r = (data.signoffResponse || '').toLowerCase(); return (r === 'not accepted' || r.includes('not accepted')) ? '[X]' : '[ ]'; })(),
        checkbox_signoff_provisional: (() => { const r = (data.signoffResponse || '').toLowerCase(); return (r === 'provisional' || r.includes('provisional')) ? '[X]' : '[ ]'; })(),
    };
    const templatePlaceholders = extractTemplatePlaceholders(zip);
    const dynamicTemplateData = buildDynamicRenderData(templatePlaceholders, templateData, data);
    doc.render(dynamicTemplateData);
    // Get the zip object after rendering
    const docZip = doc.getZip();
    // Update legacy Word checkboxes that are hardcoded in the template.
    setLegacyCheckboxStates(docZip, data);
    const layoutDiagnostics = {
        normalizedApplicationsParagraphs: 0,
        fixedProjectHeaderRows: 0,
        removedEmptyListParagraphs: 0,
        removedGreenInstructions: 0,
        compactedEmptyRows: 0,
        collapsedRepeatedBlankParagraphs: 0,
        appendedRiskSummary: false,
    };
    // Applications are rendered with explicit bullet chars, so remove template auto-list style for this paragraph.
    layoutDiagnostics.normalizedApplicationsParagraphs = normalizeApplicationsParagraphListStyle(docZip, data.applicationsUnderTest || []);
    // Keep Project Title/PRJ row together. If not enough space, Word moves it to next page.
    layoutDiagnostics.fixedProjectHeaderRows = preventProjectHeaderRowSplit(docZip);
    // Clean up blank bullet placeholders left by the template.
    layoutDiagnostics.removedEmptyListParagraphs = removeEmptyListParagraphs(docZip);
    // Remove green instruction/example text from template that should not appear in final document.
    layoutDiagnostics.removedGreenInstructions = removeGreenInstructionParagraphs(docZip);
    // Compact unusually tall empty rows to avoid large blank blocks in rendered document sections.
    layoutDiagnostics.compactedEmptyRows = compactLargeEmptyRows(docZip);
    // Collapse repeated blank paragraphs introduced by template loops/placeholders.
    layoutDiagnostics.collapsedRepeatedBlankParagraphs = collapseRepeatedBlankParagraphs(docZip);
    // Keep risk details separate from user comments and add a dedicated line in document output.
    layoutDiagnostics.appendedRiskSummary = appendRiskAssessmentParagraph(docZip, data.riskSummary || '');
    console.log('[Doc] Layout compaction diagnostics:', JSON.stringify(layoutDiagnostics));
    // Inject hyperlinks for evidence file if provided.
    if (data.testEvidenceFile && evidenceStoredFilename) {
        const evidenceAbsolutePath = path_1.default.resolve(OUTPUT_DIR, evidenceStoredFilename);
        injectHyperlinks(docZip, evidenceAbsolutePath, evidenceDisplayName);
    }
    // Inject hyperlinks for Jira attachment evidences when provided.
    for (const link of data.testEvidenceLinks || []) {
        if (link?.url && link?.label) {
            injectHyperlinkByLabel(docZip, link.url, link.label);
        }
    }
    // Generate output file
    const outputBuffer = docZip.generate({
        type: 'nodebuffer',
        compression: 'DEFLATE',
    });
    const filename = `${baseFilename}.docx`;
    const outputPath = path_1.default.join(OUTPUT_DIR, filename);
    fs_1.default.writeFileSync(outputPath, outputBuffer);
    // Copy evidence file alongside the generated doc if provided
    if (data.testEvidenceFile && evidenceStoredFilename && fs_1.default.existsSync(data.testEvidenceFile)) {
        const evidenceDest = path_1.default.join(OUTPUT_DIR, evidenceStoredFilename);
        fs_1.default.copyFileSync(data.testEvidenceFile, evidenceDest);
        console.log(`[Doc] Evidence file copied to: ${evidenceDest}`);
    }
    return outputPath;
}
function getOutputDir() {
    return OUTPUT_DIR;
}
function invalidateTemplateCache() {
    cachedTemplatePath = null;
    logger_1.logger.info('[Document] Template cache invalidated');
}
