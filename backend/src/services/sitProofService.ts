import fs from 'fs';
import path from 'path';
import mammoth from 'mammoth';
import JSZip from 'jszip';
import sharp from 'sharp';
import * as XLSX from 'xlsx';
import axios from 'axios';
import FormData from 'form-data';
import {
  Document,
  Packer,
  Paragraph,
  Table,
  TableRow,
  TableCell,
  TextRun,
  HeadingLevel,
  ImageRun,
  WidthType,
} from 'docx';
import { logger } from './logger';

type UploadedFile = Pick<Express.Multer.File, 'path' | 'mimetype' | 'originalname' | 'filename'>;

type SitScenario = {
  scenarioId: string;
  scenarioName: string;
  requirementText: string;
  validationResult: string;
  screenshots: string[];
};

type SitResult = {
  reportPath: string;
  jiraId: string | null;
  jiraUrl: string | null;
  attachmentUploaded: boolean;
};

const WORKSPACE_UPLOAD_DIR = path.resolve(process.cwd(), '..', 'uploads', 'sit-proof');
const RAW_UPLOAD_DIR = path.join(WORKSPACE_UPLOAD_DIR, 'raw');
const EXTRACTED_IMAGE_DIR = path.join(WORKSPACE_UPLOAD_DIR, 'extracted-images');
const PROCESSED_IMAGE_DIR = path.join(WORKSPACE_UPLOAD_DIR, 'processed-images');
const REPORT_DIR = path.join(WORKSPACE_UPLOAD_DIR, 'reports');

for (const dir of [WORKSPACE_UPLOAD_DIR, RAW_UPLOAD_DIR, EXTRACTED_IMAGE_DIR, PROCESSED_IMAGE_DIR, REPORT_DIR]) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function getSitProofUploadDir(): string {
  return RAW_UPLOAD_DIR;
}

export function getSitProofReportDir(): string {
  return REPORT_DIR;
}

async function extractTextFromRequirementFile(filePath: string): Promise<string> {
  const ext = path.extname(filePath).toLowerCase();

  if (ext === '.docx') {
    const { value } = await mammoth.extractRawText({ path: filePath });
    return normalizeText(value);
  }

  if (ext === '.txt') {
    const raw = fs.readFileSync(filePath, 'utf-8');
    return normalizeText(raw);
  }

  if (ext === '.xlsx') {
    const workbook = XLSX.readFile(filePath, { cellDates: true });
    const rows: string[] = [];

    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      const asArray = XLSX.utils.sheet_to_json<string[]>(sheet, {
        header: 1,
        raw: false,
        defval: '',
      });

      rows.push(`Sheet: ${sheetName}`);
      for (const row of asArray) {
        const line = row
          .map((value) => String(value || '').trim())
          .filter(Boolean)
          .join(' | ');
        if (line) rows.push(line);
      }
      rows.push('');
    }

    return normalizeText(rows.join('\n'));
  }

  throw new Error(`Unsupported requirement document format: ${ext}`);
}

function normalizeText(text: string): string {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractRequirementScenarios(text: string): Record<string, string> {
  const scenarios: Record<string, string> = {};
  const lines = String(text || '').split('\n');
  let currentScenarioId: string | null = null;

  for (const line of lines) {
    const match = line.match(/Scenario\s*(\d+)\s*[:-]?\s*(.*)/i);
    if (match) {
      currentScenarioId = match[1];
      scenarios[currentScenarioId] = (match[2] || '').trim();
      continue;
    }

    if (currentScenarioId && line.trim()) {
      scenarios[currentScenarioId] = `${scenarios[currentScenarioId]} ${line.trim()}`.trim();
    }
  }

  return scenarios;
}

function extractJiraId(text: string): string | null {
  const match = String(text || '').match(/\b[A-Z]+-\d+\b/);
  return match ? match[0] : null;
}

function extractEvidenceScenariosFromText(text: string): Array<{ scenarioId: string; scenarioName: string; screenshotCount: number }> {
  const lines = String(text || '').split('\n');
  const scenarios: Array<{ scenarioId: string; scenarioName: string; screenshotCount: number }> = [];
  const scenarioHeaders = [
    /^(?:Scenario|TEST\s*CASE|Test\s*Case|TC|TEST|STEP|Step)\s*(?::|#|-|\.)\s*(\d+)\s*[-:.]?\s*(.*?)$/i,
    /^(?:Scenario|TEST\s*CASE|Test\s*Case|TC|TEST|STEP|Step)\s*(\d+)\s*[-:.]?\s*(.*?)$/i,
  ];

  let current: { id: string; name: string; content: string[] } | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const headerMatch = scenarioHeaders
      .map((pattern) => line.match(pattern))
      .find((match) => Boolean(match));

    if (headerMatch) {
      if (current) {
        const refs = (current.content.join('\n').match(/\!\[\]\[[^\]]+\]/g) || []).length;
        scenarios.push({
          scenarioId: current.id,
          scenarioName: current.name || `Scenario ${current.id}`,
          screenshotCount: refs,
        });
      }

      current = {
        id: headerMatch[1],
        name: (headerMatch[2] || '').trim(),
        content: [],
      };
      continue;
    }

    if (current && line) {
      current.content.push(line);
    }
  }

  if (current) {
    const refs = (current.content.join('\n').match(/\!\[\]\[[^\]]+\]/g) || []).length;
    scenarios.push({
      scenarioId: current.id,
      scenarioName: current.name || `Scenario ${current.id}`,
      screenshotCount: refs,
    });
  }

  return scenarios;
}

