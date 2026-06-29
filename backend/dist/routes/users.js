"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.usersRouter = void 0;
const express_1 = require("express");
const db_mysql_1 = require("../db-mysql");
exports.usersRouter = (0, express_1.Router)();
function normalizeRole(value) {
    const role = String(value || '').trim().toLowerCase();
    if (role === 'qa_engineer' || role === 'approver' || role === 'admin') {
        return role;
    }
    return null;
}
function resolveRequesterId(req) {
    const queryUserId = String(req.query.userId || '').trim();
    const headerUserId = String(req.headers['x-user-id'] || '').trim();
    const bodyUserId = String(req.body?.userId || '').trim();
    return queryUserId || headerUserId || bodyUserId;
}
async function resolveSelfUserId(req) {
    const requesterId = resolveRequesterId(req);
    if (requesterId) {
        return requesterId;
    }
    const fallbackResult = await (0, db_mysql_1.query)('SELECT id FROM users ORDER BY created_at ASC LIMIT 1');
    if (fallbackResult.rows.length === 0) {
        return '';
    }
    return String(fallbackResult.rows[0].id || '').trim();
}
async function requireManager(req, res) {
    const requesterId = resolveRequesterId(req);
    if (!requesterId) {
        res.status(401).json({ error: 'Requester userId is required' });
        return null;
    }
    const requesterResult = await (0, db_mysql_1.query)('SELECT id, role FROM users WHERE id = ?', [requesterId]);
    if (requesterResult.rows.length === 0) {
        res.status(404).json({ error: 'Requester not found' });
        return null;
    }
    const requester = requesterResult.rows[0];
    const requesterRole = String(requester.role || '').toLowerCase();
    if (requesterRole !== 'admin' && requesterRole !== 'approver') {
        res.status(403).json({ error: 'Only approvers or admins can manage users' });
        return null;
    }
    return {
        id: String(requester.id || ''),
        role: requesterRole,
    };
}
// GET users (admin/approver only)
exports.usersRouter.get('/', async (req, res) => {
    try {
        const requester = await requireManager(req, res);
        if (!requester) {
            return;
        }
        const result = await (0, db_mysql_1.query)(`SELECT id, name, email, role, department, is_active, created_at
       FROM users
       ORDER BY created_at DESC`);
        res.json(result.rows);
    }
    catch (error) {
        console.error('Error fetching users:', error);
        res.status(500).json({ error: 'Failed to fetch users' });
    }
});
// GET approver/admin directory for selection lists
exports.usersRouter.get('/approver-directory', async (_req, res) => {
    try {
        const result = await (0, db_mysql_1.query)(`SELECT id, name, email, role
       FROM users
       WHERE is_active = TRUE
         AND (
           LOWER(role) IN ('approver', 'admin', 'tester', 'data engineer', 'product owner', 'scrum master')
           OR id IN (SELECT DISTINCT approver_id FROM approvals)
         )
       ORDER BY name ASC, email ASC`);
        res.json(result.rows);
    }
    catch (error) {
        console.error('Error fetching approver directory:', error);
        res.status(500).json({ error: 'Failed to fetch approver directory' });
    }
});
// GET current user's full profile (supports switched user context)
exports.usersRouter.get('/me', async (req, res) => {
    try {
        const requesterId = await resolveSelfUserId(req);
        if (!requesterId) {
            return res.status(404).json({ error: 'No user found' });
        }
        const result = await (0, db_mysql_1.query)(`SELECT id, name, email, role, department, email_signature, is_active, created_at
       FROM users
       WHERE id = ?
       LIMIT 1`, [requesterId]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'User not found' });
        }
        res.json(result.rows[0]);
    }
    catch (error) {
        console.error('Error fetching user profile:', error);
        return res.status(500).json({ error: 'Failed to fetch user profile' });
    }
});
// PUT current user's profile (supports switched user context)
exports.usersRouter.put('/me', async (req, res) => {
    try {
        const requesterId = await resolveSelfUserId(req);
        if (!requesterId) {
            return res.status(404).json({ error: 'No user found' });
        }
        const { name, email_signature, department } = req.body;
        const updates = [];
        const values = [];
        if (name !== undefined) {
            const normalizedName = String(name).trim();
            if (!normalizedName) {
                return res.status(400).json({ error: 'Name cannot be empty' });
            }
            updates.push('name = ?');
            values.push(normalizedName);
        }
        if (email_signature !== undefined) {
            const signature = String(email_signature).trim();
            if (signature.length > 4000) {
                return res.status(400).json({ error: 'Signature is too long (max 4000 characters)' });
            }
            updates.push('email_signature = ?');
            values.push(signature);
        }
        if (department !== undefined) {
            const normalizedDept = String(department).trim() || null;
            updates.push('department = ?');
            values.push(normalizedDept);
        }
        if (updates.length === 0) {
            return res.status(400).json({ error: 'No fields to update' });
        }
        values.push(requesterId);
        const updateQuery = `UPDATE users SET ${updates.join(', ')} WHERE id = ?`;
        await (0, db_mysql_1.query)(updateQuery, values);
        const result = await (0, db_mysql_1.query)(`SELECT id, name, email, role, department, email_signature, is_active, created_at
       FROM users
       WHERE id = ?`, [requesterId]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'User not found' });
        }
        return res.json(result.rows[0]);
    }
    catch (error) {
        console.error('Error updating user profile:', error);
        return res.status(500).json({ error: 'Failed to update user profile' });
    }
});
// GET current user's email signature (supports switched user context)
exports.usersRouter.get('/me/signature', async (req, res) => {
    try {
        const requesterId = await resolveSelfUserId(req);
        if (!requesterId) {
            return res.status(404).json({ error: 'No user found' });
        }
        const result = await (0, db_mysql_1.query)(`SELECT id, name, email, email_signature
       FROM users
       WHERE id = ?
       LIMIT 1`, [requesterId]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'User not found' });
        }
        const user = result.rows[0];
        return res.json({
            userId: String(user.id || ''),
            name: String(user.name || ''),
            email: String(user.email || ''),
            signature: String(user.email_signature || ''),
        });
    }
    catch (error) {
        console.error('Error fetching user signature:', error);
        return res.status(500).json({ error: 'Failed to fetch signature' });
    }
});
// PUT current user's email signature (supports switched user context)
exports.usersRouter.put('/me/signature', async (req, res) => {
    try {
        const requesterId = await resolveSelfUserId(req);
        if (!requesterId) {
            return res.status(404).json({ error: 'No user found' });
        }
        const signatureRaw = String(req.body?.signature || '');
        const signature = signatureRaw.trim();
        if (signature.length > 4000) {
            return res.status(400).json({ error: 'Signature is too long (max 4000 characters)' });
        }
        const exists = await (0, db_mysql_1.query)('SELECT id FROM users WHERE id = ? LIMIT 1', [requesterId]);
        if (exists.rows.length === 0) {
            return res.status(404).json({ error: 'User not found' });
        }
        await (0, db_mysql_1.query)('UPDATE users SET email_signature = ? WHERE id = ?', [signature, requesterId]);
        return res.json({
            userId: requesterId,
            signature,
            message: 'Signature updated successfully',
        });
    }
    catch (error) {
        console.error('Error updating user signature:', error);
        return res.status(500).json({ error: 'Failed to update signature' });
    }
});
// POST create user or promote existing user by email (admin/approver only)
exports.usersRouter.post('/', async (req, res) => {
    try {
        const requester = await requireManager(req, res);
        if (!requester) {
            return;
        }
        const { name, email, role, department } = req.body;
        const normalizedName = String(name || '').trim();
        const normalizedEmail = String(email || '').trim().toLowerCase();
        const normalizedRole = normalizeRole(role);
        const normalizedDepartment = String(department || '').trim() || null;
        if (!normalizedName || !normalizedEmail || !normalizedRole) {
            return res.status(400).json({ error: 'name, email, and valid role are required' });
        }
        // Approver cannot create/assign admin users
        if (requester.role === 'approver' && normalizedRole === 'admin') {
            return res.status(403).json({ error: 'Only admins can assign admin role' });
        }
        const existingResult = await (0, db_mysql_1.query)('SELECT id, role FROM users WHERE email = ?', [normalizedEmail]);
        if (existingResult.rows.length > 0) {
            const existing = existingResult.rows[0];
            const existingId = String(existing.id || '');
            if (requester.role === 'approver' && normalizedRole === 'admin') {
                return res.status(403).json({ error: 'Only admins can assign admin role' });
            }
            await (0, db_mysql_1.query)(`UPDATE users
         SET name = ?, role = ?, department = ?, is_active = TRUE
         WHERE id = ?`, [normalizedName, normalizedRole, normalizedDepartment, existingId]);
            const updated = await (0, db_mysql_1.query)('SELECT id, name, email, role, department, is_active, created_at FROM users WHERE id = ?', [existingId]);
            return res.json({ upserted: true, user: updated.rows[0] });
        }
        const id = (0, db_mysql_1.generateId)();
        await (0, db_mysql_1.query)(`INSERT INTO users (id, name, email, role, department, is_active)
       VALUES (?, ?, ?, ?, ?, TRUE)`, [id, normalizedName, normalizedEmail, normalizedRole, normalizedDepartment]);
        const created = await (0, db_mysql_1.query)('SELECT id, name, email, role, department, is_active, created_at FROM users WHERE id = ?', [id]);
        return res.status(201).json({ upserted: false, user: created.rows[0] });
    }
    catch (error) {
        console.error('Error creating/updating user:', error);
        res.status(500).json({ error: 'Failed to create/update user' });
    }
});
// PUT update user role (admin/approver only)
exports.usersRouter.put('/:id/role', async (req, res) => {
    try {
        const requester = await requireManager(req, res);
        if (!requester) {
            return;
        }
        const targetUserId = String(req.params.id || '').trim();
        const normalizedRole = normalizeRole(req.body.role);
        if (!targetUserId || !normalizedRole) {
            return res.status(400).json({ error: 'target user id and valid role are required' });
        }
        if (requester.role === 'approver' && normalizedRole === 'admin') {
            return res.status(403).json({ error: 'Only admins can assign admin role' });
        }
        const existingResult = await (0, db_mysql_1.query)('SELECT id, role FROM users WHERE id = ?', [targetUserId]);
        if (existingResult.rows.length === 0) {
            return res.status(404).json({ error: 'Target user not found' });
        }
        const existingRole = String(existingResult.rows[0].role || '').toLowerCase();
        if (requester.role === 'approver' && existingRole === 'admin') {
            return res.status(403).json({ error: 'Approvers cannot modify admin users' });
        }
        if (requester.role === 'approver' && requester.id === targetUserId && normalizedRole !== 'approver') {
            return res.status(403).json({ error: 'Approvers cannot demote themselves' });
        }
        await (0, db_mysql_1.query)('UPDATE users SET role = ? WHERE id = ?', [normalizedRole, targetUserId]);
        const updated = await (0, db_mysql_1.query)('SELECT id, name, email, role, department, is_active, created_at FROM users WHERE id = ?', [targetUserId]);
        res.json(updated.rows[0]);
    }
    catch (error) {
        console.error('Error updating user role:', error);
        res.status(500).json({ error: 'Failed to update user role' });
    }
});
// GET - Get a specific user by ID (for user switching)
exports.usersRouter.get('/:id/details', async (req, res) => {
    try {
        const { id } = req.params;
        if (!id) {
            return res.status(400).json({ error: 'User ID is required' });
        }
        const result = await (0, db_mysql_1.query)(`SELECT id, name, email, role, department, is_active, created_at
       FROM users WHERE id = ?`, [id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'User not found' });
        }
        res.json(result.rows[0]);
    }
    catch (error) {
        console.error('Error fetching user details:', error);
        res.status(500).json({ error: 'Failed to fetch user details' });
    }
});
