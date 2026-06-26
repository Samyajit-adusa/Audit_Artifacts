"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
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
const users_1 = require("./routes/users");
const reminderJob_1 = require("./jobs/reminderJob");
const db_mysql_1 = require("./db-mysql");
const path_1 = __importDefault(require("path"));
dotenv_1.default.config({ path: path_1.default.resolve(__dirname, '..', '..', '.env') });
// Initialize MySQL database and schema
(0, db_mysql_1.initializeDatabase)()
    .then(() => {
    console.log('Database initialized (MySQL)');
})
    .catch(async (err) => {
    console.error('Failed to initialize database:', err);
    try {
        const { closeDatabase } = await Promise.resolve().then(() => __importStar(require('./db-mysql')));
        await closeDatabase();
    }
    catch (closeErr) {
        console.error('Error closing database on init failure:', closeErr);
    }
    process.exit(1);
});
const app = (0, express_1.default)();
const PORT = process.env.PORT || 3001;
// Middleware
app.use((0, cors_1.default)());
app.use(express_1.default.json());
// Health check
app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});
// Current user endpoint (supports switched user via x-user-id or userId query)
app.get('/api/users/me', async (req, res) => {
    try {
        const queryUserId = String(req.query.userId || '').trim();
        const headerUserId = String(req.headers['x-user-id'] || '').trim();
        const requestedUserId = queryUserId || headerUserId;
        const result = requestedUserId
            ? await (0, db_mysql_1.query)('SELECT * FROM users WHERE id = ? LIMIT 1', [requestedUserId])
            : await (0, db_mysql_1.query)('SELECT * FROM users LIMIT 1');
        if (result.rows.length === 0) {
            return res.status(404).json({ error: requestedUserId ? 'Requested user not found' : 'No user found' });
        }
        const user = result.rows[0];
        // Check if user has any approval records (makes them an approver)
        const approvalCheck = await (0, db_mysql_1.query)('SELECT COUNT(*) as count FROM approvals WHERE approver_id = ?', [user.id]);
        if (approvalCheck.rows.length === 0) {
            return res.status(500).json({ error: 'Invalid approval check result' });
        }
        const isApprover = Number(approvalCheck.rows[0].count) > 0 || user.role === 'approver' || user.role === 'admin';
        res.json({ ...user, is_approver: isApprover });
    }
    catch (error) {
        console.error('Error fetching user:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});
// Routes
app.use('/api/projects', projects_1.projectsRouter);
app.use('/api/signoff', signoff_1.signoffRouter);
app.use('/api/approvals', approvals_1.approvalsRouter);
app.use('/api/users', users_1.usersRouter);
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
process.on('SIGTERM', async () => {
    try {
        const { closeDatabase } = await Promise.resolve().then(() => __importStar(require('./db-mysql')));
        await closeDatabase();
    }
    catch (error) {
        console.error('Error during graceful shutdown:', error);
    }
    process.exit(0);
});
exports.default = app;
