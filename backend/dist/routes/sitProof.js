"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sitProofRouter = void 0;
const express_1 = require("express");
const multer_1 = __importDefault(require("multer"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const sitProofService_1 = require("../services/sitProofService");
const logger_1 = require("../services/logger");
exports.sitProofRouter = (0, express_1.Router)();
const storage = multer_1.default.diskStorage({
    destination: (_req, _file, cb) => {
        cb(null, (0, sitProofService_1.getSitProofUploadDir)());
    },
    filename: (_req, file, cb) => {
        const ext = path_1.default.extname(file.originalname);
        const base = path_1.default.basename(file.originalname, ext).replace(/[^a-zA-Z0-9._-]/g, '_');
        cb(null, `${base}-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
    },
});
const upload = (0, multer_1.default)({
    storage,
    limits: {
        fileSize: 50 * 1024 * 1024,
    },
    fileFilter: (_req, file, cb) => {
        const field = file.fieldname;
        const ext = path_1.default.extname(file.originalname).toLowerCase();
        const requirementExt = ['.docx', '.txt', '.xlsx'];
        const evidenceExt = ['.docx', '.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tiff'];
        if (field === 'requirementDocument') {
            if (requirementExt.includes(ext)) {
                cb(null, true);
            }
            else {
                cb(new Error('Requirement document must be .docx, .txt, or .xlsx'));
            }
            return;
        }
        if (field === 'evidenceFiles') {
            if (evidenceExt.includes(ext)) {
                cb(null, true);
            }
            else {
                cb(new Error('Evidence files must be .docx or image files (.png/.jpg/.jpeg/.webp/.bmp/.gif/.tiff)'));
            }
            return;
        }
        cb(new Error('Invalid upload field name'));
    },
});
exports.sitProofRouter.post('/upload', upload.fields([
    { name: 'requirementDocument', maxCount: 1 },
    { name: 'evidenceFiles', maxCount: 25 },
]), async (req, res) => {
    try {
        const files = req.files;
        if (!files?.requirementDocument?.[0] || !files?.evidenceFiles?.length) {
            return res.status(400).json({
                success: false,
                error: 'Missing required files. Upload one requirement document and at least one evidence file.',
            });
        }
        const requirementDocument = files.requirementDocument[0];
        const evidenceFiles = files.evidenceFiles;
        const result = await (0, sitProofService_1.generateSitProofFromFiles)(requirementDocument, evidenceFiles);
        const reportName = path_1.default.basename(result.reportPath);
        return res.json({
            success: true,
            reportGenerated: true,
            reportName,
            reportDownloadUrl: `/api/sit-proof/report/${encodeURIComponent(reportName)}`,
            jiraId: result.jiraId,
            jiraUrl: result.jiraUrl,
            jiraAttachmentUploaded: result.attachmentUploaded,
            files: {
                requirementDocument: requirementDocument.filename,
                evidenceFiles: evidenceFiles.map((file) => file.filename),
            },
        });
    }
    catch (error) {
        logger_1.logger.error('SIT proof upload failed', {
            route: '/api/sit-proof/upload',
            error,
        });
        return res.status(500).json({
            success: false,
            error: error.message || 'Failed to generate SIT proof report',
        });
    }
});
exports.sitProofRouter.get('/report/:reportName', (req, res) => {
    const reportName = String(req.params.reportName || '').trim();
    if (!reportName) {
        return res.status(400).json({ error: 'Report name is required' });
    }
    const safeName = path_1.default.basename(reportName);
    const reportPath = path_1.default.join((0, sitProofService_1.getSitProofReportDir)(), safeName);
    if (!fs_1.default.existsSync(reportPath)) {
        return res.status(404).json({ error: 'Report not found' });
    }
    res.download(reportPath, safeName);
});
