"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.runReminderJob = runReminderJob;
const db_mysql_1 = require("../db-mysql");
const emailService_1 = require("../services/emailService");
const auditService_1 = require("../services/auditService");
const DEFAULT_MAX_REMINDERS = 3;
const HIGH_RISK_MAX_REMINDERS = 5;
const DEFAULT_REMINDER_INTERVAL_HOURS = 24;
const HIGH_RISK_ESCALATE_AT_REMINDER = 2;
function parseCcEmails(value) {
    if (!value) {
        return [];
    }
    try {
        const parsed = Array.isArray(value) ? value : JSON.parse(String(value));
        if (!Array.isArray(parsed)) {
            return [];
        }
        const seen = new Set();
        const emails = [];
        for (const entry of parsed) {
            const email = String(entry || '').trim().toLowerCase();
            if (!email || seen.has(email)) {
                continue;
            }
            seen.add(email);
            emails.push(email);
        }
        return emails;
    }
    catch {
        return [];
    }
}
async function runReminderJob() {
    try {
        // Load pending approvals and decide cadence by risk level.
        const result = await (0, db_mysql_1.query)(`SELECT a.id, a.approver_id, a.signoff_document_id, a.reminder_count, a.last_reminder_at, a.created_at,
            a.message_id as approval_message_id,
              s.sent_date as approval_request_sent_at,
              u.name as approver_name, u.email as approver_email,
              sd.project_title, sd.risk_level, sd.cc_emails, sd.thread_message_id,
              cu.name as creator_name, cu.email as creator_email
       FROM approvals a
       JOIN users u ON a.approver_id = u.id
       JOIN signoff_documents sd ON a.signoff_document_id = sd.id
       JOIN users cu ON sd.created_by = cu.id
       LEFT JOIN submissions s
         ON s.signoff_document_id = a.signoff_document_id
        AND LOWER(TRIM(s.sent_to_email)) = LOWER(TRIM(u.email))
       WHERE a.status = 'pending'
      `);
        let dueCount = 0;
        const nowMs = Date.now();
        const toMs = (value) => {
            if (!value) {
                return 0;
            }
            const normalized = String(value).replace(' ', 'T') + 'Z';
            const parsed = Date.parse(normalized);
            return Number.isNaN(parsed) ? 0 : parsed;
        };
        for (const approval of result.rows) {
            try {
                const riskLevel = (approval.risk_level || 'low').toLowerCase();
                const isHighRisk = riskLevel === 'high';
                const maxReminders = isHighRisk ? HIGH_RISK_MAX_REMINDERS : DEFAULT_MAX_REMINDERS;
                const intervalHours = DEFAULT_REMINDER_INTERVAL_HOURS;
                const reminderCount = Number(approval.reminder_count || 0);
                if (reminderCount >= maxReminders) {
                    continue;
                }
                const approvalRequestSentAtMs = toMs(approval.approval_request_sent_at);
                if (!approvalRequestSentAtMs) {
                    // Do not remind unless the original approval request email was actually sent.
                    continue;
                }
                const lastTouchMs = toMs(approval.last_reminder_at) || approvalRequestSentAtMs;
                const elapsedHours = lastTouchMs > 0 ? (nowMs - lastTouchMs) / (1000 * 60 * 60) : Number.MAX_SAFE_INTEGER;
                if (elapsedHours < intervalHours) {
                    continue;
                }
                dueCount += 1;
                const newReminderCount = reminderCount + 1;
                const ccEmails = parseCcEmails(approval.cc_emails);
                await (0, emailService_1.sendReminderEmail)(approval.approver_email, approval.approver_name, approval.project_title, approval.signoff_document_id, newReminderCount, riskLevel, String(approval.thread_message_id || approval.approval_message_id || ''), ccEmails);
                if (isHighRisk && newReminderCount === HIGH_RISK_ESCALATE_AT_REMINDER) {
                    await (0, emailService_1.sendHighRiskEscalationEmail)(approval.creator_email, approval.creator_name, approval.approver_name, approval.approver_email, approval.project_title, approval.signoff_document_id, newReminderCount, String(approval.thread_message_id || approval.approval_message_id || ''), ccEmails);
                    (0, auditService_1.logAuditEvent)({
                        eventType: 'approval.escalated',
                        entityType: 'signoff_document',
                        entityId: String(approval.signoff_document_id),
                        actorId: String(approval.approver_id),
                        metadata: {
                            reminderCount: newReminderCount,
                            creatorEmail: approval.creator_email,
                            approverEmail: approval.approver_email,
                            riskLevel,
                        },
                    });
                }
                (0, auditService_1.logAuditEvent)({
                    eventType: 'approval.reminder-sent',
                    entityType: 'signoff_document',
                    entityId: String(approval.signoff_document_id),
                    actorId: String(approval.approver_id),
                    metadata: {
                        reminderCount: newReminderCount,
                        approverEmail: approval.approver_email,
                        riskLevel,
                    },
                });
                // Update reminder tracking
                await (0, db_mysql_1.query)(`UPDATE approvals SET reminder_count = ?, last_reminder_at = CURRENT_TIMESTAMP WHERE id = ?`, [newReminderCount, approval.id]);
                console.log(`[Reminder Job] Sent reminder #${newReminderCount} (${riskLevel}) to ${approval.approver_email} for ${approval.project_title}`);
            }
            catch (emailError) {
                console.error(`[Reminder Job] Failed to send reminder to ${approval.approver_email}:`, emailError);
            }
        }
        console.log(`[Reminder Job] Found ${dueCount} pending approvals to remind`);
    }
    catch (error) {
        console.error('[Reminder Job] Error running reminder job:', error);
    }
}
