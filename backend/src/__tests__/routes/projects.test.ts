import express from 'express';
import request from 'supertest';

jest.mock('../../db-mysql', () => ({
  query: jest.fn(),
  generateId: jest.fn(() => 'new-project-id'),
}));

import { projectsRouter } from '../../routes/projects';
import { query } from '../../db-mysql';

const mockQuery = query as jest.MockedFunction<typeof query>;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/projects', projectsRouter);
  return app;
}

describe('projectsRouter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('GET /projects returns projects list', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'p1', name: 'P' }] } as never);

    const response = await request(makeApp()).get('/projects');

    expect(response.status).toBe(200);
    expect(response.body).toEqual([{ id: 'p1', name: 'P' }]);
  });

  it('GET /projects/list/ids maps id labels', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: '1', prj_id: 'PRJ1', name: 'Alpha' }] } as never);

    const response = await request(makeApp()).get('/projects/list/ids');

    expect(response.status).toBe(200);
    expect(response.body[0]).toEqual({ id: '1', prj_id: 'PRJ1', label: 'PRJ1 - Alpha' });
  });

  it('GET /projects/:id returns 404 when project missing', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] } as never);

    const response = await request(makeApp()).get('/projects/p-missing');

    expect(response.status).toBe(404);
    expect(response.body.error).toContain('Project not found');
  });

  it('POST /projects validates required fields', async () => {
    const response = await request(makeApp()).post('/projects').send({ name: '' });

    expect(response.status).toBe(400);
    expect(response.body.error).toContain('name and prj_id are required');
  });

  it('POST /projects creates a project', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] } as never);
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'new-project-id', name: 'N' }] } as never);

    const response = await request(makeApp()).post('/projects').send({ name: 'N', prj_id: 'PRJ001' });

    expect(response.status).toBe(201);
    expect(response.body.id).toBe('new-project-id');
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  it('GET /projects/:id/approvers parses JSON approver payload', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ default_approvers: JSON.stringify([{ email: 'a@b.com' }]) }] } as never);

    const response = await request(makeApp()).get('/projects/p1/approvers');

    expect(response.status).toBe(200);
    expect(response.body).toEqual([{ email: 'a@b.com' }]);
  });
});
