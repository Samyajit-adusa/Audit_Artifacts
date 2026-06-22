"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sendEmail = sendEmail;
exports.sendApprovalRequest = sendApprovalRequest;
exports.sendApprovalNotification = sendApprovalNotification;
exports.sendRejectionNotification = sendRejectionNotification;
exports.sendReminderEmail = sendReminderEmail;
exports.sendHighRiskEscalationEmail = sendHighRiskEscalationEmail;
const nodemailer_1 = __importDefault(require("nodemailer"));
const dotenv_1 = __importDefault(require("dotenv"));
dotenv_1.default.config();
const TRANSIENT_SMTP_ERRORS = new Set([
    'ECONNRESET',
    'ETIMEDOUT',
    'ESOCKET',
    'ECONNREFUSED',
    'EPIPE',
    'EAI_AGAIN',
    'ENOTFOUND',
]);
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
function isTransientSmtpError(error) {
    const err = error;
    const code = String(err?.code || '').toUpperCase();
    const message = String(err?.message || '').toLowerCase();
    if (TRANSIENT_SMTP_ERRORS.has(code)) {
        return true;
    }
    return message.includes('econnreset') || message.includes('timeout') || message.includes('enotfound');
}
function getTransporter() {
    const useAuth = process.env.SMTP_USE_AUTH !== 'false';
    return nodemailer_1.default.createTransport({
        host: process.env.SMTP_HOST || 'smtp-us.delhaize.com',
        port: parseInt(process.env.SMTP_PORT || '25'),
        secure: false,
        connectionTimeout: Math.max(3000, Number(process.env.SMTP_CONNECTION_TIMEOUT_MS || '8000')),
        greetingTimeout: Math.max(3000, Number(process.env.SMTP_GREETING_TIMEOUT_MS || '8000')),
        socketTimeout: Math.max(5000, Number(process.env.SMTP_SOCKET_TIMEOUT_MS || '15000')),
        tls: {
            rejectUnauthorized: false,
        },
        ...(useAuth && process.env.SMTP_USER ? {
            auth: {
                user: process.env.SMTP_USER,
                pass: process.env.SMTP_PASS,
            },
        } : {}),
    });
}
function getTransporterForHost(host) {
    const useAuth = process.env.SMTP_USE_AUTH !== 'false';
    return nodemailer_1.default.createTransport({
        host,
        port: parseInt(process.env.SMTP_PORT || '25'),
        secure: false,
        connectionTimeout: Math.max(3000, Number(process.env.SMTP_CONNECTION_TIMEOUT_MS || '8000')),
        greetingTimeout: Math.max(3000, Number(process.env.SMTP_GREETING_TIMEOUT_MS || '8000')),
        socketTimeout: Math.max(5000, Number(process.env.SMTP_SOCKET_TIMEOUT_MS || '15000')),
        tls: {
            rejectUnauthorized: false,
        },
        ...(useAuth && process.env.SMTP_USER ? {
            auth: {
                user: process.env.SMTP_USER,
                pass: process.env.SMTP_PASS,
            },
        } : {}),
    });
}
function getSmtpHosts() {
    const csvHosts = String(process.env.SMTP_HOSTS || '')
        .split(',')
        .map((h) => h.trim())
        .filter(Boolean);
    const singleHost = String(process.env.SMTP_HOST || '').trim();
    const hosts = csvHosts.length > 0 ? csvHosts : (singleHost ? [singleHost] : ['smtp-us.delhaize.com']);
    return Array.from(new Set(hosts));
}
async function sendEmail(options) {
    const mailOptions = {
        from: options.from || process.env.SMTP_FROM || process.env.SMTP_USER,
        to: options.to.join(', '),
        cc: options.cc?.length ? options.cc.join(', ') : undefined,
        replyTo: options.replyTo,
        subject: options.subject,
        html: options.html,
        attachments: options.attachments,
        inReplyTo: options.inReplyTo,
        references: options.references,
    };
    // Add threading headers if provided
    if (options.inReplyTo || options.references) {
        const headers = {};
        if (options.inReplyTo) {
            headers['In-Reply-To'] = options.inReplyTo;
        }
        if (options.references) {
            headers['References'] = options.references;
        }
        mailOptions.headers = headers;
    }
    const maxAttempts = Math.max(1, Number(process.env.SMTP_MAX_RETRIES || '3'));
    const baseDelayMs = Math.max(250, Number(process.env.SMTP_RETRY_BASE_MS || '600'));
    const smtpHosts = getSmtpHosts();
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        for (const host of smtpHosts) {
            try {
                const transporter = smtpHosts.length > 1 ? getTransporterForHost(host) : getTransporter();
                const info = await transporter.sendMail(mailOptions);
                return { messageId: info.messageId || `<${Date.now()}@signoff-system>` };
            }
            catch (error) {
                lastError = error;
                const err = error;
                const code = String(err?.code || 'UNKNOWN');
                const message = String(err?.message || 'Unknown SMTP error');
                const canRetry = attempt < maxAttempts && isTransientSmtpError(error);
                if (!canRetry) {
                    throw error;
                }
                const jitter = Math.floor(Math.random() * 300);
                const delayMs = Math.min(30000, baseDelayMs * Math.pow(2, attempt - 1)) + jitter;
                console.warn(`[Email] sendMail attempt ${attempt}/${maxAttempts} on host ${host} failed (${code}): ${message}. Retrying in ${delayMs}ms...`);
                await sleep(delayMs);
            }
        }
    }
    throw lastError instanceof Error ? lastError : new Error('Failed to send email');
}
async function sendApprovalRequest(approverEmails, approverNames, projectTitle, documentPath, signoffId, creatorEmail, riskLevel, inReplyToMessageId) {
    const approvalLink = `${process.env.APP_URL || 'http://localhost:3000'}/approvals/${signoffId}`;
    const normalizedApprovers = approverEmails.map((email) => (email || '').trim().toLowerCase());
    const shouldCcCreator = !!creatorEmail && !normalizedApprovers.includes(creatorEmail.trim().toLowerCase());
    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">QA Sign-Off Approval Request</h2>
      <p>Hello,</p>
      <p>A QA Sign-Off document has been generated for <strong>${projectTitle}</strong> and requires your approval.</p>
      <p>Please review the attached document and approve or reject using the link below:</p>
      <a href="${approvalLink}" style="display: inline-block; padding: 12px 24px; background-color: #2563eb; color: white; text-decoration: none; border-radius: 6px; margin: 16px 0;">
        Review & Approve
      </a>
      <p style="color: #6b7280; font-size: 14px;">If the button doesn't work, copy this link: ${approvalLink}</p>
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
      <p style="color: #9ca3af; font-size: 12px;">This is an automated message from the QA Sign-Off Automation System.</p>
    </div>
  `;
    const riskPrefix = riskLevel && riskLevel !== 'low' ? `[${riskLevel.toUpperCase()} RISK] ` : '';
    const result = await sendEmail({
        to: approverEmails,
        cc: shouldCcCreator ? [creatorEmail] : undefined,
        subject: `${riskPrefix}[Action Required] QA Sign-Off Approval - ${projectTitle}`,
        html,
        attachments: [{ filename: `SignOff_${projectTitle}.docx`, path: documentPath }],
        replyTo: creatorEmail,
        inReplyTo: inReplyToMessageId,
        references: inReplyToMessageId,
    });
    return result;
}
async function sendApprovalNotification(creatorEmail, creatorName, approverName, projectTitle, inReplyToMessageId) {
    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #16a34a;">✅ Sign-Off Approved</h2>
      <p>Hi ${creatorName},</p>
      <p>Your QA Sign-Off document for <strong>${projectTitle}</strong> has been <strong style="color: #16a34a;">approved</strong> by all designated approvers.</p>
      <p>Final approval was given by <strong>${approverName}</strong>.</p>
      <p>Thank you,<br/>${approverName}</p>
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
      <p style="color: #9ca3af; font-size: 12px;">This is an automated message from the QA Sign-Off Automation System.</p>
    </div>
  `;
    const result = await sendEmail({
        to: [creatorEmail],
        subject: `Re: [Action Required] QA Sign-Off Approval - ${projectTitle}`,
        html,
        inReplyTo: inReplyToMessageId,
        references: inReplyToMessageId,
    });
    return result;
}
async function sendRejectionNotification(creatorEmail, creatorName, approverName, projectTitle, rejectionComments, inReplyToMessageId, checklistItems) {
    const checklistHtml = checklistItems && checklistItems.length > 0
        ? `<p><strong>Resubmission Checklist:</strong></p><ul>${checklistItems.map((item) => `<li>${item}</li>`).join('')}</ul>`
        : '';
    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #dc2626;">Sign-Off Rejected</h2>
      <p>Hi ${creatorName},</p>
      <p>Your QA Sign-Off document for <strong>${projectTitle}</strong> has been <strong style="color: #dc2626;">rejected</strong>.</p>
      <p>Rejected by <strong>${approverName}</strong>.</p>
      <p><strong>Comments:</strong></p>
      <div style="background-color: #f9fafb; border: 1px solid #e5e7eb; border-radius: 6px; padding: 12px; color: #374151;">
        ${rejectionComments || 'No comments provided'}
      </div>
      ${checklistHtml}
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
      <p style="color: #9ca3af; font-size: 12px;">This is an automated message from the QA Sign-Off Automation System.</p>
    </div>
  `;
    const result = await sendEmail({
        to: [creatorEmail],
        subject: `Re: [Action Required] QA Sign-Off Approval - ${projectTitle}`,
        html,
        inReplyTo: inReplyToMessageId,
        references: inReplyToMessageId,
    });
    return result;
}
async function sendReminderEmail(approverEmail, approverName, projectTitle, signoffId, reminderCount, riskLevel) {
    const approvalLink = `${process.env.APP_URL || 'http://localhost:3000'}/approvals/${signoffId}`;
    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #f59e0b;">⏰ Reminder: QA Sign-Off Pending Approval</h2>
      <p>Hello ${approverName},</p>
      <p>This is reminder #${reminderCount} that a QA Sign-Off document for <strong>${projectTitle}</strong> is awaiting your approval.</p>
      <a href="${approvalLink}" style="display: inline-block; padding: 12px 24px; background-color: #f59e0b; color: white; text-decoration: none; border-radius: 6px; margin: 16px 0;">
        Review & Approve Now
      </a>
      <p style="color: #6b7280; font-size: 14px;">If the button doesn't work, copy this link: ${approvalLink}</p>
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
      <p style="color: #9ca3af; font-size: 12px;">This is an automated reminder from the QA Sign-Off Automation System.</p>
    </div>
  `;
    const riskPrefix = riskLevel === 'high' ? '[HIGH RISK] ' : riskLevel === 'medium' ? '[MEDIUM RISK] ' : '';
    const result = await sendEmail({
        to: [approverEmail],
        subject: `${riskPrefix}[Reminder ${reminderCount}] QA Sign-Off Approval Pending - ${projectTitle}`,
        html,
    });
    return result;
}
async function sendHighRiskEscalationEmail(creatorEmail, creatorName, approverName, approverEmail, projectTitle, signoffId, reminderCount) {
    const approvalLink = `${process.env.APP_URL || 'http://localhost:3000'}/approvals/${signoffId}`;
    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #dc2626;">Escalation: High-Risk Sign-Off Pending</h2>
      <p>Hi ${creatorName},</p>
      <p>Your <strong>high-risk</strong> QA sign-off for <strong>${projectTitle}</strong> is still pending after ${reminderCount} reminder(s).</p>
      <p>Pending approver: <strong>${approverName}</strong> (${approverEmail}).</p>
      <a href="${approvalLink}" style="display: inline-block; padding: 12px 24px; background-color: #dc2626; color: white; text-decoration: none; border-radius: 6px; margin: 16px 0;">
        Open Approval Tracker
      </a>
      <p style="color: #6b7280; font-size: 14px;">If the button doesn't work, copy this link: ${approvalLink}</p>
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
      <p style="color: #9ca3af; font-size: 12px;">This is an automated escalation from the QA Sign-Off Automation System.</p>
    </div>
  `;
    return sendEmail({
        to: [creatorEmail],
        subject: `[Escalation][High Risk] QA Sign-Off Pending - ${projectTitle}`,
        html,
    });
}
