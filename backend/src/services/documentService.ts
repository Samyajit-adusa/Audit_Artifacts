import fs from 'fs';
import path from 'path';
import PizZip from 'pizzip';
import Docxtemplater from 'docxtemplater';
import { v4 as uuidv4 } from 'uuid';
import { logger } from './logger';
import { loadTemplateFromSharePoint } from './sharePointTemplateService';

interface SignOffData {
  projectTitle: string;
  projectPrjId: string;
  projectReleaseName: string;
  sprintName: string;
  projectDescription: string;
  applicationsUnderTest: string[];
  testingPhases: Record<string, boolean>;
  deliverablesCompleted: string[];
  inScopeItems: string;
  outOfScopeItems: string;
  signoffResponse: string;
  outstandingIssues: string;
  additionalComments: string;
  exitCriteria: { component: string; status: string; remarks: string }[];
  defectMatrix: {
    critical: { blocked: number; closed: number };
    major: { blocked: number; closed: number };
    medium: { blocked: number; closed: number };
    minor: { blocked: number; closed: number };
    trivial: { blocked: number; closed: number };
  };
  testEvidences: string;
  testEvidenceLinks?: { label: string; url: string }[];
  testEvidenceFile?: string;
  defectSummary: string;
  executionReportLink: string;
  preparedBy: string;
  preparedDate: string;
  storyName: string;
  storyOwner: string;
  documentOwner?: string;
  productOwner?: string;
  scrumMaster?: string;
  version: string;
  author: string;
  date: string;
  riskSummary?: string;
}

const OUTPUT_DIR = path.resolve(process.cwd(), '..', 'generated-signoffs');
let cachedTemplatePath: string | null = null;

async function getTemplatePath(): Promise<string> {
  if (cachedTemplatePath) {
    return cachedTemplatePath;
  }

  const { path: templatePath, source } = await loadTemplateFromSharePoint({
    fallbackToLocal: true,
  });

  logger.info('[Document] Using template for sign-off generation', {
    source,
    templatePath,
  });

  cachedTemplatePath = templatePath;
  return templatePath;
}

function formatApplications(apps: string[] = []): string {
  const cleaned = apps.map((value) => value.trim()).filter(Boolean);
  if (cleaned.length === 0) {
    return 'NA';
  }
  return cleaned.map((value) => `• ${value}`).join('\n');
}

function formatDeliverables(deliverables: string[] = []): string {
  const cleaned = deliverables.map((value) => value.trim()).filter(Boolean);
  if (cleaned.length === 0) {
    return 'NA';
  }
  return cleaned.join('\n');
}

function normalizeApplicationsParagraphListStyle(docZip: PizZip, apps: string[] = []): number {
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

function appendRiskAssessmentParagraph(docZip: PizZip, riskSummary: string): boolean {
  if (!riskSummary.trim()) {
    return false;
  }

  const bodyClosingTag = '</w:body>';
  let docXml = docZip.file('word/document.xml')?.asText() || '';
  if (!docXml.includes(bodyClosingTag)) {
    return false;
  }

  const riskParagraph =
    `<w:p>` +
    `<w:pPr><w:spacing w:before="160" w:after="80"/></w:pPr>` +
    `<w:r><w:rPr><w:b/></w:rPr><w:t>Risk Assessment:</w:t></w:r>` +
    `<w:r><w:t xml:space="preserve"> ${sanitizeXml(riskSummary)}</w:t></w:r>` +
    `</w:p>`;

  docXml = docXml.replace(bodyClosingTag, `${riskParagraph}${bodyClosingTag}`);
  docZip.file('word/document.xml', docXml);
  return true;
}

function compactLargeEmptyRows(docZip: PizZip): number {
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
    } else if (compacted.includes('<w:trPr>')) {
      compacted = compacted.replace('<w:trPr>', '<w:trPr><w:trHeight w:val="80" w:hRule="atLeast"/>');
    } else {
      compacted = compacted.replace(/<w:tr([^>]*)>/, '<w:tr$1><w:trPr><w:trHeight w:val="80" w:hRule="atLeast"/></w:trPr>');
    }

    return compacted;
  });

  docZip.file('word/document.xml', docXml);
  return compactedRows;
}

