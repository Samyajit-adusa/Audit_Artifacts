"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const dotenv_1 = __importDefault(require("dotenv"));
const node_cron_1 = __importDefault(require("node-cron"));
const projects_1 = require("./routes/projects");
const signoff_1 = require("./routes/signoff");
const approvals_1 = require("./routes/approvals");
const reminderJob_1 = require("./jobs/reminderJob");
const db_1 = require("./db");
const path_1 = __importDefault(require("path"));
dotenv_1.default.config({ path: path_1.default.resolve(__dirname, '..', '..', '.env') });
// Initialize SQLite database and schema
(0, db_1.initializeDatabase)();
console.log('Database initialized (SQLite)');
const app = (0, express_1.default)();
const PORT = process.env.PORT || 3001;
// Middleware
app.use((0, cors_1.default)());
app.use(express_1.default.json());
// Health check
app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});
// Current user endpoint (returns the first/default user with approver status)
app.get('/api/users/me', (_req, res) => {
    const result = (0, db_1.query)('SELECT * FROM users LIMIT 1');
    if (result.rows.length === 0) {
        return res.status(404).json({ error: 'No user found' });
    }
    const user = result.rows[0];
    // Check if user has any approval records (makes them an approver)
    const approvalCheck = (0, db_1.query)('SELECT COUNT(*) as count FROM approvals WHERE approver_id = $1', [user.id]);
    const isApprover = Number(approvalCheck.rows[0].count) > 0 || user.role === 'approver' || user.role === 'admin';
    res.json({ ...user, is_approver: isApprover });
});
// Routes
app.use('/api/projects', projects_1.projectsRouter);
app.use('/api/signoff', signoff_1.signoffRouter);
app.use('/api/approvals', approvals_1.approvalsRouter);
// Scheduled reminder job - runs every hour
node_cron_1.default.schedule('0 * * * *', async () => {
    console.log('[Reminder Job] Running approval reminder check...');
    await (0, reminderJob_1.runReminderJob)();
});
// Start server
app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
// Graceful shutdown
process.on('SIGTERM', () => {
    db_1.db.close();
    process.exit(0);
});
exports.default = app;
