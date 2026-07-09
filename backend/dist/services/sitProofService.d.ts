type UploadedFile = Pick<Express.Multer.File, 'path' | 'mimetype' | 'originalname' | 'filename'>;
type SitResult = {
    reportPath: string;
    jiraId: string | null;
    jiraUrl: string | null;
    attachmentUploaded: boolean;
};
export declare function getSitProofUploadDir(): string;
export declare function getSitProofReportDir(): string;
export declare function generateSitProofFromFiles(requirementFile: UploadedFile, evidenceFiles: UploadedFile[]): Promise<SitResult>;
export {};