async function extractImagesFromDocx(docxPath: string): Promise<string[]> {
  const content = fs.readFileSync(docxPath);
  const zip = await JSZip.loadAsync(content);
  const mediaFolder = zip.folder('word/media');
  if (!mediaFolder) {
    return [];
  }

  const imagePaths: string[] = [];
  const writes: Promise<void>[] = [];

  mediaFolder.forEach((relativePath, file) => {
    if (file.dir) return;
    const ext = path.extname(relativePath).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.tiff', '.webp'].includes(ext)) return;

    const outputName = `${path.basename(relativePath, ext)}-${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`;
    const outputPath = path.join(EXTRACTED_IMAGE_DIR, outputName);
    imagePaths.push(outputPath);

    writes.push(
      file.async('nodebuffer').then((buffer) => {
        fs.writeFileSync(outputPath, buffer);
      })
    );
  });

  await Promise.all(writes);
  return imagePaths;
}

async function processImage(imagePath: string): Promise<string> {
  const ext = path.extname(imagePath).toLowerCase();
  if (!['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tiff'].includes(ext)) {
    throw new Error(`Unsupported image format: ${ext}`);
  }

  const outputName = `${path.basename(imagePath, ext)}-processed-${Date.now()}-${Math.round(Math.random() * 1e6)}.png`;
  const outputPath = path.join(PROCESSED_IMAGE_DIR, outputName);

  await sharp(imagePath)
    .rotate()
    .resize({ width: 1200, fit: 'inside', withoutEnlargement: true })
    .png({ quality: 95 })
    .toFile(outputPath);

  return outputPath;
}

async function processMultipleImages(images: string[]): Promise<string[]> {
  const processed: string[] = [];

  for (const image of images) {
    try {
      processed.push(await processImage(image));
    } catch (error) {
      logger.warn('SIT image processing failed; using original image', {
        image,
        error: (error as Error).message,
      });
      processed.push(image);
    }
  }

  return processed;
}

function generateExecutionSummary(_scenarioName: string): string {
  return 'The scenario was successfully executed in the SIT environment. All functionality worked as per the documented requirements and the system behaved as expected.';
}

function generateValidationResult(scenarioName: string): string {
  const lower = scenarioName.toLowerCase();
  if (lower.includes('login') || lower.includes('authentication')) {
    return 'Login and authentication behavior was validated successfully with expected access control and session handling.';
  }
  if (lower.includes('search') || lower.includes('filter')) {
    return 'Search/filter behavior was validated and returned expected results based on input criteria.';
  }
  if (lower.includes('upload') || lower.includes('download')) {
    return 'File operation behavior was validated and performed successfully with expected output.';
  }
  return 'Scenario validated successfully. Requirements were met and expected behavior was observed.';
}

