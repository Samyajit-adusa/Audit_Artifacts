interface EmailOptions {
    to: string[];
    cc?: string[];
    subject: string;
    html: string;
    attachments?: {
        filename: string;
        path: string;
    }[];
    inReplyTo?: string;
    references?: string;
    replyTo?: string;
    from?: string;
}
interface EmailResult {
    messageId: string;
}
export declare function sendEmail(options: EmailOptions): Promise<EmailResult>;
export declare function sendApprovalRequest(approverEmails: string[], approverNames: string[], projectTitle: string, documentPath: string, signoffId: string, creatorEmail?: string, riskLevel?: 'low' | 'medium' | 'high', inReplyToMessageId?: string, creatorSignature?: string, ccEmails?: string[]): Promise<EmailResult>;
export declare function sendApprovalNotification(approverEmails: string[], creatorEmail: string, creatorName: string, approverName: string, projectTitle: string, inReplyToMessageId: string, approverSignature?: string, ccEmails?: string[]): Promise<EmailResult>;
export declare function sendRejectionNotification(approverEmails: string[], creatorEmail: string, creatorName: string, approverName: string, projectTitle: string, rejectionComments: string, inReplyToMessageId: string, checklistItems?: string[], approverSignature?: string, ccEmails?: string[]): Promise<EmailResult>;
export declare function sendResubmissionEmail(approverEmails: string[], approverNames: string[], creatorName: string, projectTitle: string, signoffId: string, originalRejectionReason: string, resubmissionNotes: string, checklistItems: string[], documentPath: string, inReplyToMessageId?: string, creatorSignature?: string, ccEmails?: string[]): Promise<EmailResult>;
export declare function sendReminderEmail(approverEmail: string, approverName: string, projectTitle: string, signoffId: string, reminderCount: number, riskLevel?: 'low' | 'medium' | 'high', inReplyToMessageId?: string, ccEmails?: string[]): Promise<EmailResult>;
export declare function sendHighRiskEscalationEmail(creatorEmail: string, creatorName: string, approverName: string, approverEmail: string, projectTitle: string, signoffId: string, reminderCount: number, inReplyToMessageId?: string, ccEmails?: string[]): Promise<EmailResult>;
export {};
