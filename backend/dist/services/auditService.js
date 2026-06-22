"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.logAuditEvent = logAuditEvent;
const db_1 = require("../db");
function logAuditEvent(input) {
    try {
        (0, db_1.query)(`INSERT INTO audit_events (id, event_type, entity_type, entity_id, actor_id, metadata)
       VALUES ($1, $2, $3, $4, $5, $6)`, [
            (0, db_1.generateId)(),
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
