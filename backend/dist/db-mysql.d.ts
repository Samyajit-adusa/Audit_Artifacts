import mysql from 'mysql2/promise';
export declare function getPool(): mysql.Pool;
export declare function initializeDatabase(): Promise<void>;
export declare function query(text: string, params?: unknown[]): Promise<{
    rows: Record<string, unknown>[];
}>;
export declare function generateId(): string;
export declare function closeDatabase(): Promise<void>;
export declare const db: {
    query: (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
    getConnection: () => Promise<mysql.PoolConnection>;
};