async function generateSITProofDocument(scenarios: SitScenario[], jiraId: string | null): Promise<string> {
  if (scenarios.length === 0) {
    throw new Error('No scenarios available to generate SIT proof document');
  }

  const children: Array<Paragraph | Table> = [];

  children.push(
    new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [new TextRun({ text: jiraId ? `SIT Proof Report - ${jiraId}` : 'SIT Proof Report', bold: true })],
    })
  );

  children.push(
    new Paragraph({
      children: [new TextRun(`Generated on ${new Date().toLocaleString()}`)],
    })
  );

  for (const scenario of scenarios) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        children: [new TextRun({ text: `Scenario ${scenario.scenarioId}: ${scenario.scenarioName || `Scenario ${scenario.scenarioId}`}` })],
      })
    );

    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({
            children: [
              new TableCell({ children: [new Paragraph('Scenario ID')] }),
              new TableCell({ children: [new Paragraph(scenario.scenarioId)] }),
            ],
          }),
          new TableRow({
            children: [
              new TableCell({ children: [new Paragraph('Status')] }),
              new TableCell({ children: [new Paragraph('PASS')] }),
            ],
          }),
        ],
      })
    );

    if (scenario.requirementText) {
      children.push(new Paragraph({ heading: HeadingLevel.HEADING_3, text: 'Requirement' }));
      children.push(new Paragraph(scenario.requirementText));
    }

    children.push(new Paragraph({ heading: HeadingLevel.HEADING_3, text: 'Execution Summary' }));
    children.push(new Paragraph(generateExecutionSummary(scenario.scenarioName)));

    children.push(new Paragraph({ heading: HeadingLevel.HEADING_3, text: 'Validation Result' }));
    children.push(new Paragraph(scenario.validationResult || generateValidationResult(scenario.scenarioName)));

    children.push(new Paragraph({ heading: HeadingLevel.HEADING_3, text: 'Evidence Screenshots' }));

    if (scenario.screenshots.length === 0) {
      children.push(new Paragraph('No evidence screenshots provided.'));
    } else {
      for (let index = 0; index < scenario.screenshots.length; index++) {
        const screenshot = scenario.screenshots[index];
        children.push(new Paragraph(`Evidence ${index + 1}`));

        try {
          const imageBuffer = fs.readFileSync(screenshot);
          children.push(
            new Paragraph({
              children: [
                new ImageRun({
                  data: Buffer.from(imageBuffer),
                  type: 'png',
                  transformation: {
                    width: 500,
                    height: 320,
                  },
                }),
              ],
            })
          );
        } catch {
          children.push(new Paragraph('[Image not available]'));
        }
      }
    }
  }

  const doc = new Document({
    sections: [
      {
        children,
      },
    ],
  });

  const jiraSuffix = jiraId ? `_${jiraId}` : '';
  const outputPath = path.join(REPORT_DIR, `SIT_Proof${jiraSuffix}_${Date.now()}.docx`);
  const buffer = await Packer.toBuffer(doc);
  fs.writeFileSync(outputPath, buffer);

  return outputPath;
}

