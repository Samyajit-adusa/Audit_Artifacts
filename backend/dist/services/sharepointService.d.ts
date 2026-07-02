/**
 * SharePoint Integration Service
 * Handles document uploads to SharePoint via Microsoft Graph API
 * Based on OAuth 2.0 Client Credentials flow
 */
interface SharePointConfig {
    tenantId: string;
    clientId: string;
    clientSecret: string;
    siteName: string;
    targetFolder: string;
    pdfTargetFolder: string;
}
interface SharePointResponse {
    success: boolean;
    webUrl?: string;
    name?: string;
    folderPath?: string;
    driveId?: string;
    itemId?: string;
    error?: string;
}
declare class SharePointService {
    private config;
    private graphClient;
    private accessToken;
    private tokenExpiresAt;
    private readonly execFileAsync;
    constructor(config: SharePointConfig);
    /**
     * Get valid access token (with caching and refresh)
     */
    private getAccessToken;
    /**
     * Get SharePoint Site ID
     */
    private getSiteId;
    private getSiteDetails;
    /**
     * Get Documents Drive ID
     */
    private getDriveId;
    /**
     * Upload file to SharePoint
     * Supports both DOCX and PDF files
     */
    uploadDocument(filePath: string, folderPath?: string, fileName?: string): Promise<SharePointResponse>;
    uploadPdfCopyFromDocx(docxFilePath: string, folderPath?: string, baseFileName?: string): Promise<SharePointResponse>;
    uploadPdfCopyFromUploadedDocx(sourceDriveId: string, sourceItemId: string, pdfFileName: string, targetFolder?: string): Promise<SharePointResponse>;
    private uploadBufferToSharePoint;
    private convertDocxToPdf;
    private normalizeFolderPath;
    getConfiguredFolderUrls(): Promise<{
        docxFolderUrl: string;
        pdfFolderUrl: string;
    }>;
    private buildFolderViewUrl;
    /**
     * Determine content type based on file extension
     */
    private getContentType;
    /**
     * Check if SharePoint service is configured properly
     */
    isConfigured(): boolean;
    /**
     * Test SharePoint connectivity
     */
    testConnection(): Promise<{
        success: boolean;
        message: string;
    }>;
}
/**
 * Initialize SharePoint Service from environment variables
 */
export declare function initializeSharePointService(): SharePointService | null;
export default SharePointService;
