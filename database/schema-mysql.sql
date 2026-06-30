-- QA Sign-Off Automation Database Schema
-- MySQL 8.0+

-- Create database (run this separately if needed)
-- CREATE DATABASE qa_signoff CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
-- USE qa_signoff;

-- Projects table (16 team projects)
CREATE TABLE IF NOT EXISTS projects (
    id CHAR(36) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    prj_id VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    jira_project_key VARCHAR(50),
    jira_board_id VARCHAR(50),
    applications_under_test JSON,
    default_approvers JSON,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_prj_id (prj_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Users table
CREATE TABLE IF NOT EXISTS users (
    id CHAR(36) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE,
    role VARCHAR(50) NOT NULL DEFAULT 'qa_engineer',
    department VARCHAR(255),
    email_signature TEXT,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_email (email),
    INDEX idx_role (role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Sign-off documents table
CREATE TABLE IF NOT EXISTS signoff_documents (
    id CHAR(36) PRIMARY KEY,
    project_id CHAR(36) NOT NULL,
    created_by CHAR(36) NOT NULL,
    jira_story_key VARCHAR(100),
    jira_story_url TEXT,
    status VARCHAR(50) NOT NULL DEFAULT 'draft',
    -- Template fields
    project_title VARCHAR(500),
    project_prj_id VARCHAR(50),
    project_release_name VARCHAR(255),
    sprint_name VARCHAR(255),
    project_description TEXT,
    applications_under_test JSON,
    testing_phases JSON,
    deliverables_completed JSON,
    in_scope_items TEXT,
    out_of_scope_items TEXT,
    signoff_response VARCHAR(50),
    outstanding_issues TEXT,
    additional_comments TEXT,
    exit_criteria JSON,
    defect_matrix JSON,
    test_evidences TEXT,
    defect_summary TEXT,
    execution_report_link TEXT,
    risk_level VARCHAR(20) DEFAULT 'low',
    cc_emails TEXT,
    thread_message_id VARCHAR(500),
    hidden_in_tracker BOOLEAN NOT NULL DEFAULT FALSE,
    -- Metadata
    document_path TEXT,
    sharepoint_url VARCHAR(2048),
    sharepoint_uploaded_at TIMESTAMP NULL,
    sharepoint_upload_status VARCHAR(50) DEFAULT 'pending',
    generated_at TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
    INDEX idx_signoff_project (project_id),
    INDEX idx_signoff_status (status),
    INDEX idx_signoff_created_by (created_by),
    INDEX idx_jira_story_key (jira_story_key),
    INDEX idx_sharepoint_url (sharepoint_url)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Approvals table
CREATE TABLE IF NOT EXISTS approvals (
    id CHAR(36) PRIMARY KEY,
    signoff_document_id CHAR(36) NOT NULL,
    approver_id CHAR(36) NOT NULL,
    position VARCHAR(255) NOT NULL,
    status VARCHAR(50) NOT NULL DEFAULT 'pending',
    approved_at TIMESTAMP NULL,
    comments TEXT,
    rejection_category VARCHAR(100),
    rejection_severity VARCHAR(50),
    rejection_tags TEXT,
    rejection_summary TEXT,
    rejection_checklist TEXT,
    reminder_count INT DEFAULT 0,
    last_reminder_at TIMESTAMP NULL,
    message_id VARCHAR(500),
    in_reply_to_message_id VARCHAR(500),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (signoff_document_id) REFERENCES signoff_documents(id) ON DELETE CASCADE,
    FOREIGN KEY (approver_id) REFERENCES users(id) ON DELETE RESTRICT,
    INDEX idx_approvals_document (signoff_document_id),
    INDEX idx_approvals_status (status),
    INDEX idx_approvals_approver (approver_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Submissions table - tracks when documents are sent to approvers
CREATE TABLE IF NOT EXISTS submissions (
    id CHAR(36) PRIMARY KEY,
    signoff_document_id CHAR(36) NOT NULL,
    user_id CHAR(36) NOT NULL,
    sent_to_email VARCHAR(255) NOT NULL,
    sent_to_name VARCHAR(255) NOT NULL,
    sent_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    document_path TEXT NOT NULL,
    message_id VARCHAR(500),
    status VARCHAR(50) NOT NULL DEFAULT 'pending',
    approval_date TIMESTAMP NULL,
    approved_by_id CHAR(36),
    approved_by_name VARCHAR(255),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (signoff_document_id) REFERENCES signoff_documents(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
    FOREIGN KEY (approved_by_id) REFERENCES users(id) ON DELETE SET NULL,
    INDEX idx_submissions_user (user_id),
    INDEX idx_submissions_document (signoff_document_id),
    INDEX idx_submissions_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Audit events table
CREATE TABLE IF NOT EXISTS audit_events (
    id CHAR(36) PRIMARY KEY,
    event_type VARCHAR(100) NOT NULL,
    entity_type VARCHAR(100) NOT NULL,
    entity_id CHAR(36) NOT NULL,
    actor_id CHAR(36),
    metadata JSON,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_audit_entity (entity_type, entity_id),
    INDEX idx_audit_event_type (event_type),
    INDEX idx_audit_created_at (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Status enum values reference:
-- signoff_documents.status: draft, in_progress, generated, pending_approval, approved, rejected
-- approvals.status: pending, approved, rejected
-- signoff_documents.signoff_response: signed_off, not_accepted, provisional

-- Made with Bob
