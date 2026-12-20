"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.initializeSharePointService = initializeSharePointService;
const axios_1 = __importDefault(require("axios"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const os_1 = __importDefault(require("os"));
const child_process_1 = require("child_process");
const util_1 = require("util");
class SharePointService {
    config;
    graphClient;
    accessToken = '';
    tokenExpiresAt = 0;
    execFileAsync = (0, util_1.promisify)(child_process_1.execFile);
    constructor(config) {
        this.config = config;
        this.graphClient = axios_1.default.create({
            baseURL: 'https://graph.microsoft.com/v1.0',
        });
    }
    /**
     * Get valid access token (with caching and refresh)
     */
    async getAccessToken() {
        // Return cached token if still valid
        if (this.accessToken && Date.now() < this.tokenExpiresAt) {
            return this.accessToken;
        }
        try {
            const tokenUrl = `https://login.microsoftonline.com/${this.config.tenantId}/oauth2/v2.0/token`;
            const tokenData = {
                grant_type: 'client_credentials',
                client_id: this.config.clientId,
                client_secret: this.config.clientSecret,
                scope: 'https://graph.microsoft.com/.default',
            };
            // S4: send credentials in POST body as JSON (not URLSearchParams which embeds
            // secrets in the URL-encoded body visible in logs/proxies).
            const response = await axios_1.default.post(tokenUrl, tokenData, {
                headers: {
                    'Content-Type': 'application/json',
                },
            });
            if (!response.data.access_token) {
                throw new Error('Failed to obtain access token');
            }
            this.accessToken = response.data.access_token;
            // Token expires in 3600 seconds, cache for 3500 seconds to be safe
            this.tokenExpiresAt = Date.now() + (response.data.expires_in - 100) * 1000;
            console.log('[SharePoint] Access token obtained successfully');
            return this.accessToken;
        }
        catch (error) {
            console.error('[SharePoint] Token acquisition failed:', error.message);
            console.error('[SharePoint] Error details:', error.response?.data || error.stack || error);
            throw new Error('Failed to authenticate with SharePoint');
        }
    }
    /**
     * Get SharePoint Site ID
     */
    async getSiteId() {
        const site = await this.getSiteDetails();
        return site.id;
    }
    async getSiteDetails() {
        try {
            const token = await this.getAccessToken();
            const siteUrl = `https://graph.microsoft.com/v1.0/sites/aholddelhaize.sharepoint.com:/sites/${this.config.siteName}`;
            const response = await this.graphClient.get(siteUrl, {
                headers: {
                    Authorization: `Bearer ${token}`,
                },
            });
            if (!response.data.id || !response.data.webUrl) {
                throw new Error('Site not found');
            }
            console.log(`[SharePoint] Site ID obtained: ${response.data.id}`);
            return {
                id: response.data.id,
                webUrl: response.data.webUrl,
            };
        }
        catch (error) {
            console.error('[SharePoint] Failed to get site ID:', error.message);
            console.error('[SharePoint] Error details:', error.response?.data || error.stack || error);
            throw new Error('Failed to get SharePoint site ID');
        }
    }
    /**
     * Get Documents Drive ID
     */
    async getDriveId(siteId) {
        try {
            const token = await this.getAccessToken();
            const drivesUrl = `https://graph.microsoft.com/v1.0/sites/${siteId}/drives`;
            const response = await this.graphClient.get(drivesUrl, {
                headers: {
                    Authorization: `Bearer ${token}`,
                },
            });
            if (!response.data.value || response.data.value.length === 0) {
                throw new Error('No drives found');
            }
            // Find Documents library
            const documentsLibrary = response.data.value.find((drive) => drive.name === 'Documents');
            if (!documentsLibrary) {
                console.error('[SharePoint] Available drives:', response.data.value.map((d) => d.name));
                throw new Error('Documents library not found');
            }
            console.log(`[SharePoint] Documents Drive ID obtained: ${documentsLibrary.id}`);
            return documentsLibrary.id;
        }
        catch (error) {
            console.error('[SharePoint] Failed to get drive ID:', error.message);
            console.error('[SharePoint] Error details:', error.response?.data || error.stack || error);
            throw new Error('Failed to get SharePoint drive ID');
        }
    }
    /**
     * Upload file to SharePoint
     * Supports both DOCX and PDF files
     */
    async uploadDocument(filePath, folderPath = this.config.targetFolder, fileName) {
        try {
            // Validate file exists
            if (!fs_1.default.existsSync(filePath)) {
                return {
                    success: false,
                    error: `File not found: ${filePath}`,
                };
            }
            // Use provided filename or extract from path
            const uploadFileName = fileName || path_1.default.basename(filePath);
            console.log(`[SharePoint] Starting upload for: ${uploadFileName}`);
            // Step 1: Get Site ID
            const siteId = await this.getSiteId();
            // Step 2: Get Drive ID
            const driveId = await this.getDriveId(siteId);
            // Step 3: Upload file
            const token = await this.getAccessToken();
            const fileBuffer = fs_1.default.readFileSync(filePath);
            const fileSize = fileBuffer.length;
            const normalizedFolderPath = this.normalizeFolderPath(folderPath);
            const uploadUrl = `https://graph.microsoft.com/v1.0/drives/${driveId}/root:/${normalizedFolderPath}/${uploadFileName}:/content`;
            console.log(`[SharePoint] Uploading to: ${uploadUrl}`);
            const uploadResponse = await axios_1.default.put(uploadUrl, fileBuffer, {
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': this.getContentType(filePath),
                    'Content-Length': fileSize.toString(),
                },
            });
            if (!uploadResponse.data.webUrl) {
                throw new Error('Upload successful but no web URL returned');
            }
            console.log(`[SharePoint] Upload successful: ${uploadResponse.data.webUrl}`);
            return {
                success: true,
                webUrl: uploadResponse.data.webUrl,
                name: uploadResponse.data.name,
                folderPath: normalizedFolderPath,
                driveId,
                itemId: uploadResponse.data.id,
            };
        }
        catch (error) {
            console.error('[SharePoint] Upload failed:', error.message);
            console.error('[SharePoint] Error details:', error.response?.data || error.stack || error);
            return {
                success: false,
                error: error.response?.data?.error?.message || error.message || 'Failed to upload document to SharePoint',
            };
        }
    }
    async uploadPdfCopyFromDocx(docxFilePath, folderPath = this.config.pdfTargetFolder, baseFileName) {
        const safeBaseName = (baseFileName || path_1.default.basename(docxFilePath, path_1.default.extname(docxFilePath))).replace(/\.pdf$/i, '');
        const tempPdfPath = path_1.default.join(os_1.default.tmpdir(), `signoff-${Date.now()}-${Math.random().toString(36).slice(2)}-${safeBaseName}.pdf`);
        try {
            await this.convertDocxToPdf(docxFilePath, tempPdfPath);
            const primaryUploadResult = await this.uploadDocument(tempPdfPath, folderPath, `${safeBaseName}.pdf`);
            if (primaryUploadResult.success) {
                return primaryUploadResult;
            }
            const normalizedPrimaryFolder = this.normalizeFolderPath(folderPath);
            const normalizedDocxFolder = this.normalizeFolderPath(this.config.targetFolder);
            if (normalizedPrimaryFolder !== normalizedDocxFolder) {
                console.warn('[SharePoint] PDF upload failed in configured PDF folder. Retrying DOCX folder.', {
                    pdfFolder: folderPath,
                    docxFolder: this.config.targetFolder,
                    error: primaryUploadResult.error,
                });
                const fallbackUploadResult = await this.uploadDocument(tempPdfPath, this.config.targetFolder, `${safeBaseName}.pdf`);
                if (fallbackUploadResult.success) {
                    return fallbackUploadResult;
                }
                return {
                    success: false,
                    error: `Primary PDF folder upload failed (${primaryUploadResult.error || 'unknown'}). Fallback upload failed (${fallbackUploadResult.error || 'unknown'}).`,
                };
            }
            return primaryUploadResult;
        }
        catch (error) {
            const message = error?.message || 'Failed to convert DOCX to PDF';
            console.error('[SharePoint] DOCX->PDF conversion/upload failed:', message);
            return {
                success: false,
                error: message,
            };
        }
        finally {
            if (fs_1.default.existsSync(tempPdfPath)) {
                fs_1.default.rmSync(tempPdfPath, { force: true });
            }
        }
    }
    async uploadPdfCopyFromUploadedDocx(sourceDriveId, sourceItemId, pdfFileName, targetFolder = this.config.pdfTargetFolder) {
        try {
            const token = await this.getAccessToken();
            const convertUrl = `https://graph.microsoft.com/v1.0/drives/${sourceDriveId}/items/${sourceItemId}/content?format=pdf`;
            const pdfResponse = await axios_1.default.get(convertUrl, {
                headers: {
                    Authorization: `Bearer ${token}`,
                },
                responseType: 'arraybuffer',
            });
            const pdfBuffer = Buffer.from(pdfResponse.data);
            if (!pdfBuffer.length) {
                return {
                    success: false,
                    error: 'Graph PDF conversion returned an empty file',
                };
            }
            const normalizedPrimaryFolder = this.normalizeFolderPath(targetFolder);
            const primaryUpload = await this.uploadBufferToSharePoint(pdfBuffer, pdfFileName, normalizedPrimaryFolder, 'application/pdf');
            if (primaryUpload.success) {
                return primaryUpload;
            }
            const normalizedDocxFolder = this.normalizeFolderPath(this.config.targetFolder);
            if (normalizedPrimaryFolder !== normalizedDocxFolder) {
                const fallbackUpload = await this.uploadBufferToSharePoint(pdfBuffer, pdfFileName, normalizedDocxFolder, 'application/pdf');
                if (fallbackUpload.success) {
                    return fallbackUpload;
                }
                return {
                    success: false,
                    error: `Graph PDF conversion succeeded, but upload failed for both target folders. Primary: ${primaryUpload.error || 'unknown'}, fallback: ${fallbackUpload.error || 'unknown'}`,
                };
            }
            return primaryUpload;
        }
        catch (error) {
            return {
                success: false,
                error: error?.response?.data?.error?.message || error?.message || 'Failed Graph PDF conversion from uploaded DOCX',
            };
        }
    }
    async uploadBufferToSharePoint(fileBuffer, fileName, folderPath, contentType) {
        try {
            const siteId = await this.getSiteId();
            const driveId = await this.getDriveId(siteId);
            const token = await this.getAccessToken();
            const uploadUrl = `https://graph.microsoft.com/v1.0/drives/${driveId}/root:/${folderPath}/${fileName}:/content`;
            const uploadResponse = await axios_1.default.put(uploadUrl, fileBuffer, {
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': contentType,
                    'Content-Length': fileBuffer.length.toString(),
                },
            });
            if (!uploadResponse.data.webUrl) {
                return {
                    success: false,
                    error: 'Upload completed but no webUrl returned by SharePoint',
                };
            }
            return {
                success: true,
                webUrl: uploadResponse.data.webUrl,
                name: uploadResponse.data.name,
                folderPath,
                driveId,
                itemId: uploadResponse.data.id,
            };
        }
        catch (error) {
            return {
                success: false,
                error: error?.response?.data?.error?.message || error?.message || 'Failed buffer upload to SharePoint',
            };
        }
    }
    async convertDocxToPdf(docxFilePath, outputPdfPath) {
        if (!fs_1.default.existsSync(docxFilePath)) {
            throw new Error(`Source DOCX not found: ${docxFilePath}`);
        }
        if (path_1.default.extname(docxFilePath).toLowerCase() !== '.docx') {
            throw new Error(`Source file is not a DOCX: ${docxFilePath}`);
        }
        const pythonRuntimes = ['python', 'py'];
        const conversionErrors = [];
        const conversionStrategies = [
            [
                'import sys',
                'import win32com.client as win32',
                'input_path = sys.argv[1]',
                'output_path = sys.argv[2]',
                'word = win32.DispatchEx("Word.Application")',
                'word.Visible = False',
                'doc = None',
                'try:',
                '    doc = word.Documents.Open(input_path, ReadOnly=True, AddToRecentFiles=False, OpenAndRepair=True)',
                '    doc.ExportAsFixedFormat(OutputFileName=output_path, ExportFormat=17)',
                'finally:',
                '    if doc is not None:',
                '        doc.Close(False)',
                '    word.Quit()',
            ].join('\n'),
            [
                'from docx2pdf import convert',
                'import sys',
                'convert(sys.argv[1], sys.argv[2])',
            ].join('\n'),
            [
                'import os',
                'import sys',
                'import tempfile',
                'from docx import Document',
                'from docx2pdf import convert',
                'src = sys.argv[1]',
                'out = sys.argv[2]',
                "rebuilt = os.path.join(tempfile.gettempdir(), f\"rebuilt-{os.getpid()}-{os.path.basename(src)}\")",
                'orig = Document(src)',
                'new = Document()',
                'for p in orig.paragraphs:',
                "    text = (p.text or '').strip('\\n')",
                '    if text:',
                '        new.add_paragraph(text)',
                'for table in orig.tables:',
                '    for row in table.rows:',
                "        values = [cell.text.replace('\\n', ' ').strip() for cell in row.cells]",
                "        line = ' | '.join([v for v in values if v])",
                '        if line:',
                '            new.add_paragraph(line)',
                'new.save(rebuilt)',
                'try:',
                '    convert(rebuilt, out)',
                'finally:',
                '    if os.path.exists(rebuilt):',
                '        os.remove(rebuilt)',
            ].join('\n'),
        ];
        for (const runtime of pythonRuntimes) {
            for (let strategyIndex = 0; strategyIndex < conversionStrategies.length; strategyIndex += 1) {
                const snippet = conversionStrategies[strategyIndex];
                const strategyName = strategyIndex === 0
                    ? 'word-open-repair'
                    : strategyIndex === 1
                        ? 'docx2pdf'
                        : 'python-docx-rebuild-docx2pdf';
                try {
                    await this.execFileAsync(runtime, ['-c', snippet, docxFilePath, outputPdfPath], {
                        windowsHide: true,
                        timeout: 180000,
                        maxBuffer: 1024 * 1024,
                    });
                    if (!fs_1.default.existsSync(outputPdfPath)) {
                        throw new Error(`PDF output was not created at ${outputPdfPath}`);
                    }
                    return;
                }
                catch (error) {
                    const stderr = String(error?.stderr || '').trim();
                    const stdout = String(error?.stdout || '').trim();
                    const details = [error?.message, stderr, stdout].filter(Boolean).join(' | ');
                    conversionErrors.push(`${runtime}/${strategyName}: ${details}`);
                }
            }
        }
        throw new Error(`DOCX to PDF conversion failed. Ensure Python + docx2pdf + Microsoft Word are installed. Details: ${conversionErrors.join(' || ')}`);
    }
    normalizeFolderPath(folderPath) {
        return String(folderPath || '')
            .replace(/\\/g, '/')
            .replace(/^\/+|\/+$/g, '')
            .replace(/\s+/g, ' ')
            .trim();
    }
    async getConfiguredFolderUrls() {
        const site = await this.getSiteDetails();
        const sitePathname = new URL(site.webUrl).pathname;
        return {
            docxFolderUrl: this.buildFolderViewUrl(this.config.targetFolder, site.webUrl, sitePathname),
            pdfFolderUrl: this.buildFolderViewUrl(this.config.pdfTargetFolder, site.webUrl, sitePathname),
        };
    }
    buildFolderViewUrl(folderPath, siteWebUrl, sitePathname) {
        const normalizedFolderPath = this.normalizeFolderPath(folderPath);
        const siteRelativeFolderPath = `${sitePathname}/Shared Documents/${normalizedFolderPath}`;
        return `${siteWebUrl}/Shared%20Documents/Forms/AllItems.aspx?id=${encodeURIComponent(siteRelativeFolderPath)}`;
    }
    /**
     * Determine content type based on file extension
     */
    getContentType(filePath) {
        const ext = path_1.default.extname(filePath).toLowerCase();
        const contentTypes = {
            '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            '.pdf': 'application/pdf',
            '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        };
        return contentTypes[ext] || 'application/octet-stream';
    }
    /**
     * Check if SharePoint service is configured properly
     */
    isConfigured() {
        return !!(this.config.tenantId &&
            this.config.clientId &&
            this.config.clientSecret &&
            this.config.siteName);
    }
    /**
     * Test SharePoint connectivity
     */
    async testConnection() {
        try {
            if (!this.isConfigured()) {
                return {
                    success: false,
                    message: 'SharePoint service not properly configured',
                };
            }
            const token = await this.getAccessToken();
            if (!token) {
                return {
                    success: false,
                    message: 'Failed to obtain access token',
                };
            }
            const siteId = await this.getSiteId();
            if (!siteId) {
                return {
                    success: false,
                    message: 'Failed to get site ID',
                };
            }
            return {
                success: true,
                message: 'SharePoint connection successful',
            };
        }
        catch (error) {
            return {
                success: false,
                message: error.message || 'SharePoint connection failed',
            };
        }
    }
}
/**
 * Initialize SharePoint Service from environment variables
 */
function initializeSharePointService() {
    const tenantId = process.env.SHAREPOINT_TENANT_ID;
    const clientId = process.env.SHAREPOINT_CLIENT_ID;
    const clientSecret = process.env.SHAREPOINT_CLIENT_SECRET;
    const siteName = process.env.SHAREPOINT_SITE_NAME || 'RBSQA';
    const targetFolder = process.env.SHAREPOINT_TARGET_FOLDER || 'RBS QA-CoE/03 - Project Docs/BI_DM/signoff-sample';
    const pdfTargetFolder = process.env.SHAREPOINT_PDF_TARGET_FOLDER || 'RBS QA-CoE/03 - Project Docs/BI_DM/signoff-sample';
    if (!tenantId || !clientId || !clientSecret) {
        console.warn('[SharePoint] Service not initialized - missing credentials in environment');
        return null;
    }
    return new SharePointService({
        tenantId,
        clientId,
        clientSecret,
        siteName,
        targetFolder,
        pdfTargetFolder,
    });
}
exports.default = SharePointService;
