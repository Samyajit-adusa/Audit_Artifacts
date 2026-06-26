"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.logAuditEvent = logAuditEvent;
const db_mysql_1 = require("../db-mysql");
async function logAuditEvent(input) {
    try {
        await (0, db_mysql_1.query)(`INSERT INTO audit_events (id, event_type, entity_type, entity_id, actor_id, metadata)
       VALUES (?, ?, ?, ?, ?, ?)`, [
            (0, db_mysql_1.generateId)(),
            input.eventType,
            input.entityType,
            input.entityId,
            input.actorId || null,
            JSON.stringify(input.metadata || {}),
        ]);
    }
    catch (error) {
        console.warn('[Audit] Failed to log event:', error.message);
    }
}
