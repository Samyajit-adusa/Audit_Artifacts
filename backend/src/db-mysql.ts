import mysql from 'mysql2/promise';
import { v4 as uuidv4 } from 'uuid';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env') });

// MySQL connection pool
let pool: mysql.Pool | null = null;

export function getPool(): mysql.Pool {
  if (!pool) {
    pool = mysql.createPool({
      host: process.env.MYSQL_HOST || 'localhost',
      port: parseInt(process.env.MYSQL_PORT || '3306'),
      user: process.env.MYSQL_USER || 'root',
      password: process.env.MYSQL_PASSWORD || '',
      database: process.env.MYSQL_DATABASE || 'qa_signoff',
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
      enableKeepAlive: true,
      keepAliveInitialDelay: 0,
    });
  }
  return pool;
}

// Initialize database schema
export async function initializeDatabase(): Promise<void> {
  const connection = await getPool().getConnection();
  
  try {
    const hasColumn = async (tableName: string, columnName: string): Promise<boolean> => {
      const [columnRows] = await connection.query(
        `SELECT COUNT(*) as count
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = ?
           AND COLUMN_NAME = ?`,
        [tableName, columnName]
      );
      return Number((columnRows as Array<Record<string, unknown>>)[0]?.count || 0) > 0;
    };

    // Read and execute schema file
    const fs = await import('fs/promises');
    const schemaPath = path.join(__dirname, '..', '..', 'database', 'schema-mysql.sql');
    const schema = await fs.readFile(schemaPath, 'utf-8');
    
    // Split by semicolons, strip comment lines from each statement, then execute
    const statements = schema
      .split(';')
      .map(s =>
        s.split('\n')
          .filter(line => !line.trim().startsWith('--'))
          .join('\n')
          .trim()
      )
      .filter(s => s.length > 0);
    
    for (const statement of statements) {
      if (statement.trim()) {
        await connection.query(statement);
      }
    }

    // Backward-compatible migration for existing databases.
    if (!await hasColumn('users', 'email_signature')) {
      await connection.query('ALTER TABLE users ADD COLUMN email_signature TEXT NULL AFTER department');
      console.log('[DB] Added users.email_signature column');
    }

    if (!await hasColumn('signoff_documents', 'cc_emails')) {
      await connection.query('ALTER TABLE signoff_documents ADD COLUMN cc_emails TEXT NULL AFTER risk_level');
      console.log('[DB] Added signoff_documents.cc_emails column');
    }

    if (!await hasColumn('signoff_documents', 'thread_message_id')) {
      await connection.query('ALTER TABLE signoff_documents ADD COLUMN thread_message_id VARCHAR(500) NULL AFTER cc_emails');
      console.log('[DB] Added signoff_documents.thread_message_id column');
    }

    if (!await hasColumn('signoff_documents', 'sharepoint_url')) {
      await connection.query('ALTER TABLE signoff_documents ADD COLUMN sharepoint_url VARCHAR(2048) NULL AFTER document_path');
      console.log('[DB] Added signoff_documents.sharepoint_url column');
    }

    if (!await hasColumn('signoff_documents', 'sharepoint_uploaded_at')) {
      await connection.query('ALTER TABLE signoff_documents ADD COLUMN sharepoint_uploaded_at TIMESTAMP NULL AFTER sharepoint_url');
      console.log('[DB] Added signoff_documents.sharepoint_uploaded_at column');
    }

    if (!await hasColumn('signoff_documents', 'sharepoint_upload_status')) {
      await connection.query("ALTER TABLE signoff_documents ADD COLUMN sharepoint_upload_status VARCHAR(50) DEFAULT 'pending' AFTER sharepoint_uploaded_at");
      console.log('[DB] Added signoff_documents.sharepoint_upload_status column');
    }

    // Seed a default user if none exists
    const [rows] = await connection.query('SELECT COUNT(*) as count FROM users');
    const rowArray = rows as Array<Record<string, unknown>>;
    if (!rowArray || rowArray.length === 0) {
      throw new Error('Failed to query user count');
    }
    const userCount = Number(rowArray[0].count || 0);
    
    if (userCount === 0) {
      await connection.query(
        `INSERT INTO users (id, name, email, role, department) VALUES (?, ?, ?, ?, ?)`,
        [uuidv4(), 'Mohd Adnan Khan', 'MohdAdnan.Khan@adusa.com', 'admin', 'QA']
      );
      console.log('[DB] Default user seeded');
    }

    console.log('[DB] MySQL database initialized successfully');
  } catch (error) {
    console.error('[DB] Failed to initialize database:', error);
    throw error;
  } finally {
    connection.release();
  }
}

// Helper function to convert PostgreSQL-style $1, $2 queries to MySQL ? placeholders
export async function query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> {
  const connection = await getPool().getConnection();
  
  try {
    // Convert PostgreSQL-style $1, $2 to MySQL ? placeholders
    const mysqlQuery = text.replace(/\$(\d+)/g, '?');
    
    const [rows] = await connection.query(mysqlQuery, params || []);
    
    // Convert MySQL results to match expected format
    return { rows: rows as Record<string, unknown>[] };
  } catch (error) {
    console.error('[DB] Query error:', error);
    throw error;
  } finally {
    connection.release();
  }
}

// Generate UUID
export function generateId(): string {
  return uuidv4();
}

// Close database connection pool
export async function closeDatabase(): Promise<void> {
  if (pool) {
    try {
      await pool.end();
      pool = null;
      console.log('[DB] Connection pool closed');
    } catch (error) {
      console.error('[DB] Error closing pool:', error);
      pool = null;
    }
  }
}

// Export db object for compatibility with existing code
export const db = {
  query: async (text: string, params?: unknown[]) => {
    const result = await query(text, params);
    return result.rows;
  },
  getConnection: () => getPool().getConnection(),
};

// Made with Bob