function removeEmptyListParagraphs(docZip: PizZip): number {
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

function collapseRepeatedBlankParagraphs(docZip: PizZip): number {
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

function sanitizeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function extractTemplatePlaceholders(zip: PizZip): Set<string> {
  const placeholders = new Set<string>();
  const files = (zip as unknown as { files?: Record<string, { asText: () => string; dir?: boolean }> }).files || {};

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
    } catch {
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

function normalizePlaceholderKey(key: string): string {
  return String(key || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function buildAutoValueIndex(source: Record<string, unknown>): Map<string, unknown> {
  const index = new Map<string, unknown>();

  for (const [key, value] of Object.entries(source)) {
    index.set(key, value);
    index.set(normalizePlaceholderKey(key), value);
  }

  return index;
}

function buildDynamicRenderData(
  placeholders: Set<string>,
  baseTemplateData: Record<string, unknown>,
  sourceData: SignOffData
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...baseTemplateData };
  const baseIndex = buildAutoValueIndex(baseTemplateData);
  const sourceIndex = buildAutoValueIndex(sourceData as unknown as Record<string, unknown>);

  // Aliases for common naming variants between templates and code keys.
  const aliasMap: Record<string, string[]> = {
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

  const unresolved: string[] = [];

  for (const placeholder of placeholders) {
    if (Object.prototype.hasOwnProperty.call(result, placeholder)) {
      continue;
    }

    const normalized = normalizePlaceholderKey(placeholder);
    let resolved: unknown = undefined;

    if (baseIndex.has(placeholder)) {
      resolved = baseIndex.get(placeholder);
    } else if (baseIndex.has(normalized)) {
      resolved = baseIndex.get(normalized);
    } else if (sourceIndex.has(placeholder)) {
      resolved = sourceIndex.get(placeholder);
    } else if (sourceIndex.has(normalized)) {
      resolved = sourceIndex.get(normalized);
    } else {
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
    } else {
      result[placeholder] = resolved;
    }
  }

  if (unresolved.length > 0) {
    logger.warn('[Document] Some template placeholders could not be auto-mapped. Rendering them as blank.', {
      count: unresolved.length,
      placeholders: unresolved.slice(0, 20),
    });
  }

  return result;
}

function setLegacyCheckboxStates(docZip: PizZip, data: SignOffData): void {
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
    response.includes('signed off') && response.includes('accepted') && !response.includes('provisional'),
    response.includes('not accepted'),
    response.includes('provisional'),
  ];

  let blockIndex = 0;
  docXml = docXml.replace(/<w:ffData>[\s\S]*?<\/w:ffData>/g, (block) => {
    const checked = checkboxStates[blockIndex] ? '1' : '0';
    blockIndex += 1;

    let updatedBlock = block;
    if (/<w:default w:val="\d"\/>/.test(updatedBlock)) {
      updatedBlock = updatedBlock.replace(/<w:default w:val="\d"\/>/, `<w:default w:val="${checked}"/>`);
    } else {
      updatedBlock = updatedBlock.replace('<w:sizeAuto/>', `<w:sizeAuto/><w:default w:val="${checked}"/>`);
    }

    if (/<w:checked w:val="\d"\/>/.test(updatedBlock)) {
      updatedBlock = updatedBlock.replace(/<w:checked w:val="\d"\/>/, `<w:checked w:val="${checked}"/>`);
    }

    return updatedBlock;
  });

  docZip.file('word/document.xml', docXml);
}

function preventProjectHeaderRowSplit(docZip: PizZip): number {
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

function injectHyperlinks(docZip: PizZip, evidenceTargetPath: string, evidenceFilename: string): void {
  try {
    // Read the relationships file to find the highest rId
    let relsXml = docZip.file('word/_rels/document.xml.rels')?.asText() || '';
    const relIdMatches = relsXml.match(/Id="rId(\d+)"/g) || [];
    const maxId = Math.max(...relIdMatches.map(m => parseInt(m.match(/\d+/)![0])), 1);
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
  } catch (error) {
    console.warn('[Doc] Could not inject hyperlinks:', (error as Error).message);
  }
}

function injectHyperlinkByLabel(docZip: PizZip, targetUrl: string, label: string): void {
  try {
    let relsXml = docZip.file('word/_rels/document.xml.rels')?.asText() || '';
    const relIdMatches = relsXml.match(/Id="rId(\d+)"/g) || [];
    const maxId = Math.max(...relIdMatches.map((m) => parseInt(m.match(/\d+/)![0])), 1);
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
  } catch (error) {
    console.warn('[Doc] Could not inject Jira evidence hyperlink:', (error as Error).message);
  }
}

export async function generateSignOffDocument(data: SignOffData): Promise<string> {
  // Ensure output directory exists
  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  }

  // Pre-calculate the filename so we can reference the evidence file properly
  const baseFilename = `SignOff_${(data.projectPrjId || 'doc').replace(/[^a-zA-Z0-9]/g, '_')}_${(data.sprintName || 'sprint').replace(/[^a-zA-Z0-9]/g, '_')}_${uuidv4().slice(0, 8)}`;
  const evidenceStoredFilename = data.testEvidenceFile
    ? `${baseFilename}_Evidence${path.extname(data.testEvidenceFile)}`
    : '';
  const evidenceDisplayName = data.testEvidenceFile
    ? path.basename(data.testEvidenceFile)
    : '';

  // Read template (SharePoint -> cache -> local fallback)
  const templatePath = await getTemplatePath();
  const templateContent = fs.readFileSync(templatePath);
  const zip = new PizZip(templateContent);

  const doc = new Docxtemplater(zip, {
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
    testing_phases_system: data.testingPhases?.system ? '☑' : '☐',
    testing_phases_integration: data.testingPhases?.integration ? '☑' : '☐',
    testing_phases_security: data.testingPhases?.security ? '☑' : '☐',
    testing_phases_functionality: data.testingPhases?.functionality ? '☑' : '☐',
    testing_phases_regression: data.testingPhases?.regression ? '☑' : '☐',
    testing_phases_ada: data.testingPhases?.ada ? '☑' : '☐',
    testing_phases_interface: data.testingPhases?.interface ? '☑' : '☐',
    testing_phases_uat: data.testingPhases?.uat ? '☑' : '☐',
    testing_phases_performance: data.testingPhases?.performance ? '☑' : '☐',
    testing_phases_production: data.testingPhases?.production ? '☑' : '☐',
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

  // Compact unusually tall empty rows to avoid large blank blocks in rendered document sections.
  layoutDiagnostics.compactedEmptyRows = compactLargeEmptyRows(docZip);

  // Collapse repeated blank paragraphs introduced by template loops/placeholders.
  layoutDiagnostics.collapsedRepeatedBlankParagraphs = collapseRepeatedBlankParagraphs(docZip);

  // Keep risk details separate from user comments and add a dedicated line in document output.
  layoutDiagnostics.appendedRiskSummary = appendRiskAssessmentParagraph(docZip, data.riskSummary || '');

  console.log('[Doc] Layout compaction diagnostics:', JSON.stringify(layoutDiagnostics));

  // Inject hyperlinks for evidence file if provided.
  if (data.testEvidenceFile && evidenceStoredFilename) {
    const evidenceAbsolutePath = path.resolve(OUTPUT_DIR, evidenceStoredFilename);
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
  const outputPath = path.join(OUTPUT_DIR, filename);
  fs.writeFileSync(outputPath, outputBuffer);

  // Copy evidence file alongside the generated doc if provided
  if (data.testEvidenceFile && evidenceStoredFilename && fs.existsSync(data.testEvidenceFile)) {
    const evidenceDest = path.join(OUTPUT_DIR, evidenceStoredFilename);
    fs.copyFileSync(data.testEvidenceFile, evidenceDest);
    console.log(`[Doc] Evidence file copied to: ${evidenceDest}`);
  }

  return outputPath;
}

export function getOutputDir(): string {
  return OUTPUT_DIR;
}

export function invalidateTemplateCache(): void {
  cachedTemplatePath = null;
  logger.info('[Document] Template cache invalidated');
}
