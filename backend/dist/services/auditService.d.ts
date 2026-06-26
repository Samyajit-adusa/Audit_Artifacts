interface AuditEventInput {
    eventType: string;
    entityType: string;
    entityId: string;
    actorId?: string;
    metadata?: Record<string, unknown>;
}
export declare function logAuditEvent(input: AuditEventInput): Promise<void>;
export {};
