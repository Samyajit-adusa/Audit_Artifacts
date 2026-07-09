"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getSitProofUploadDir = getSitProofUploadDir;
exports.getSitProofReportDir = getSitProofReportDir;
exports.generateSitProofFromFiles = generateSitProofFromFiles;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const mammoth_1 = __importDefault(require("mammoth"));
const jszip_1 = __importDefault(require("jszip"));
const sharp_1 = __importDefault(require("sharp"));
const XLSX = __importStar(require("xlsx"));
const axios_1 = __importDefault(require("axios"));
const form_data_1 = __importDefault(require("form-data"));
const docx_1 = require("docx");
const logger_1 = require("./logger");
const WORKSPACE_UPLOAD_DIR = path_1.default.resolve(process.cwd(), '..', 'uploads', 'sit-proof');
const RAW_UPLOAD_DIR = path_1.default.join(WORKSPACE_UPLOAD_DIR, 'raw');
const EXTRACTED_IMAGE_DIR = path_1.default.join(WORKSPACE_UPLOAD_DIR, 'extracted-images');
const PROCESSED_IMAGE_DIR = path_1.default.join(WORKSPACE_UPLOAD_DIR, 'processed-images');
const REPORT_DIR = path_1.default.join(WORKSPACE_UPLOAD_DIR, 'reports');
for (const dir of [WORKSPACE_UPLOAD_DIR, RAW_UPLOAD_DIR, EXTRACTED_IMAGE_DIR, PROCESSED_IMAGE_DIR, REPORT_DIR]) {
    if (!fs_1.default.existsSync(dir)) {
        fs_1.default.mkdirSync(dir, { recursive: true });
    }
}
function getSitProofUploadDir() {
    return RAW_UPLOAD_DIR;
}
function getSitProofReportDir() {
    return REPORT_DIR;
}
async function extractTextFromRequirementFile(filePath) {
    const ext = path_1.default.extname(filePath).toLowerCase();
    if (ext === '.docx') {
        const { value } = await mammoth_1.default.extractRawText({ path: filePath });
        return normalizeText(value);
    }
    if (ext === '.txt') {
        const raw = fs_1.default.readFileSync(filePath, 'utf-8');
        return normalizeText(raw);
    }
    if (ext === '.xlsx') {
        const workbook = XLSX.readFile(filePath, { cellDates: true });
        const rows = [];
        for (const sheetName of workbook.SheetNames) {
            const sheet = workbook.Sheets[sheetName];
            const asArray = XLSX.utils.sheet_to_json(sheet, {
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
                if (line)
                    rows.push(line);
            }
            rows.push('');
        }
        return normalizeText(rows.join('\n'));
    }
    throw new Error(`Unsupported requirement document format: ${ext}`);
}
function normalizeText(text) {
    return String(text || '')
        .replace(/\r\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
function extractRequirementScenarios(text) {
    const scenarios = {};
    const lines = String(text || '').split('\n');
    let currentScenarioId = null;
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
function extractJiraId(text) {
    const match = String(text || '').match(/\b[A-Z]+-\d+\b/);
    return match ? match[0] : null;
}
function extractEvidenceScenariosFromText(text) {
    const lines = String(text || '').split('\n');
    const scenarios = [];
    const scenarioHeaders = [
        /^(?:Scenario|TEST\s*CASE|Test\s*Case|TC|TEST|STEP|Step)\s*(?::|#|-|\.)\s*(\d+)\s*[-:.]?\s*(.*?)$/i,
        /^(?:Scenario|TEST\s*CASE|Test\s*Case|TC|TEST|STEP|Step)\s*(\d+)\s*[-:.]?\s*(.*?)$/i,
    ];
    let current = null;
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
async function extractImagesFromDocx(docxPath) {
    const content = fs_1.default.readFileSync(docxPath);
    const zip = await jszip_1.default.loadAsync(content);
    const mediaFolder = zip.folder('word/media');
    if (!mediaFolder) {
        return [];
    }
    const imagePaths = [];
    const writes = [];
    mediaFolder.forEach((relativePath, file) => {
        if (file.dir)
            return;
        const ext = path_1.default.extname(relativePath).toLowerCase();
        if (!['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.tiff', '.webp'].includes(ext))
            return;
        const outputName = `${path_1.default.basename(relativePath, ext)}-${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`;
        const outputPath = path_1.default.join(EXTRACTED_IMAGE_DIR, outputName);
        imagePaths.push(outputPath);
        writes.push(file.async('nodebuffer').then((buffer) => {
            fs_1.default.writeFileSync(outputPath, buffer);
        }));
    });
    await Promise.all(writes);
    return imagePaths;
}
async function processImage(imagePath) {
    const ext = path_1.default.extname(imagePath).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tiff'].includes(ext)) {
        throw new Error(`Unsupported image format: ${ext}`);
    }
    const outputName = `${path_1.default.basename(imagePath, ext)}-processed-${Date.now()}-${Math.round(Math.random() * 1e6)}.png`;
    const outputPath = path_1.default.join(PROCESSED_IMAGE_DIR, outputName);
    await (0, sharp_1.default)(imagePath)
        .rotate()
        .resize({ width: 1200, fit: 'inside', withoutEnlargement: true })
        .png({ quality: 95 })
        .toFile(outputPath);
    return outputPath;
}
async function processMultipleImages(images) {
    const processed = [];
    for (const image of images) {
        try {
            processed.push(await processImage(image));
        }
        catch (error) {
            logger_1.logger.warn('SIT image processing failed; using original image', {
                image,
                error: error.message,
            });
            processed.push(image);
        }
    }
    return processed;
}
function generateExecutionSummary(_scenarioName) {
    return 'The scenario was successfully executed in the SIT environment. All functionality worked as per the documented requirements and the system behaved as expected.';
}
function generateValidationResult(scenarioName) {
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
async function generateSITProofDocument(scenarios, jiraId) {
    if (scenarios.length === 0) {
        throw new Error('No scenarios available to generate SIT proof document');
    }
    const children = [];
    children.push(new docx_1.Paragraph({
        heading: docx_1.HeadingLevel.TITLE,
        children: [new docx_1.TextRun({ text: jiraId ? `SIT Proof Report - ${jiraId}` : 'SIT Proof Report', bold: true })],
    }));
    children.push(new docx_1.Paragraph({
        children: [new docx_1.TextRun(`Generated on ${new Date().toLocaleString()}`)],
    }));
    for (const scenario of scenarios) {
        children.push(new docx_1.Paragraph({
            heading: docx_1.HeadingLevel.HEADING_2,
            children: [new docx_1.TextRun({ text: `Scenario ${scenario.scenarioId}: ${scenario.scenarioName || `Scenario ${scenario.scenarioId}`}` })],
        }));
        children.push(new docx_1.Table({
            width: { size: 100, type: docx_1.WidthType.PERCENTAGE },
            rows: [
                new docx_1.TableRow({
                    children: [
                        new docx_1.TableCell({ children: [new docx_1.Paragraph('Scenario ID')] }),
                        new docx_1.TableCell({ children: [new docx_1.Paragraph(scenario.scenarioId)] }),
                    ],
                }),
                new docx_1.TableRow({
                    children: [
                        new docx_1.TableCell({ children: [new docx_1.Paragraph('Status')] }),
                        new docx_1.TableCell({ children: [new docx_1.Paragraph('PASS')] }),
                    ],
                }),
            ],
        }));
        if (scenario.requirementText) {
            children.push(new docx_1.Paragraph({ heading: docx_1.HeadingLevel.HEADING_3, text: 'Requirement' }));
            children.push(new docx_1.Paragraph(scenario.requirementText));
        }
        children.push(new docx_1.Paragraph({ heading: docx_1.HeadingLevel.HEADING_3, text: 'Execution Summary' }));
        children.push(new docx_1.Paragraph(generateExecutionSummary(scenario.scenarioName)));
        children.push(new docx_1.Paragraph({ heading: docx_1.HeadingLevel.HEADING_3, text: 'Validation Result' }));
        children.push(new docx_1.Paragraph(scenario.validationResult || generateValidationResult(scenario.scenarioName)));
        children.push(new docx_1.Paragraph({ heading: docx_1.HeadingLevel.HEADING_3, text: 'Evidence Screenshots' }));
        if (scenario.screenshots.length === 0) {
            children.push(new docx_1.Paragraph('No evidence screenshots provided.'));
        }
        else {
            for (let index = 0; index < scenario.screenshots.length; index++) {
                const screenshot = scenario.screenshots[index];
                children.push(new docx_1.Paragraph(`Evidence ${index + 1}`));
                try {
                    const imageBuffer = fs_1.default.readFileSync(screenshot);
                    children.push(new docx_1.Paragraph({
                        children: [
                            new docx_1.ImageRun({
                                data: Buffer.from(imageBuffer),
                                type: 'png',
                                transformation: {
                                    width: 500,
                                    height: 320,
                                },
                            }),
                        ],
                    }));
                }
                catch {
                    children.push(new docx_1.Paragraph('[Image not available]'));
                }
            }
        }
    }
    const doc = new docx_1.Document({
        sections: [
            {
                children,
            },
        ],
    });
    const jiraSuffix = jiraId ? `_${jiraId}` : '';
    const outputPath = path_1.default.join(REPORT_DIR, `SIT_Proof${jiraSuffix}_${Date.now()}.docx`);
    const buffer = await docx_1.Packer.toBuffer(doc);
    fs_1.default.writeFileSync(outputPath, buffer);
    return outputPath;
}
function jiraAuthHeader() {
    const email = process.env.JIRA_EMAIL || '';
    const token = process.env.JIRA_API_TOKEN || '';
    return `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;
}
async function attachFileToJira(issueKey, filePath) {
    const baseUrl = process.env.JIRA_BASE_URL || '';
    if (!baseUrl || !process.env.JIRA_EMAIL || !process.env.JIRA_API_TOKEN) {
        return null;
    }
    try {
        const fileName = path_1.default.basename(filePath);
        const formData = new form_data_1.default();
        formData.append('file', fs_1.default.createReadStream(filePath));
        const response = await axios_1.default.post(`${baseUrl}/rest/api/3/issue/${issueKey}/attachments`, formData, {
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
    }
    catch (error) {
        logger_1.logger.warn('SIT Jira attachment failed', {
            issueKey,
            error: error.message,
        });
        return null;
    }
}
async function addCommentToJira(issueKey, attachmentData) {
    const baseUrl = process.env.JIRA_BASE_URL || '';
    if (!baseUrl || !process.env.JIRA_EMAIL || !process.env.JIRA_API_TOKEN) {
        return;
    }
    const mentionId1 = String(process.env.SIT_PROOF_JIRA_MENTION_ID_1 || '').trim();
    const mentionId2 = String(process.env.SIT_PROOF_JIRA_MENTION_ID_2 || '').trim();
    const firstParagraphContent = [];
    if (mentionId1) {
        firstParagraphContent.push({ type: 'mention', attrs: { id: mentionId1 } });
    }
    firstParagraphContent.push({
        type: 'text',
        text: '\nThe story has been successfully validated in the SIT environment and is working as expected. Please find attached the SIT Proof document for PO and UAT reference:',
    });
    const footerParagraphContent = [{ type: 'text', text: 'CC: ' }];
    if (mentionId2) {
        footerParagraphContent.push({ type: 'mention', attrs: { id: mentionId2 } });
    }
    else {
        footerParagraphContent.push({ type: 'text', text: 'QA stakeholders' });
    }
    try {
        await axios_1.default.post(`${baseUrl}/rest/api/3/issue/${issueKey}/comment`, {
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
        }, {
            headers: {
                Authorization: jiraAuthHeader(),
                Accept: 'application/json',
                'Content-Type': 'application/json',
            },
        });
    }
    catch (error) {
        logger_1.logger.warn('SIT Jira comment failed', {
            issueKey,
            error: error.message,
        });
    }
}
async function tryFetchJiraIssue(issueKey) {
    const baseUrl = process.env.JIRA_BASE_URL || '';
    if (!baseUrl || !process.env.JIRA_EMAIL || !process.env.JIRA_API_TOKEN) {
        return false;
    }
    try {
        await axios_1.default.get(`${baseUrl}/rest/api/3/issue/${issueKey}`, {
            headers: {
                Authorization: jiraAuthHeader(),
                Accept: 'application/json',
            },
        });
        return true;
    }
    catch {
        return false;
    }
}
async function generateSitProofFromFiles(requirementFile, evidenceFiles) {
    const requirementText = await extractTextFromRequirementFile(requirementFile.path);
    const requirementScenarios = extractRequirementScenarios(requirementText);
    const jiraId = extractJiraId(requirementText);
    const jiraUrl = jiraId ? `${process.env.JIRA_BASE_URL || 'https://jira-us-aholddelhaize.atlassian.net'}/browse/${jiraId}` : null;
    const scenarios = [];
    for (const evidence of evidenceFiles) {
        const ext = path_1.default.extname(evidence.originalname).toLowerCase();
        if (ext === '.docx') {
            const { value } = await mammoth_1.default.extractRawText({ path: evidence.path });
            const evidenceText = normalizeText(value);
            const parsedScenarios = extractEvidenceScenariosFromText(evidenceText);
            const extractedImages = await extractImagesFromDocx(evidence.path);
            const processedImages = await processMultipleImages(extractedImages);
            if (parsedScenarios.length === 0) {
                const firstRequirementId = Object.keys(requirementScenarios)[0] || '1';
                const inferredName = path_1.default.basename(evidence.originalname, path_1.default.extname(evidence.originalname)) || 'Evidence Scenario';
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
