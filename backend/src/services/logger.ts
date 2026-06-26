type LogLevel = 'error' | 'warn' | 'info' | 'debug';

const LEVEL_ORDER: Record<LogLevel, number> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
};

function normalizeLevel(value: string | undefined): LogLevel {
  const candidate = String(value || '').trim().toLowerCase();
  if (candidate === 'error' || candidate === 'warn' || candidate === 'info' || candidate === 'debug') {
    return candidate;
  }
  return 'info';
}

const configuredLevel = normalizeLevel(process.env.LOG_LEVEL);
const verboseErrors = String(process.env.LOG_VERBOSE_ERRORS || 'true').toLowerCase() !== 'false';
const showTimestamp = String(process.env.LOG_TIMESTAMPS || 'true').toLowerCase() !== 'false';

function shouldLog(level: LogLevel): boolean {
  return LEVEL_ORDER[level] <= LEVEL_ORDER[configuredLevel];
}

function prefix(level: LogLevel): string {
  const stamp = showTimestamp ? `${new Date().toISOString()} ` : '';
  return `${stamp}[${level.toUpperCase()}]`;
}

function normalizeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: verboseErrors ? error.stack : undefined,
    };
  }

  if (typeof error === 'object' && error !== null) {
    const asRecord = error as Record<string, unknown>;
    return {
      ...asRecord,
      stack: verboseErrors ? asRecord.stack : undefined,
    };
  }

  return { message: String(error) };
}

function write(level: LogLevel, message: string, meta?: unknown): void {
  if (!shouldLog(level)) {
    return;
  }

  const linePrefix = prefix(level);
  if (meta === undefined) {
    if (level === 'error') {
      console.error(`${linePrefix} ${message}`);
    } else if (level === 'warn') {
      console.warn(`${linePrefix} ${message}`);
    } else {
      console.log(`${linePrefix} ${message}`);
    }
    return;
  }

  const normalizedMeta = meta instanceof Error ? normalizeError(meta) : meta;
  if (level === 'error') {
    console.error(`${linePrefix} ${message}`, normalizedMeta);
  } else if (level === 'warn') {
    console.warn(`${linePrefix} ${message}`, normalizedMeta);
  } else {
    console.log(`${linePrefix} ${message}`, normalizedMeta);
  }
}

export const logger = {
  level: configuredLevel,
  verboseErrors,
  error(message: string, meta?: unknown): void {
    write('error', message, meta);
  },
  warn(message: string, meta?: unknown): void {
    write('warn', message, meta);
  },
  info(message: string, meta?: unknown): void {
    write('info', message, meta);
  },
  debug(message: string, meta?: unknown): void {
    write('debug', message, meta);
  },
};