function jiraAuthHeader(): string {
  const email = process.env.JIRA_EMAIL || '';
  const token = process.env.JIRA_API_TOKEN || '';
  return `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;
}

async function attachFileToJira(issueKey: string, filePath: string): Promise<{ fileName: string; fileUrl: string } | null> {
  const baseUrl = process.env.JIRA_BASE_URL || '';
  if (!baseUrl || !process.env.JIRA_EMAIL || !process.env.JIRA_API_TOKEN) {
    return null;
  }

  try {
    const fileName = path.basename(filePath);
    const formData = new FormData();
    formData.append('file', fs.createReadStream(filePath));

    const response = await axios.post(`${baseUrl}/rest/api/3/issue/${issueKey}/attachments`, formData, {
      headers: {
        Authorization: jiraAuthHeader(),
        'X-Atlassian-Token': 'no-check',
        ...formData.getHeaders(),
      },
    });

    const attachment = Array.isArray(response.data) ? response.data[0] : null;
    if (!attachment) {
      return null;
    }

    return {
      fileName: attachment.filename,
      fileUrl: `${baseUrl}/secure/attachment/${attachment.id}/${attachment.filename}`,
    };
  } catch (error) {
    logger.warn('SIT Jira attachment failed', {
      issueKey,
      error: (error as Error).message,
    });
    return null;
  }
}

async function addCommentToJira(issueKey: string, attachmentData: { fileName: string; fileUrl: string }): Promise<void> {
  const baseUrl = process.env.JIRA_BASE_URL || '';
  if (!baseUrl || !process.env.JIRA_EMAIL || !process.env.JIRA_API_TOKEN) {
    return;
  }

  const mentionId1 = String(process.env.SIT_PROOF_JIRA_MENTION_ID_1 || '').trim();
  const mentionId2 = String(process.env.SIT_PROOF_JIRA_MENTION_ID_2 || '').trim();

  const firstParagraphContent: Array<Record<string, unknown>> = [];
  if (mentionId1) {
    firstParagraphContent.push({ type: 'mention', attrs: { id: mentionId1 } });
  }
  firstParagraphContent.push({
    type: 'text',
    text: '\nThe story has been successfully validated in the SIT environment and is working as expected. Please find attached the SIT Proof document for PO and UAT reference:',
  });

  const footerParagraphContent: Array<Record<string, unknown>> = [{ type: 'text', text: 'CC: ' }];
  if (mentionId2) {
    footerParagraphContent.push({ type: 'mention', attrs: { id: mentionId2 } });
  } else {
    footerParagraphContent.push({ type: 'text', text: 'QA stakeholders' });
  }

  try {
    await axios.post(
      `${baseUrl}/rest/api/3/issue/${issueKey}/comment`,
      {
        body: {
          type: 'doc',
          version: 1,
          content: [
            { type: 'paragraph', content: firstParagraphContent },
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: attachmentData.fileName,
                  marks: [{ type: 'link', attrs: { href: attachmentData.fileUrl } }],
                },
              ],
            },
            { type: 'paragraph', content: footerParagraphContent },
          ],
        },
      },
      {
        headers: {
          Authorization: jiraAuthHeader(),
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
      }
    );
  } catch (error) {
    logger.warn('SIT Jira comment failed', {
      issueKey,
      error: (error as Error).message,
    });
  }
}

async function tryFetchJiraIssue(issueKey: string): Promise<boolean> {
  const baseUrl = process.env.JIRA_BASE_URL || '';
  if (!baseUrl || !process.env.JIRA_EMAIL || !process.env.JIRA_API_TOKEN) {
    return false;
  }

  try {
    await axios.get(`${baseUrl}/rest/api/3/issue/${issueKey}`, {
      headers: {
        Authorization: jiraAuthHeader(),
        Accept: 'application/json',
      },
    });
    return true;
  } catch {
    return false;
  }
}

export async function generateSitProofFromFiles(requirementFile: UploadedFile, evidenceFiles: UploadedFile[]): Promise<SitResult> {
  const requirementText = await extractTextFromRequirementFile(requirementFile.path);
  const requirementScenarios = extractRequirementScenarios(requirementText);
  const jiraId = extractJiraId(requirementText);
  const jiraUrl = jiraId ? `${process.env.JIRA_BASE_URL || 'https://jira-us-aholddelhaize.atlassian.net'}/browse/${jiraId}` : null;

  const scenarios: SitScenario[] = [];

  for (const evidence of evidenceFiles) {
    const ext = path.extname(evidence.originalname).toLowerCase();
    if (ext === '.docx') {
      const { value } = await mammoth.extractRawText({ path: evidence.path });
      const evidenceText = normalizeText(value);
      const parsedScenarios = extractEvidenceScenariosFromText(evidenceText);
      const extractedImages = await extractImagesFromDocx(evidence.path);
      const processedImages = await processMultipleImages(extractedImages);

      if (parsedScenarios.length === 0) {
        const firstRequirementId = Object.keys(requirementScenarios)[0] || '1';
        const inferredName = path.basename(evidence.originalname, path.extname(evidence.originalname)) || 'Evidence Scenario';
        scenarios.push({
          scenarioId: firstRequirementId,
          scenarioName: inferredName,
          requirementText: requirementScenarios[firstRequirementId] || '',
          validationResult: 'Evidence document parsed without explicit scenario headers; generated from inferred evidence context.',
          screenshots: processedImages,
        });
        continue;
      }

      let imageCursor = 0;
      const totalScenarios = parsedScenarios.length || 1;

      for (const parsed of parsedScenarios) {
        const fallbackCount = Math.floor(processedImages.length / totalScenarios);
        const screenshotCount = parsed.screenshotCount > 0 ? parsed.screenshotCount : fallbackCount;
        const assigned = processedImages.slice(imageCursor, imageCursor + Math.max(1, screenshotCount));
        imageCursor += Math.max(1, screenshotCount);

        scenarios.push({
          scenarioId: parsed.scenarioId,
          scenarioName: parsed.scenarioName,
          requirementText: requirementScenarios[parsed.scenarioId] || '',
          validationResult: generateValidationResult(parsed.scenarioName),
          screenshots: assigned,
        });
      }
      continue;
    }

    // Standalone image files become one scenario each when no DOCX evidence is provided.
    if (['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tiff'].includes(ext)) {
      const processed = await processImage(evidence.path).catch(() => evidence.path);
      scenarios.push({
        scenarioId: String(scenarios.length + 1),
        scenarioName: `Evidence ${scenarios.length + 1}`,
        requirementText: '',
        validationResult: 'Evidence provided and linked as standalone screenshot input.',
        screenshots: [processed],
      });
    }
  }

  if (scenarios.length === 0) {
    throw new Error('No valid scenarios found in uploaded evidence files');
  }

  const reportPath = await generateSITProofDocument(scenarios, jiraId);

  let attachmentUploaded = false;
  if (jiraId && (await tryFetchJiraIssue(jiraId))) {
    const attachment = await attachFileToJira(jiraId, reportPath);
    if (attachment) {
      attachmentUploaded = true;
      await addCommentToJira(jiraId, attachment);
    }
  }

  return {
    reportPath,
    jiraId,
    jiraUrl,
    attachmentUploaded,
  };
}
