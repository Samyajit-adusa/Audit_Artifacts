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
const helmet_1 = __importDefault(require("helmet"));
const express_rate_limit_1 = __importDefault(require("express-rate-limit"));
const dotenv_1 = __importDefault(require("dotenv"));
const node_cron_1 = __importDefault(require("node-cron"));
const projects_1 = require("./routes/projects");
const signoff_1 = require("./routes/signoff");
const approvals_1 = require("./routes/approvals");
const users_1 = require("./routes/users");
const sitProof_1 = require("./routes/sitProof");
const reminderJob_1 = require("./jobs/reminderJob");
const db_mysql_1 = require("./db-mysql");
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const logger_1 = require("./services/logger");
const sharePointTemplateService_1 = require("./services/sharePointTemplateService");
dotenv_1.default.config({ path: path_1.default.resolve(__dirname, '..', '..', '.env') });
// Initialize MySQL database and schema
(0, db_mysql_1.initializeDatabase)()
    .then(() => {
    logger_1.logger.info('Database initialized (MySQL)');
})
    .catch(async (err) => {
    logger_1.logger.error('Failed to initialize database', err);
    try {
        const { closeDatabase } = await Promise.resolve().then(() => __importStar(require('./db-mysql')));
        await closeDatabase();
    }
    catch (closeErr) {
        logger_1.logger.error('Error closing database on init failure', closeErr);
    }
    process.exit(1);
});
const app = (0, express_1.default)();
const PORT = process.env.PORT || 3001;
async function initializeTemplateSystem() {
    const shouldPreload = String(process.env.TEMPLATE_PRELOAD_ON_STARTUP || 'true').toLowerCase() !== 'false';
    if (!shouldPreload) {
        logger_1.logger.info('[Template] Startup preload disabled by TEMPLATE_PRELOAD_ON_STARTUP');
        return;
    }
    try {
        logger_1.logger.info('[Template] Initializing template system');
        await (0, sharePointTemplateService_1.preloadTemplateCache)();
        const { path: templatePath, source } = await (0, sharePointTemplateService_1.loadTemplateFromSharePoint)({
            fallbackToLocal: true,
        });
        const validation = await (0, sharePointTemplateService_1.validateTemplateStructure)(templatePath);
        if (!validation.valid) {
            throw new Error(`Template validation failed: ${String(validation.missingFields || []).trim()}`);
        }
        logger_1.logger.info('[Template] Template system initialized', {
            source,
            templatePath,
            placeholderCount: validation.placeholders.size,
        });
    }
    catch (error) {
        logger_1.logger.error('[Template] Template initialization failed (continuing with runtime fallback)', {
            message: error.message,
        });
    }
}
// Middleware
app.use((0, helmet_1.default)()); // SAST-05: security headers (X-Frame-Options, CSP, HSTS, etc.)
app.use((0, cors_1.default)({
    origin: process.env.APP_URL || 'http://localhost:3000',
    credentials: true,
})); // SAST-03: restrict CORS to known origin
app.use(express_1.default.json({ limit: '1mb' })); // SAST-08: body size limit
app.use(express_1.default.urlencoded({ extended: true, limit: '1mb' }));
// SAST-04: rate limiting
const globalLimiter = (0, express_rate_limit_1.default)({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 200,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please try again later.' },
});
const generateLimiter = (0, express_rate_limit_1.default)({
    windowMs: 60 * 1000, // 1 minute
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Document generation rate limit exceeded. Please wait before generating again.' },
});
app.use('/api/', globalLimiter);
app.use('/api/signoff/generate', generateLimiter);
app.use((req, res, next) => {
    const start = Date.now();
    const requestId = String(req.headers['x-request-id'] || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    res.setHeader('x-request-id', requestId);
    req.requestId = requestId;
    logger_1.logger.debug('Incoming request', {
        requestId,
        method: req.method,
        path: req.originalUrl,
        query: req.query,
    });
    res.on('finish', () => {
        logger_1.logger.debug('Request completed', {
            requestId,
            method: req.method,
            path: req.originalUrl,
            statusCode: res.statusCode,
            durationMs: Date.now() - start,
        });
    });
    next();
});
// Health check
app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});
app.get('/health/template-status', async (_req, res) => {
    try {
        const { path: templatePath, source } = await (0, sharePointTemplateService_1.loadTemplateFromSharePoint)({
            fallbackToLocal: true,
        });
        const validation = await (0, sharePointTemplateService_1.validateTemplateStructure)(templatePath);
        return res.json({
            status: validation.valid ? 'healthy' : 'warning',
            templateSource: source,
            templatePath,
            structureValid: validation.valid,
            placeholderCount: validation.placeholders.size,
            commonPlaceholders: Array.from(validation.placeholders).slice(0, 15),
            missingFields: validation.missingFields || [],
            timestamp: new Date().toISOString(),
        });
    }
    catch (error) {
        // SAST-09: never expose raw error details to clients
        logger_1.logger.error('[Template] Health check error', { message: error.message });
        return res.status(500).json({
            status: 'error',
            message: 'Unable to check template status',
            timestamp: new Date().toISOString(),
        });
    }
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
        logger_1.logger.error('Error fetching user', {
            route: '/api/users/me',
            method: 'GET',
            query: req.query,
            headers: { 'x-user-id': req.headers['x-user-id'] },
            error,
        });
        res.status(500).json({ error: 'Internal server error' });
    }
});
// SAST-09: global error handler — never leak internal error details to clients
app.use((err, _req, res, _next) => {
    logger_1.logger.error('Unhandled route error', { message: err.message, stack: err.stack });
    res.status(500).json({ error: 'Internal server error' });
});
// Routes
app.use('/api/projects', projects_1.projectsRouter);
app.use('/api/signoff', signoff_1.signoffRouter);
app.use('/api/approvals', approvals_1.approvalsRouter);
app.use('/api/users', users_1.usersRouter);
app.use('/api/sit-proof', sitProof_1.sitProofRouter);
// Serve the built frontend (frontend/dist) so the whole app runs from one process
const frontendDist = path_1.default.resolve(__dirname, '..', '..', 'frontend', 'dist');
if (fs_1.default.existsSync(path_1.default.join(frontendDist, 'index.html'))) {
    app.use(express_1.default.static(frontendDist));
    // SPA fallback for client-side routes; API and health paths keep their own 404s
    app.use((req, res, next) => {
        if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/health')) {
            return next();
        }
        res.sendFile(path_1.default.join(frontendDist, 'index.html'));
    });
}
else {
    logger_1.logger.warn(`Frontend build not found at ${frontendDist}; serving API only`);
}
// Scheduled reminder job - runs every hour
node_cron_1.default.schedule('0 * * * *', async () => {
    logger_1.logger.info('[Reminder Job] Running approval reminder check...');
    await (0, reminderJob_1.runReminderJob)();
});
// Start server
app.listen(PORT, () => {
    initializeTemplateSystem().catch((error) => {
        logger_1.logger.error('[Template] Startup initialization exception', {
            message: error.message,
        });
    });
    logger_1.logger.info(`Server running on port ${PORT}`, {
        logLevel: logger_1.logger.level,
        verboseErrors: logger_1.logger.verboseErrors,
    });
});
// Graceful shutdown
process.on('SIGTERM', async () => {
    try {
        const { closeDatabase } = await Promise.resolve().then(() => __importStar(require('./db-mysql')));
        await closeDatabase();
    }
    catch (error) {
        logger_1.logger.error('Error during graceful shutdown', error);
    }
    process.exit(0);
});
process.on('unhandledRejection', (reason) => {
    logger_1.logger.error('Unhandled promise rejection', { reason });
});
process.on('uncaughtException', (error) => {
    logger_1.logger.error('Uncaught exception', error);
});
exports.default = app;
