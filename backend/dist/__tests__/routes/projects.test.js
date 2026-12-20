"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const supertest_1 = __importDefault(require("supertest"));
jest.mock('../../db-mysql', () => ({
    query: jest.fn(),
    generateId: jest.fn(() => 'new-project-id'),
}));
const projects_1 = require("../../routes/projects");
const db_mysql_1 = require("../../db-mysql");
const mockQuery = db_mysql_1.query;
function makeApp() {
    const app = (0, express_1.default)();
    app.use(express_1.default.json());
    app.use('/projects', projects_1.projectsRouter);
    return app;
}
describe('projectsRouter', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });
    it('GET /projects returns projects list', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'p1', name: 'P' }] });
        const response = await (0, supertest_1.default)(makeApp()).get('/projects');
        expect(response.status).toBe(200);
        expect(response.body).toEqual([{ id: 'p1', name: 'P' }]);
    });
    it('GET /projects/list/ids maps id labels', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ id: '1', prj_id: 'PRJ1', name: 'Alpha' }] });
        const response = await (0, supertest_1.default)(makeApp()).get('/projects/list/ids');
        expect(response.status).toBe(200);
        expect(response.body[0]).toEqual({ id: '1', prj_id: 'PRJ1', label: 'PRJ1 - Alpha' });
    });
    it('GET /projects/:id returns 404 when project missing', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });
        const response = await (0, supertest_1.default)(makeApp()).get('/projects/p-missing');
        expect(response.status).toBe(404);
        expect(response.body.error).toContain('Project not found');
    });
    it('POST /projects validates required fields', async () => {
        const response = await (0, supertest_1.default)(makeApp()).post('/projects').send({ name: '' });
        expect(response.status).toBe(400);
        expect(response.body.error).toContain('name and prj_id are required');
    });
    it('POST /projects creates a project', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'new-project-id', name: 'N' }] });
        const response = await (0, supertest_1.default)(makeApp()).post('/projects').send({ name: 'N', prj_id: 'PRJ001' });
        expect(response.status).toBe(201);
        expect(response.body.id).toBe('new-project-id');
        expect(mockQuery).toHaveBeenCalledTimes(2);
    });
    it('GET /projects/:id/approvers parses JSON approver payload', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ default_approvers: JSON.stringify([{ email: 'a@b.com' }]) }] });
        const response = await (0, supertest_1.default)(makeApp()).get('/projects/p1/approvers');
        expect(response.status).toBe(200);
        expect(response.body).toEqual([{ email: 'a@b.com' }]);
    });
});
