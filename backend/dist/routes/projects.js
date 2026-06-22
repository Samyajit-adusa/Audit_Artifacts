"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.projectsRouter = void 0;
const express_1 = require("express");
const db_1 = require("../db");
exports.projectsRouter = (0, express_1.Router)();
// GET all projects
exports.projectsRouter.get('/', async (_req, res) => {
    try {
        const result = (0, db_1.query)(`SELECT p.*,
        (SELECT COUNT(*) FROM signoff_documents sd WHERE sd.project_id = p.id) as total_signoffs,
        (SELECT COUNT(*) FROM signoff_documents sd WHERE sd.project_id = p.id AND sd.status = 'pending_approval') as pending_approvals
      FROM projects p ORDER BY p.name`);
        res.json(result.rows);
    }
    catch (error) {
        console.error('Error fetching projects:', error);
        res.status(500).json({ error: 'Failed to fetch projects' });
    }
});
// GET single project
exports.projectsRouter.get('/:id', async (req, res) => {
    try {
        const result = (0, db_1.query)('SELECT * FROM projects WHERE id = $1', [req.params.id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Project not found' });
        }
        res.json(result.rows[0]);
    }
    catch (error) {
        console.error('Error fetching project:', error);
        res.status(500).json({ error: 'Failed to fetch project' });
    }
});
// POST create project
exports.projectsRouter.post('/', async (req, res) => {
    const { name, prj_id, description, jira_project_key, jira_board_id, applications_under_test, default_approvers } = req.body;
    if (!name || !prj_id) {
        return res.status(400).json({ error: 'name and prj_id are required' });
    }
    try {
        const id = (0, db_1.generateId)();
        const result = (0, db_1.query)(`INSERT INTO projects (id, name, prj_id, description, jira_project_key, jira_board_id, applications_under_test, default_approvers) 
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`, [id, name, prj_id, description, jira_project_key, jira_board_id, JSON.stringify(applications_under_test || []), JSON.stringify(default_approvers || [])]);
        res.status(201).json(result.rows[0]);
    }
    catch (error) {
        console.error('Error creating project:', error);
        res.status(500).json({ error: 'Failed to create project' });
    }
});
// PUT update project
exports.projectsRouter.put('/:id', async (req, res) => {
    const { name, description, jira_project_key, jira_board_id, applications_under_test, default_approvers } = req.body;
    try {
        const result = (0, db_1.query)(`UPDATE projects SET name = COALESCE($1, name), description = COALESCE($2, description), 
       jira_project_key = COALESCE($3, jira_project_key), jira_board_id = COALESCE($4, jira_board_id),
       applications_under_test = COALESCE($5, applications_under_test), 
       default_approvers = COALESCE($6, default_approvers),
       updated_at = datetime('now')
       WHERE id = $7 RETURNING *`, [name, description, jira_project_key, jira_board_id, JSON.stringify(applications_under_test), JSON.stringify(default_approvers), req.params.id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Project not found' });
        }
        res.json(result.rows[0]);
    }
    catch (error) {
        console.error('Error updating project:', error);
        res.status(500).json({ error: 'Failed to update project' });
    }
});
// GET project approvers (suggested reviewers based on project config)
exports.projectsRouter.get('/:id/approvers', async (req, res) => {
    try {
        const result = (0, db_1.query)('SELECT default_approvers FROM projects WHERE id = $1', [req.params.id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Project not found' });
        }
        const approvers = JSON.parse(result.rows[0].default_approvers || '[]');
        res.json(approvers);
    }
    catch (error) {
        console.error('Error fetching approvers:', error);
        res.status(500).json({ error: 'Failed to fetch approvers' });
    }
});
