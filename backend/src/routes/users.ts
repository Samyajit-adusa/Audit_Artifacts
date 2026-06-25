import { Router, Request, Response } from 'express';
import { generateId, query } from '../db-mysql';

export const usersRouter = Router();

type Role = 'qa_engineer' | 'approver' | 'admin';

function normalizeRole(value: unknown): Role | null {
  const role = String(value || '').trim().toLowerCase();
  if (role === 'qa_engineer' || role === 'approver' || role === 'admin') {
    return role;
  }
  return null;
}

function resolveRequesterId(req: Request): string {
  const queryUserId = String(req.query.userId || '').trim();
  const headerUserId = String(req.headers['x-user-id'] || '').trim();
  const bodyUserId = String((req.body as { userId?: string } | undefined)?.userId || '').trim();
  return queryUserId || headerUserId || bodyUserId;
}

async function requireManager(req: Request, res: Response): Promise<{ id: string; role: string } | null> {
  const requesterId = resolveRequesterId(req);
  if (!requesterId) {
    res.status(401).json({ error: 'Requester userId is required' });
    return null;
  }

  const requesterResult = await query('SELECT id, role FROM users WHERE id = ?', [requesterId]);
  if (requesterResult.rows.length === 0) {
    res.status(404).json({ error: 'Requester not found' });
    return null;
  }

  const requester = requesterResult.rows[0] as Record<string, unknown>;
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
usersRouter.get('/', async (req: Request, res: Response) => {
  try {
    const requester = await requireManager(req, res);
    if (!requester) {
      return;
    }

    const result = await query(
      `SELECT id, name, email, role, department, is_active, created_at
       FROM users
       ORDER BY created_at DESC`
    );

    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching users:', error);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
});

// GET approver/admin directory for selection lists
usersRouter.get('/approver-directory', async (_req: Request, res: Response) => {
  try {
    const result = await query(
      `SELECT id, name, email, role
       FROM users
       WHERE is_active = TRUE
         AND (
           LOWER(role) IN ('approver', 'admin', 'tester', 'data engineer', 'product owner', 'scrum master')
           OR id IN (SELECT DISTINCT approver_id FROM approvals)
         )
       ORDER BY name ASC, email ASC`
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching approver directory:', error);
    res.status(500).json({ error: 'Failed to fetch approver directory' });
  }
});

// POST create user or promote existing user by email (admin/approver only)
usersRouter.post('/', async (req: Request, res: Response) => {
  try {
    const requester = await requireManager(req, res);
    if (!requester) {
      return;
    }

    const { name, email, role, department } = req.body as {
      name?: string;
      email?: string;
      role?: string;
      department?: string;
    };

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

    const existingResult = await query('SELECT id, role FROM users WHERE email = ?', [normalizedEmail]);

    if (existingResult.rows.length > 0) {
      const existing = existingResult.rows[0] as Record<string, unknown>;
      const existingId = String(existing.id || '');

      if (requester.role === 'approver' && normalizedRole === 'admin') {
        return res.status(403).json({ error: 'Only admins can assign admin role' });
      }

      await query(
        `UPDATE users
         SET name = ?, role = ?, department = ?, is_active = TRUE
         WHERE id = ?`,
        [normalizedName, normalizedRole, normalizedDepartment, existingId]
      );

      const updated = await query(
        'SELECT id, name, email, role, department, is_active, created_at FROM users WHERE id = ?',
        [existingId]
      );
      return res.json({ upserted: true, user: updated.rows[0] });
    }

    const id = generateId();
    await query(
      `INSERT INTO users (id, name, email, role, department, is_active)
       VALUES (?, ?, ?, ?, ?, TRUE)`,
      [id, normalizedName, normalizedEmail, normalizedRole, normalizedDepartment]
    );

    const created = await query(
      'SELECT id, name, email, role, department, is_active, created_at FROM users WHERE id = ?',
      [id]
    );
    return res.status(201).json({ upserted: false, user: created.rows[0] });
  } catch (error) {
    console.error('Error creating/updating user:', error);
    res.status(500).json({ error: 'Failed to create/update user' });
  }
});

// PUT update user role (admin/approver only)
usersRouter.put('/:id/role', async (req: Request, res: Response) => {
  try {
    const requester = await requireManager(req, res);
    if (!requester) {
      return;
    }

    const targetUserId = String(req.params.id || '').trim();
    const normalizedRole = normalizeRole((req.body as { role?: string }).role);
    if (!targetUserId || !normalizedRole) {
      return res.status(400).json({ error: 'target user id and valid role are required' });
    }

    if (requester.role === 'approver' && normalizedRole === 'admin') {
      return res.status(403).json({ error: 'Only admins can assign admin role' });
    }

    const existingResult = await query('SELECT id, role FROM users WHERE id = ?', [targetUserId]);
    if (existingResult.rows.length === 0) {
      return res.status(404).json({ error: 'Target user not found' });
    }

    const existingRole = String((existingResult.rows[0] as Record<string, unknown>).role || '').toLowerCase();
    if (requester.role === 'approver' && existingRole === 'admin') {
      return res.status(403).json({ error: 'Approvers cannot modify admin users' });
    }

    if (requester.role === 'approver' && requester.id === targetUserId && normalizedRole !== 'approver') {
      return res.status(403).json({ error: 'Approvers cannot demote themselves' });
    }

    await query('UPDATE users SET role = ? WHERE id = ?', [normalizedRole, targetUserId]);
    const updated = await query(
      'SELECT id, name, email, role, department, is_active, created_at FROM users WHERE id = ?',
      [targetUserId]
    );

    res.json(updated.rows[0]);
  } catch (error) {
    console.error('Error updating user role:', error);
    res.status(500).json({ error: 'Failed to update user role' });
  }
});

// GET - Get a specific user by ID (for user switching)
usersRouter.get('/:id/details', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!id) {
      return res.status(400).json({ error: 'User ID is required' });
    }

    const result = await query(
      `SELECT id, name, email, role, department, is_active, created_at
       FROM users WHERE id = ?`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error fetching user details:', error);
    res.status(500).json({ error: 'Failed to fetch user details' });
  }
});
