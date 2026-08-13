import express from 'express';
import request from 'supertest';

jest.mock('../../db-mysql', () => ({
  query: jest.fn(),
  generateId: jest.fn(() => 'new-user-id'),
}));

import { usersRouter } from '../../routes/users';
import { query } from '../../db-mysql';

const mockQuery = query as jest.MockedFunction<typeof query>;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/users', usersRouter);
  return app;
}

describe('usersRouter', () => {
  beforeEach(() => {
    mockQuery.mockReset();
  });

  it('GET /users rejects without requester userId', async () => {
    const response = await request(makeApp()).get('/users');

    expect(response.status).toBe(401);
    expect(response.body.error).toContain('Requester userId is required');
  });

  it('GET /users rejects non-manager users', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'u1', role: 'qa_engineer' }] } as never);

    const response = await request(makeApp()).get('/users?userId=u1');

    expect(response.status).toBe(403);
    expect(response.body.error).toContain('Only approvers or admins');
  });

  it('GET /users returns users for manager requester', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'a1', role: 'admin' }] } as never);
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'u2', name: 'User' }] } as never);

    const response = await request(makeApp()).get('/users?userId=a1');

    expect(response.status).toBe(200);
    expect(response.body).toEqual([{ id: 'u2', name: 'User' }]);
  });

  it('GET /users/me falls back to oldest user when no requester provided', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'fallback-user' }] } as never);
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'fallback-user', email: 'x@y.com' }] } as never);

    const response = await request(makeApp()).get('/users/me');

    expect(response.status).toBe(200);
    expect(response.body.id).toBe('fallback-user');
  });

  it('PUT /users/me validates empty name', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'u1' }] } as never);

    const response = await request(makeApp()).put('/users/me').send({ userId: 'u1', name: '   ' });

    expect(response.status).toBe(400);
    expect(response.body.error).toContain('Name cannot be empty');
  });

  it('PUT /users/me/signature validates max signature length', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'u1' }] } as never);

    const response = await request(makeApp())
      .put('/users/me/signature')
      .send({ userId: 'u1', signature: 'a'.repeat(4001) });

    expect(response.status).toBe(400);
    expect(response.body.error).toContain('Signature is too long');
  });

  it('POST /users blocks approver from assigning admin role', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'u-approver', role: 'approver' }] } as never);

    const response = await request(makeApp()).post('/users?userId=u-approver').send({
      name: 'Admin Candidate',
      email: 'candidate@example.com',
      role: 'admin',
    });

    expect(response.status).toBe(403);
    expect(response.body.error).toContain('Only admins can assign admin role');
  });
});
