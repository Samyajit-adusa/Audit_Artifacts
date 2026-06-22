export declare const db: any;
export declare function initializeDatabase(): void;
export declare function query(text: string, params?: unknown[]): {
    rows: Record<string, unknown>[];
};
export declare function generateId(): string;
