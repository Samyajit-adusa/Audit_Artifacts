jest.mock('../../db-mysql', () => ({
  generateId: jest.fn(() => 'audit-id-1'),
  query: jest.fn(),
}));

import { logAuditEvent } from '../../services/auditService';
import { query } from '../../db-mysql';

const mockQuery = query as jest.MockedFunction<typeof query>;

describe('logAuditEvent', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('inserts audit event with serialized metadata', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] } as never);

    await logAuditEvent({
      eventType: 'created',
      entityType: 'signoff',
      entityId: 's-1',
      actorId: 'u-1',
      metadata: { key: 'value' },
    });

    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO audit_events'),
      ['audit-id-1', 'created', 'signoff', 's-1', 'u-1', JSON.stringify({ key: 'value' })]
    );
  });

  it('swallows errors and logs warning', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockQuery.mockRejectedValueOnce(new Error('db down'));

    await expect(
      logAuditEvent({ eventType: 'x', entityType: 'y', entityId: 'z' })
    ).resolves.toBeUndefined();

    expect(warnSpy).toHaveBeenCalledWith('[Audit] Failed to log event:', 'db down');
    warnSpy.mockRestore();
  });
});
