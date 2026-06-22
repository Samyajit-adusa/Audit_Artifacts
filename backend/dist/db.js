"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.db = void 0;
exports.initializeDatabase = initializeDatabase;
exports.query = query;
exports.generateId = generateId;
const better_sqlite3_1 = __importDefault(require("better-sqlite3"));
const path_1 = __importDefault(require("path"));
const uuid_1 = require("uuid");
const DB_PATH = path_1.default.join(__dirname, '..', '..', 'database', 'qa_signoff.db');
exports.db = new better_sqlite3_1.default(DB_PATH);
// Enable WAL mode for better concurrency
exports.db.pragma('journal_mode = WAL');
exports.db.pragma('foreign_keys = ON');
// Initialize schema
function initializeDatabase() {
    exports.db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      prj_id TEXT NOT NULL UNIQUE,
      description TEXT,
      jira_project_key TEXT,
      jira_board_id TEXT,
      applications_under_test TEXT DEFAULT '[]',
      default_approvers TEXT DEFAULT '[]',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL DEFAULT 'qa_engineer',
      department TEXT,
      is_active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS signoff_documents (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id),
      created_by TEXT NOT NULL REFERENCES users(id),
      jira_story_key TEXT,
      jira_story_url TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      project_title TEXT,
      project_prj_id TEXT,
      project_release_name TEXT,
      sprint_name TEXT,
      project_description TEXT,
      applications_under_test TEXT DEFAULT '[]',
      testing_phases TEXT DEFAULT '{}',
      deliverables_completed TEXT DEFAULT '[]',
      in_scope_items TEXT,
      out_of_scope_items TEXT,
      signoff_response TEXT,
      outstanding_issues TEXT,
      additional_comments TEXT,
      exit_criteria TEXT DEFAULT '[]',
      defect_matrix TEXT DEFAULT '{}',
      test_evidences TEXT,
      defect_summary TEXT,
      execution_report_link TEXT,
      risk_level TEXT DEFAULT 'low',
      hidden_in_tracker INTEGER NOT NULL DEFAULT 0,
      document_path TEXT,
      generated_at TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY,
      signoff_document_id TEXT NOT NULL REFERENCES signoff_documents(id),
      approver_id TEXT NOT NULL REFERENCES users(id),
      position TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      approved_at TEXT,
      comments TEXT,
      rejection_category TEXT,
      rejection_severity TEXT,
      rejection_tags TEXT,
      rejection_summary TEXT,
      rejection_checklist TEXT,
      reminder_count INTEGER DEFAULT 0,
      last_reminder_at TEXT,
      message_id TEXT,
      in_reply_to_message_id TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS submissions (
      id TEXT PRIMARY KEY,
      signoff_document_id TEXT NOT NULL REFERENCES signoff_documents(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      sent_to_email TEXT NOT NULL,
      sent_to_name TEXT NOT NULL,
      sent_date TEXT DEFAULT (datetime('now')),
      document_path TEXT NOT NULL,
      message_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      approval_date TEXT,
      approved_by_id TEXT REFERENCES users(id),
      approved_by_name TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      actor_id TEXT,
      metadata TEXT DEFAULT '{}',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_signoff_project ON signoff_documents(project_id);
    CREATE INDEX IF NOT EXISTS idx_signoff_status ON signoff_documents(status);
    CREATE INDEX IF NOT EXISTS idx_approvals_document ON approvals(signoff_document_id);
    CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status);
    CREATE INDEX IF NOT EXISTS idx_approvals_approver ON approvals(approver_id);
    CREATE INDEX IF NOT EXISTS idx_submissions_user ON submissions(user_id);
    CREATE INDEX IF NOT EXISTS idx_submissions_document ON submissions(signoff_document_id);
    CREATE INDEX IF NOT EXISTS idx_submissions_status ON submissions(status);
    CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_events(entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS idx_audit_event_type ON audit_events(event_type);
    CREATE INDEX IF NOT EXISTS idx_audit_created_at ON audit_events(created_at);
  `);
    // Lightweight migrations for existing DBs created before new columns/tables were introduced.
    const addColumnIfMissing = (tableName, columnName, ddl) => {
        const tableInfo = exports.db.prepare(`PRAGMA table_info(${tableName})`).all();
        const hasColumn = tableInfo.some((col) => col.name === columnName);
        if (!hasColumn) {
            exports.db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${ddl}`);
        }
    };
    addColumnIfMissing('approvals', 'message_id', 'message_id TEXT');
    addColumnIfMissing('approvals', 'in_reply_to_message_id', 'in_reply_to_message_id TEXT');
    addColumnIfMissing('approvals', 'rejection_category', 'rejection_category TEXT');
    addColumnIfMissing('approvals', 'rejection_severity', 'rejection_severity TEXT');
    addColumnIfMissing('approvals', 'rejection_tags', 'rejection_tags TEXT');
    addColumnIfMissing('approvals', 'rejection_summary', 'rejection_summary TEXT');
    addColumnIfMissing('approvals', 'rejection_checklist', 'rejection_checklist TEXT');
    addColumnIfMissing('signoff_documents', 'risk_level', "risk_level TEXT DEFAULT 'low'");
    addColumnIfMissing('signoff_documents', 'hidden_in_tracker', 'hidden_in_tracker INTEGER NOT NULL DEFAULT 0');
    // Seed a default user if none exists
    const userCount = exports.db.prepare('SELECT COUNT(*) as count FROM users').get();
    if (userCount.count === 0) {
        exports.db.prepare(`INSERT INTO users (id, name, email, role, department) VALUES (?, ?, ?, ?, ?)`).run((0, uuid_1.v4)(), 'Mohd Adnan Khan', 'MohdAdnan.Khan@adusa.com', 'qa_engineer', 'QA');
    }
}
// Helper to convert $1, $2, ... parameterized queries to ? placeholders
// This allows route code to stay mostly unchanged
function query(text, params) {
    // Convert PostgreSQL-style $1, $2 to SQLite ? placeholders
    const sqliteQuery = text.replace(/\$\d+/g, '?');
    const trimmed = sqliteQuery.trim().toUpperCase();
    if (trimmed.startsWith('SELECT') || trimmed.startsWith('WITH')) {
        const rows = exports.db.prepare(sqliteQuery).all(...(params || []));
        return { rows };
    }
    else if (trimmed.includes('RETURNING')) {
        // Handle INSERT/UPDATE ... RETURNING * by splitting
        const baseQuery = sqliteQuery.replace(/\s+RETURNING\s+\*/i, '');
        const info = exports.db.prepare(baseQuery).run(...(params || []));
        // For INSERT, get the inserted row; for UPDATE, we need to re-query
        if (trimmed.startsWith('INSERT')) {
            // Extract table name from INSERT INTO <table>
            const tableMatch = baseQuery.match(/INSERT\s+INTO\s+(\w+)/i);
            if (tableMatch) {
                const lastId = params?.[0] || info.lastInsertRowid; // UUID is first param
                const rows = exports.db.prepare(`SELECT * FROM ${tableMatch[1]} WHERE id = ?`).all(lastId);
                return { rows };
            }
        }
        else if (trimmed.startsWith('UPDATE')) {
            // For UPDATE with RETURNING, re-query using the WHERE clause's id
            const tableMatch = baseQuery.match(/UPDATE\s+(\w+)/i);
            const idParam = params?.[params.length - 1]; // id is typically last param
            if (tableMatch && idParam) {
                const rows = exports.db.prepare(`SELECT * FROM ${tableMatch[1]} WHERE id = ?`).all(idParam);
                return { rows };
            }
        }
        return { rows: [] };
    }
    else {
        exports.db.prepare(sqliteQuery).run(...(params || []));
        return { rows: [] };
    }
}
function generateId() {
    return (0, uuid_1.v4)();
}
