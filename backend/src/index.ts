import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import dotenv from 'dotenv';
import cron from 'node-cron';
import { projectsRouter } from './routes/projects';
import { signoffRouter } from './routes/signoff';
import { approvalsRouter } from './routes/approvals';
import { usersRouter } from './routes/users';
import { sitProofRouter } from './routes/sitProof';
import { runReminderJob } from './jobs/reminderJob';
import { initializeDatabase, db, query } from './db-mysql';
import path from 'path';
import fs from 'fs';
import { logger } from './services/logger';
import {
  loadTemplateFromSharePoint,
  preloadTemplateCache,
  validateTemplateStructure,
} from './services/sharePointTemplateService';

dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env') });

// Initialize MySQL database and schema
initializeDatabase()
  .then(() => {
    logger.info('Database initialized (MySQL)');
  })
  .catch(async (err) => {
    logger.error('Failed to initialize database', err);
    try {
      const { closeDatabase } = await import('./db-mysql');
      await closeDatabase();
    } catch (closeErr) {
      logger.error('Error closing database on init failure', closeErr);
    }
    process.exit(1);
  });

const app = express();
const PORT = process.env.PORT || 3001;

async function initializeTemplateSystem(): Promise<void> {
  const shouldPreload = String(process.env.TEMPLATE_PRELOAD_ON_STARTUP || 'true').toLowerCase() !== 'false';

  if (!shouldPreload) {
    logger.info('[Template] Startup preload disabled by TEMPLATE_PRELOAD_ON_STARTUP');
    return;
  }

  try {
    logger.info('[Template] Initializing template system');
    await preloadTemplateCache();

    const { path: templatePath, source } = await loadTemplateFromSharePoint({
      fallbackToLocal: true,
    });
    const validation = await validateTemplateStructure(templatePath);

    if (!validation.valid) {
      throw new Error(`Template validation failed: ${String(validation.missingFields || []).trim()}`);
    }

    logger.info('[Template] Template system initialized', {
      source,
      templatePath,
      placeholderCount: validation.placeholders.size,
    });
  } catch (error) {
    logger.error('[Template] Template initialization failed (continuing with runtime fallback)', {
      message: (error as Error).message,
    });
  }
}

// Middleware
app.use(helmet());                       // SAST-05: security headers (X-Frame-Options, CSP, HSTS, etc.)
app.use(cors({
  origin: process.env.APP_URL || 'http://localhost:3000',
  credentials: true,
}));                                        // SAST-03: restrict CORS to known origin
app.use(express.json({ limit: '1mb' }));   // SAST-08: body size limit
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// SAST-04: rate limiting
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please try again later.' },
});
const generateLimiter = rateLimit({
  windowMs: 60 * 1000,      // 1 minute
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
  (req as unknown as { requestId?: string }).requestId = requestId;

  logger.debug('Incoming request', {
    requestId,
    method: req.method,
    path: req.originalUrl,
    query: req.query,
  });

  res.on('finish', () => {
    logger.debug('Request completed', {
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
    const { path: templatePath, source } = await loadTemplateFromSharePoint({
      fallbackToLocal: true,
    });

    const validation = await validateTemplateStructure(templatePath);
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
  } catch (error) {
    // SAST-09: never expose raw error details to clients
    logger.error('[Template] Health check error', { message: (error as Error).message });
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
      ? await query('SELECT * FROM users WHERE id = ? LIMIT 1', [requestedUserId])
      : await query('SELECT * FROM users LIMIT 1');

    if (result.rows.length === 0) {
      return res.status(404).json({ error: requestedUserId ? 'Requested user not found' : 'No user found' });
    }

    const user = result.rows[0] as Record<string, unknown>;
    // Check if user has any approval records (makes them an approver)
    const approvalCheck = await query(
      'SELECT COUNT(*) as count FROM approvals WHERE approver_id = ?',
      [user.id]
    );
    if (approvalCheck.rows.length === 0) {
      return res.status(500).json({ error: 'Invalid approval check result' });
    }
    const isApprover = Number((approvalCheck.rows[0] as Record<string, unknown>).count) > 0 || user.role === 'approver' || user.role === 'admin';
    res.json({ ...user, is_approver: isApprover });
  } catch (error) {
    logger.error('Error fetching user', {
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
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logger.error('Unhandled route error', { message: err.message, stack: err.stack });
  res.status(500).json({ error: 'Internal server error' });
});

// Routes
app.use('/api/projects', projectsRouter);
app.use('/api/signoff', signoffRouter);
app.use('/api/approvals', approvalsRouter);
app.use('/api/users', usersRouter);
app.use('/api/sit-proof', sitProofRouter);

// Serve the built frontend (frontend/dist) so the whole app runs from one process
const frontendDist = path.resolve(__dirname, '..', '..', 'frontend', 'dist');
if (fs.existsSync(path.join(frontendDist, 'index.html'))) {
  app.use(express.static(frontendDist));
  // SPA fallback for client-side routes; API and health paths keep their own 404s
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/health')) {
      return next();
    }
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
} else {
  logger.warn(`Frontend build not found at ${frontendDist}; serving API only`);
}

// Scheduled reminder job - runs every hour
cron.schedule('0 * * * *', async () => {
  logger.info('[Reminder Job] Running approval reminder check...');
  await runReminderJob();
});

// Start server
app.listen(PORT, () => {
  initializeTemplateSystem().catch((error) => {
    logger.error('[Template] Startup initialization exception', {
      message: (error as Error).message,
    });
  });

  logger.info(`Server running on port ${PORT}`, {
    logLevel: logger.level,
    verboseErrors: logger.verboseErrors,
  });
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  try {
    const { closeDatabase } = await import('./db-mysql');
    await closeDatabase();
  } catch (error) {
    logger.error('Error during graceful shutdown', error);
  }
  process.exit(0);
});

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', { reason });
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception', error);
});

export default app;
