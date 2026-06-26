"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.logger = void 0;
const LEVEL_ORDER = {
    error: 0,
    warn: 1,
    info: 2,
    debug: 3,
};
function normalizeLevel(value) {
    const candidate = String(value || '').trim().toLowerCase();
    if (candidate === 'error' || candidate === 'warn' || candidate === 'info' || candidate === 'debug') {
        return candidate;
    }
    return 'info';
}
const configuredLevel = normalizeLevel(process.env.LOG_LEVEL);
const verboseErrors = String(process.env.LOG_VERBOSE_ERRORS || 'true').toLowerCase() !== 'false';
const showTimestamp = String(process.env.LOG_TIMESTAMPS || 'true').toLowerCase() !== 'false';
function shouldLog(level) {
    return LEVEL_ORDER[level] <= LEVEL_ORDER[configuredLevel];
}
function prefix(level) {
    const stamp = showTimestamp ? `${new Date().toISOString()} ` : '';
    return `${stamp}[${level.toUpperCase()}]`;
}
function normalizeError(error) {
    if (error instanceof Error) {
        return {
            name: error.name,
            message: error.message,
            stack: verboseErrors ? error.stack : undefined,
        };
    }
    if (typeof error === 'object' && error !== null) {
        const asRecord = error;
        return {
            ...asRecord,
            stack: verboseErrors ? asRecord.stack : undefined,
        };
    }
    return { message: String(error) };
}
function write(level, message, meta) {
    if (!shouldLog(level)) {
        return;
    }
    const linePrefix = prefix(level);
    if (meta === undefined) {
        if (level === 'error') {
            console.error(`${linePrefix} ${message}`);
        }
        else if (level === 'warn') {
            console.warn(`${linePrefix} ${message}`);
        }
        else {
            console.log(`${linePrefix} ${message}`);
        }
        return;
    }
    const normalizedMeta = meta instanceof Error ? normalizeError(meta) : meta;
    if (level === 'error') {
        console.error(`${linePrefix} ${message}`, normalizedMeta);
    }
    else if (level === 'warn') {
        console.warn(`${linePrefix} ${message}`, normalizedMeta);
    }
    else {
        console.log(`${linePrefix} ${message}`, normalizedMeta);
    }
}
exports.logger = {
    level: configuredLevel,
    verboseErrors,
    error(message, meta) {
        write('error', message, meta);
    },
    warn(message, meta) {
        write('warn', message, meta);
    },
    info(message, meta) {
        write('info', message, meta);
    },
    debug(message, meta) {
        write('debug', message, meta);
    },
};
