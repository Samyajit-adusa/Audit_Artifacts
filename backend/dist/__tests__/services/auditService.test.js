"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
jest.mock('../../db-mysql', () => ({
    generateId: jest.fn(() => 'audit-id-1'),
    query: jest.fn(),
}));
const auditService_1 = require("../../services/auditService");
const db_mysql_1 = require("../../db-mysql");
const mockQuery = db_mysql_1.query;
describe('logAuditEvent', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });
    it('inserts audit event with serialized metadata', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });
        await (0, auditService_1.logAuditEvent)({
            eventType: 'created',
            entityType: 'signoff',
            entityId: 's-1',
            actorId: 'u-1',
            metadata: { key: 'value' },
        });
        expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO audit_events'), ['audit-id-1', 'created', 'signoff', 's-1', 'u-1', JSON.stringify({ key: 'value' })]);
    });
    it('swallows errors and logs warning', async () => {
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        mockQuery.mockRejectedValueOnce(new Error('db down'));
        await expect((0, auditService_1.logAuditEvent)({ eventType: 'x', entityType: 'y', entityId: 'z' })).resolves.toBeUndefined();
        expect(warnSpy).toHaveBeenCalledWith('[Audit] Failed to log event:', 'db down');
        warnSpy.mockRestore();
    });
});
