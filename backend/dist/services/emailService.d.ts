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
export declare function sendApprovalRequest(approverEmails: string[], approverNames: string[], projectTitle: string, documentPath: string, signoffId: string, creatorEmail?: string, riskLevel?: 'low' | 'medium' | 'high', inReplyToMessageId?: string): Promise<EmailResult>;
export declare function sendApprovalNotification(creatorEmail: string, creatorName: string, approverName: string, projectTitle: string, inReplyToMessageId: string): Promise<EmailResult>;
export declare function sendRejectionNotification(creatorEmail: string, creatorName: string, approverName: string, projectTitle: string, rejectionComments: string, inReplyToMessageId: string, checklistItems?: string[]): Promise<EmailResult>;
export declare function sendReminderEmail(approverEmail: string, approverName: string, projectTitle: string, signoffId: string, reminderCount: number, riskLevel?: 'low' | 'medium' | 'high'): Promise<EmailResult>;
export declare function sendHighRiskEscalationEmail(creatorEmail: string, creatorName: string, approverName: string, approverEmail: string, projectTitle: string, signoffId: string, reminderCount: number): Promise<EmailResult>;
export {};
