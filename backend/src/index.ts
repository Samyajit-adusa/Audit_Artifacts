import express from 'express';
import cors from 'cors';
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
import { logger } from './services/logger';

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

// Middleware
app.use(cors());
app.use(express.json());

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

// Routes
app.use('/api/projects', projectsRouter);
app.use('/api/signoff', signoffRouter);
app.use('/api/approvals', approvalsRouter);
app.use('/api/users', usersRouter);
app.use('/api/sit-proof', sitProofRouter);

// Scheduled reminder job - runs every hour
cron.schedule('0 * * * *', async () => {
  logger.info('[Reminder Job] Running approval reminder check...');
  await runReminderJob();
});

// Start server
app.listen(PORT, () => {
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
