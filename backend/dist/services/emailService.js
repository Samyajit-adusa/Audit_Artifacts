"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sendEmail = sendEmail;
exports.sendApprovalRequest = sendApprovalRequest;
exports.sendApprovalNotification = sendApprovalNotification;
exports.sendRejectionNotification = sendRejectionNotification;
exports.sendResubmissionEmail = sendResubmissionEmail;
exports.sendReminderEmail = sendReminderEmail;
exports.sendHighRiskEscalationEmail = sendHighRiskEscalationEmail;
const nodemailer_1 = __importDefault(require("nodemailer"));
const dotenv_1 = __importDefault(require("dotenv"));
const logger_1 = require("./logger");
dotenv_1.default.config();
function normalizeEmailList(values) {
    if (!values || values.length === 0) {
        return [];
    }
    const seen = new Set();
    const normalized = [];
    for (const value of values) {
        const email = String(value || '').trim().toLowerCase();
        if (!email || seen.has(email)) {
            continue;
        }
        seen.add(email);
        normalized.push(email);
    }
    return normalized;
}
function sanitizeRecipients(to, cc) {
    const normalizedTo = normalizeEmailList(to);
    const toSet = new Set(normalizedTo);
    const normalizedCc = normalizeEmailList(cc).filter((email) => !toSet.has(email));
    return { to: normalizedTo, cc: normalizedCc };
}
function escapeHtml(value) {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
function normalizeSignatureHtml(signature) {
    const raw = String(signature || '').trim();
    if (!raw) {
        return '';
    }
    return escapeHtml(raw)
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map((line) => line.trimEnd())
        .join('<br/>');
}
function renderSignatureBlock(signature, fallbackName) {
    const rendered = normalizeSignatureHtml(signature);
    if (rendered) {
        return `
      <div style="margin-top: 20px; color: #374151; font-size: 14px; line-height: 1.5;">
        ${rendered}
      </div>
    `;
    }
    const fallback = String(fallbackName || '').trim();
    if (!fallback) {
        return '';
    }
    return `
    <p style="margin-top: 20px; color: #374151; font-size: 14px;">Thank you,<br/>${escapeHtml(fallback)}</p>
  `;
}
function normalizeMessageId(value) {
    const raw = String(value || '').trim();
    if (!raw) {
        return '';
    }
    if (raw.startsWith('<') && raw.endsWith('>')) {
        return raw;
    }
    return `<${raw.replace(/^<|>$/g, '')}>`;
}
function buildThreadHeaders(messageId) {
    const normalized = normalizeMessageId(messageId);
    if (!normalized) {
        return {};
    }
    return {
        inReplyTo: normalized,
        references: normalized,
    };
}
const TRANSIENT_SMTP_ERRORS = new Set([
    'ECONNRESET',
    'ETIMEDOUT',
    'ESOCKET',
    'ECONNREFUSED',
    'EPIPE',
    'EAI_AGAIN',
    'ENOTFOUND',
]);
const SMTP_CONNECTION_TIMEOUT_MS = Math.max(5000, Number(process.env.SMTP_CONNECTION_TIMEOUT_MS || '15000'));
const SMTP_GREETING_TIMEOUT_MS = Math.max(5000, Number(process.env.SMTP_GREETING_TIMEOUT_MS || '15000'));
const SMTP_SOCKET_TIMEOUT_MS = Math.max(10000, Number(process.env.SMTP_SOCKET_TIMEOUT_MS || '30000'));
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
        connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
        greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
        socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
        tls: {
            // S9: honour SMTP_REJECT_UNAUTHORIZED env var; default true in prod.
            // Set SMTP_REJECT_UNAUTHORIZED=false only for internal/dev SMTP relays.
            rejectUnauthorized: process.env.SMTP_REJECT_UNAUTHORIZED !== 'false',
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
        connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
        greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
        socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
        tls: {
            // S9: same setting for consistency
            rejectUnauthorized: process.env.SMTP_REJECT_UNAUTHORIZED !== 'false',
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
    const recipients = sanitizeRecipients(options.to, options.cc);
    const mailOptions = {
        from: options.from || process.env.SMTP_FROM || process.env.SMTP_USER,
        to: recipients.to.join(', '),
        cc: recipients.cc.length ? recipients.cc.join(', ') : undefined,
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
                logger_1.logger.warn('[Email] sendMail retry scheduled', {
                    attempt,
                    maxAttempts,
                    host,
                    code,
                    message,
                    delayMs,
                    toCount: recipients.to.length,
                    ccCount: recipients.cc.length,
                    subject: options.subject,
                });
                await sleep(delayMs);
            }
        }
    }
    throw lastError instanceof Error ? lastError : new Error('Failed to send email');
}
async function sendApprovalRequest(approverEmails, approverNames, projectTitle, documentPath, signoffId, creatorEmail, riskLevel, inReplyToMessageId, creatorSignature, ccEmails) {
    const approvalLink = `${process.env.APP_URL || 'http://localhost:3000'}/approvals/${signoffId}`;
    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">QA Sign-Off Approval Request</h2>
      <p>Hello,${approverNames.join(', ')}</p>
      <p>A QA Sign-Off document has been generated for <strong>${projectTitle}</strong> and requires your approval.</p>
      <p>Please review the attached document and approve or reject using the link below:</p>
      <a href="${approvalLink}" style="display: inline-block; padding: 12px 24px; background-color: #2563eb; color: white; text-decoration: none; border-radius: 6px; margin: 16px 0;">
        Review & Approve
      </a>
      <p style="color: #6b7280; font-size: 14px;">If the button doesn't work, copy this link: ${approvalLink}</p>
      ${renderSignatureBlock(creatorSignature)}
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
      <p style="color: #9ca3af; font-size: 12px;">This is an automated message from the QA Sign-Off Automation System.</p>
    </div>
  `;
    const riskPrefix = riskLevel && riskLevel !== 'low' ? `[${riskLevel.toUpperCase()} RISK] ` : '';
    const result = await sendEmail({
        to: approverEmails,
        cc: ccEmails,
        subject: `${riskPrefix}[Action Required] QA Sign-Off Approval - ${projectTitle}`,
        html,
        attachments: [{ filename: `SignOff_${projectTitle}.docx`, path: documentPath }],
        replyTo: creatorEmail,
        inReplyTo: inReplyToMessageId,
        references: inReplyToMessageId,
    });
    return result;
}
async function sendApprovalNotification(approverEmails, creatorEmail, creatorName, approverName, projectTitle, inReplyToMessageId, approverSignature, ccEmails) {
    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #16a34a;">✅ Sign-Off Approved</h2>
      <p>Hello ${creatorName},</p>
      <p>Your QA Sign-Off document for <strong>${projectTitle}</strong> has been <strong style="color: #16a34a;">approved</strong> by all designated approvers.</p>
      <p>Final approval was given by <strong>${approverName}</strong>.</p>
      ${renderSignatureBlock(approverSignature, approverName)}
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
      <p style="color: #9ca3af; font-size: 12px;">This is an automated message from the QA Sign-Off Automation System.</p>
    </div>
  `;
    //const mergedCc = [...approverEmails, ...(ccEmails || [])];
    const mergedCc = normalizeEmailList([
        ...approverEmails,
        ...(ccEmails || [])
    ]);
    const result = await sendEmail({
        to: [creatorEmail],
        cc: mergedCc,
        subject: `[Action Required] QA Sign-Off Approval - ${projectTitle}`,
        html,
        ...buildThreadHeaders(inReplyToMessageId),
    });
    // const result = await sendEmail({
    //   to: [creatorEmail],
    //   cc: approverEmails,
    //   subject: `[Approved] QA Sign-Off - ${projectTitle}`,
    //   html,
    //   ...buildThreadHeaders(inReplyToMessageId),
    // });
    return result;
}
async function sendRejectionNotification(approverEmails, creatorEmail, creatorName, approverName, projectTitle, rejectionComments, inReplyToMessageId, checklistItems, approverSignature, ccEmails) {
    const checklistHtml = checklistItems && checklistItems.length > 0
        ? `<p><strong>Resubmission Checklist:</strong></p><ul>${checklistItems.map((item) => `<li>${item}</li>`).join('')}</ul>`
        : '';
    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #dc2626;">Sign-Off Rejected</h2>
      <p>Hello ${creatorName},</p>
      <p>Your QA Sign-Off document for <strong>${projectTitle}</strong> has been <strong style="color: #dc2626;">rejected</strong>.</p>
      <p>Rejected by <strong>${approverName}</strong>.</p>
      <p><strong>Comments:</strong></p>
      <div style="background-color: #f9fafb; border: 1px solid #e5e7eb; border-radius: 6px; padding: 12px; color: #374151;">
        ${rejectionComments || 'No comments provided'}
      </div>
      ${checklistHtml}
      ${renderSignatureBlock(approverSignature, approverName)}
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
      <p style="color: #9ca3af; font-size: 12px;">This is an automated message from the QA Sign-Off Automation System.</p>
    </div>
  `;
    const mergedCc = normalizeEmailList([
        ...approverEmails,
        ...(ccEmails || [])
    ]);
    const result = await sendEmail({
        to: [creatorEmail],
        cc: mergedCc,
        subject: `[Action Required] QA Sign-Off Approval - ${projectTitle}`,
        html,
        ...buildThreadHeaders(inReplyToMessageId),
    });
    return result;
}
async function sendResubmissionEmail(approverEmails, approverNames, creatorName, projectTitle, signoffId, originalRejectionReason, resubmissionNotes, checklistItems, documentPath, inReplyToMessageId, creatorSignature, ccEmails) {
    const appUrl = process.env.APP_URL || 'http://localhost:3000';
    const approvalLink = `${appUrl}/approvals/${signoffId}`;
    const greeting = approverNames.length === 1
        ? `Hello ${escapeHtml(approverNames[0])},`
        : 'Hello Team,';
    const checklistHtml = checklistItems.length > 0
        ? `
      <h3 style="color: #166534; margin-top: 0;">Items Addressed:</h3>
      <ul style="margin: 0; padding-left: 20px;">
        ${checklistItems.map(item => `<li style="margin: 5px 0;">${item}</li>`).join('')}
      </ul>
    `
        : '';
    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">🔄 Sign-Off Document Resubmitted</h2>
      
      <p>${greeting}</p>
      
      <p><strong>${creatorName}</strong> has resubmitted the sign-off document for <strong>${projectTitle}</strong> after addressing your feedback.</p>
      
      <div style="background-color: #fef2f2; border-left: 4px solid #ef4444; padding: 15px; margin: 20px 0; border-radius: 4px;">
        <h3 style="margin-top: 0; color: #991b1b; font-size: 16px;">Original Rejection Reason:</h3>
        <p style="margin-bottom: 0; color: #7f1d1d;">${originalRejectionReason}</p>
      </div>
      
      <div style="background-color: #f0fdf4; border-left: 4px solid #22c55e; padding: 15px; margin: 20px 0; border-radius: 4px;">
        <h3 style="margin-top: 0; color: #166534; font-size: 16px;">Updates Made by ${creatorName}:</h3>
        <p style="color: #14532d;">${resubmissionNotes || 'The document has been updated based on your feedback.'}</p>
        ${checklistHtml}
      </div>
      
      <div style="margin: 30px 0;">
        <a href="${approvalLink}"
           style="background-color: #2563eb; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block; font-weight: 500;">
          Review Resubmission
        </a>
      </div>
      
      <p style="color: #6b7280; font-size: 14px;">If the button doesn't work, copy this link: ${approvalLink}</p>
      ${renderSignatureBlock(creatorSignature, creatorName)}
      
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
      <p style="color: #9ca3af; font-size: 12px;">This is an automated email from the QA Sign-Off System.</p>
    </div>
  `;
    return sendEmail({
        to: approverEmails,
        cc: ccEmails,
        subject: `[Resubmitted] QA Sign-Off: ${projectTitle}`,
        html,
        attachments: [{ filename: `SignOff_${projectTitle}_Resubmitted.docx`, path: documentPath }],
        ...buildThreadHeaders(inReplyToMessageId),
    });
}
async function sendReminderEmail(approverEmail, approverName, projectTitle, signoffId, reminderCount, riskLevel, inReplyToMessageId, ccEmails) {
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
        cc: ccEmails,
        subject: `${riskPrefix}[Reminder ${reminderCount}] QA Sign-Off Approval Pending - ${projectTitle}`,
        html,
        ...buildThreadHeaders(inReplyToMessageId),
    });
    return result;
}
async function sendHighRiskEscalationEmail(creatorEmail, creatorName, approverName, approverEmail, projectTitle, signoffId, reminderCount, inReplyToMessageId, ccEmails) {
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
        cc: ccEmails,
        subject: `[Escalation][High Risk] QA Sign-Off Pending - ${projectTitle}`,
        html,
        ...buildThreadHeaders(inReplyToMessageId),
    });
}
