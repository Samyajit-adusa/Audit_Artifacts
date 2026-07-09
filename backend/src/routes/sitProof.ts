import { Router, Request, Response } from 'express';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import { generateSitProofFromFiles, getSitProofReportDir, getSitProofUploadDir } from '../services/sitProofService';
import { logger } from '../services/logger';

export const sitProofRouter = Router();

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, getSitProofUploadDir());
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname);
    const base = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${base}-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: 50 * 1024 * 1024,
  },
  fileFilter: (_req, file, cb) => {
    const field = file.fieldname;
    const ext = path.extname(file.originalname).toLowerCase();

    const requirementExt = ['.docx', '.txt', '.xlsx'];
    const evidenceExt = ['.docx', '.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tiff'];

    if (field === 'requirementDocument') {
      if (requirementExt.includes(ext)) {
        cb(null, true);
      } else {
        cb(new Error('Requirement document must be .docx, .txt, or .xlsx'));
      }
      return;
    }

    if (field === 'evidenceFiles') {
      if (evidenceExt.includes(ext)) {
        cb(null, true);
      } else {
        cb(new Error('Evidence files must be .docx or image files (.png/.jpg/.jpeg/.webp/.bmp/.gif/.tiff)'));
      }
      return;
    }

    cb(new Error('Invalid upload field name'));
  },
});

sitProofRouter.post(
  '/upload',
  upload.fields([
    { name: 'requirementDocument', maxCount: 1 },
    { name: 'evidenceFiles', maxCount: 25 },
  ]),
  async (req: Request, res: Response) => {
    try {
      const files = req.files as {
        requirementDocument?: Express.Multer.File[];
        evidenceFiles?: Express.Multer.File[];
      };

      if (!files?.requirementDocument?.[0] || !files?.evidenceFiles?.length) {
        return res.status(400).json({
          success: false,
          error: 'Missing required files. Upload one requirement document and at least one evidence file.',
        });
      }

      const requirementDocument = files.requirementDocument[0];
      const evidenceFiles = files.evidenceFiles;

      const result = await generateSitProofFromFiles(requirementDocument, evidenceFiles);
      const reportName = path.basename(result.reportPath);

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
    } catch (error) {
      logger.error('SIT proof upload failed', {
        route: '/api/sit-proof/upload',
        error,
      });
      return res.status(500).json({
        success: false,
        error: (error as Error).message || 'Failed to generate SIT proof report',
      });
    }
  }
);

sitProofRouter.get('/report/:reportName', (req: Request, res: Response) => {
  const reportName = String(req.params.reportName || '').trim();
  if (!reportName) {
    return res.status(400).json({ error: 'Report name is required' });
  }

  const safeName = path.basename(reportName);
  const reportPath = path.join(getSitProofReportDir(), safeName);

  if (!fs.existsSync(reportPath)) {
    return res.status(404).json({ error: 'Report not found' });
  }

  res.download(reportPath, safeName);
});
