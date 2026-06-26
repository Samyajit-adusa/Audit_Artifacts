type LogLevel = 'error' | 'warn' | 'info' | 'debug';
export declare const logger: {
    level: LogLevel;
    verboseErrors: boolean;
    error(message: string, meta?: unknown): void;
    warn(message: string, meta?: unknown): void;
    info(message: string, meta?: unknown): void;
    debug(message: string, meta?: unknown): void;
};
export {};
