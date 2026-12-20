"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const supertest_1 = __importDefault(require("supertest"));
jest.mock('../../db-mysql', () => ({
    query: jest.fn(),
    generateId: jest.fn(() => 'new-user-id'),
}));
const users_1 = require("../../routes/users");
const db_mysql_1 = require("../../db-mysql");
const mockQuery = db_mysql_1.query;
function makeApp() {
    const app = (0, express_1.default)();
    app.use(express_1.default.json());
    app.use('/users', users_1.usersRouter);
    return app;
}
describe('usersRouter', () => {
    beforeEach(() => {
        mockQuery.mockReset();
    });
    it('GET /users rejects without requester userId', async () => {
        const response = await (0, supertest_1.default)(makeApp()).get('/users');
        expect(response.status).toBe(401);
        expect(response.body.error).toContain('Requester userId is required');
    });
    it('GET /users rejects non-manager users', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'u1', role: 'qa_engineer' }] });
        const response = await (0, supertest_1.default)(makeApp()).get('/users?userId=u1');
        expect(response.status).toBe(403);
        expect(response.body.error).toContain('Only approvers or admins');
    });
    it('GET /users returns users for manager requester', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'a1', role: 'admin' }] });
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'u2', name: 'User' }] });
        const response = await (0, supertest_1.default)(makeApp()).get('/users?userId=a1');
        expect(response.status).toBe(200);
        expect(response.body).toEqual([{ id: 'u2', name: 'User' }]);
    });
    it('GET /users/me falls back to oldest user when no requester provided', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'fallback-user' }] });
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'fallback-user', email: 'x@y.com' }] });
        const response = await (0, supertest_1.default)(makeApp()).get('/users/me');
        expect(response.status).toBe(200);
        expect(response.body.id).toBe('fallback-user');
    });
    it('PUT /users/me validates empty name', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'u1' }] });
        const response = await (0, supertest_1.default)(makeApp()).put('/users/me').send({ userId: 'u1', name: '   ' });
        expect(response.status).toBe(400);
        expect(response.body.error).toContain('Name cannot be empty');
    });
    it('PUT /users/me/signature validates max signature length', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'u1' }] });
        const response = await (0, supertest_1.default)(makeApp())
            .put('/users/me/signature')
            .send({ userId: 'u1', signature: 'a'.repeat(4001) });
        expect(response.status).toBe(400);
        expect(response.body.error).toContain('Signature is too long');
    });
    it('POST /users blocks approver from assigning admin role', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'u-approver', role: 'approver' }] });
        const response = await (0, supertest_1.default)(makeApp()).post('/users?userId=u-approver').send({
            name: 'Admin Candidate',
            email: 'candidate@example.com',
            role: 'admin',
        });
        expect(response.status).toBe(403);
        expect(response.body.error).toContain('Only admins can assign admin role');
    });
});
