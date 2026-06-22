import { generateId, query } from '../db-mysql';

interface AuditEventInput {
  eventType: string;
  entityType: string;
  entityId: string;
  actorId?: string;
  metadata?: Record<string, unknown>;
}

export async function logAuditEvent(input: AuditEventInput): Promise<void> {
  try {
    await query(
      `INSERT INTO audit_events (id, event_type, entity_type, entity_id, actor_id, metadata)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        generateId(),
        input.eventType,
        input.entityType,
        input.entityId,
        input.actorId || null,
        JSON.stringify(input.metadata || {}),
      ]
    );
  } catch (error) {
    console.warn('[Audit] Failed to log event:', (error as Error).message);
  }
}
