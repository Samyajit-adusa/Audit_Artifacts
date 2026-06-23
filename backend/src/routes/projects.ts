import { Router, Request, Response } from 'express';
import { query, generateId } from '../db-mysql';

export const projectsRouter = Router();

// GET all projects
projectsRouter.get('/', async (_req: Request, res: Response) => {
  try {
    const result = await query(
      `SELECT p.*,
        (SELECT COUNT(*) FROM signoff_documents sd WHERE sd.project_id = p.id) as total_signoffs,
        (SELECT COUNT(*) FROM signoff_documents sd WHERE sd.project_id = p.id AND sd.status = 'pending_approval') as pending_approvals
      FROM projects p ORDER BY p.name`
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching projects:', error);
    res.status(500).json({ error: 'Failed to fetch projects' });
  }
});

// GET project IDs and names for dropdown selection
projectsRouter.get('/list/ids', async (_req: Request, res: Response) => {
  try {
    const result = await query(
      `SELECT id, prj_id, name
       FROM projects
       ORDER BY prj_id ASC`
    );
    const mapped = result.rows.map((row: Record<string, unknown>) => ({
      id: row.id,
      prj_id: row.prj_id,
      label: `${String(row.prj_id)} - ${String(row.name)}`,
    }));
    res.json(mapped);
  } catch (error) {
    console.error('Error fetching project IDs:', error);
    res.status(500).json({ error: 'Failed to fetch project IDs' });
  }
});

// GET single project
projectsRouter.get('/:id', async (req: Request, res: Response) => {
  try {
    const result = await query('SELECT * FROM projects WHERE id = ?', [req.params.id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Project not found' });
    }
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error fetching project:', error);
    res.status(500).json({ error: 'Failed to fetch project' });
  }
});

// POST create project
projectsRouter.post('/', async (req: Request, res: Response) => {
  const { name, prj_id, description, jira_project_key, jira_board_id, applications_under_test, default_approvers } = req.body;
  
  if (!name || !prj_id) {
    return res.status(400).json({ error: 'name and prj_id are required' });
  }

  try {
    const id = generateId();
    const result = await query(
      `INSERT INTO projects (id, name, prj_id, description, jira_project_key, jira_board_id, applications_under_test, default_approvers)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, name, prj_id, description, jira_project_key, jira_board_id, JSON.stringify(applications_under_test || []), JSON.stringify(default_approvers || [])]
    );
    const newProject = await query('SELECT * FROM projects WHERE id = ?', [id]);
    res.status(201).json(newProject.rows[0]);
  } catch (error) {
    console.error('Error creating project:', error);
    res.status(500).json({ error: 'Failed to create project' });
  }
});

// PUT update project
projectsRouter.put('/:id', async (req: Request, res: Response) => {
  const { name, description, jira_project_key, jira_board_id, applications_under_test, default_approvers } = req.body;

  try {
    await query(
      `UPDATE projects SET name = COALESCE(?, name), description = COALESCE(?, description),
       jira_project_key = COALESCE(?, jira_project_key), jira_board_id = COALESCE(?, jira_board_id),
       applications_under_test = COALESCE(?, applications_under_test),
       default_approvers = COALESCE(?, default_approvers)
       WHERE id = ?`,
      [name, description, jira_project_key, jira_board_id, JSON.stringify(applications_under_test), JSON.stringify(default_approvers), req.params.id]
    );
    const result = await query('SELECT * FROM projects WHERE id = ?', [req.params.id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Project not found' });
    }
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error updating project:', error);
    res.status(500).json({ error: 'Failed to update project' });
  }
});

// GET project approvers (suggested reviewers based on project config)
projectsRouter.get('/:id/approvers', async (req: Request, res: Response) => {
  try {
    const result = await query('SELECT default_approvers FROM projects WHERE id = ?', [req.params.id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Project not found' });
    }
    const rawDefaultApprovers = (result.rows[0].default_approvers as unknown);
    let approvers: unknown[] = [];

    if (Array.isArray(rawDefaultApprovers)) {
      approvers = rawDefaultApprovers;
    } else if (typeof rawDefaultApprovers === 'string') {
      const trimmed = rawDefaultApprovers.trim();
      if (trimmed) {
        try {
          const parsed = JSON.parse(trimmed);
          approvers = Array.isArray(parsed) ? parsed : [];
        } catch {
          approvers = [];
        }
      }
    }

    res.json(approvers);
  } catch (error) {
    console.error('Error fetching approvers:', error);
    res.status(500).json({ error: 'Failed to fetch approvers' });
  }
});
