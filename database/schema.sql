-- QA Sign-Off Automation Database Schema
-- PostgreSQL

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Projects table (16 team projects)
CREATE TABLE projects (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(255) NOT NULL,
    prj_id VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    jira_project_key VARCHAR(50),
    jira_board_id VARCHAR(50),
    applications_under_test TEXT[],
    default_approvers JSONB DEFAULT '[]',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Users table
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE,
    role VARCHAR(50) NOT NULL DEFAULT 'qa_engineer',
    department VARCHAR(255),
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Sign-off documents table
CREATE TABLE signoff_documents (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    project_id UUID NOT NULL REFERENCES projects(id),
    created_by UUID NOT NULL REFERENCES users(id),
    jira_story_key VARCHAR(100),
    jira_story_url TEXT,
    status VARCHAR(50) NOT NULL DEFAULT 'draft',
    -- Template fields
    project_title VARCHAR(500),
    project_prj_id VARCHAR(50),
    project_release_name VARCHAR(255),
    sprint_name VARCHAR(255),
    project_description TEXT,
    applications_under_test TEXT[],
    testing_phases JSONB DEFAULT '{}',
    deliverables_completed TEXT[],
    in_scope_items TEXT,
    out_of_scope_items TEXT,
    signoff_response VARCHAR(50),
    outstanding_issues TEXT,
    additional_comments TEXT,
    exit_criteria JSONB DEFAULT '[]',
    defect_matrix JSONB DEFAULT '{}',
    test_evidences TEXT,
    defect_summary TEXT,
    execution_report_link TEXT,
    -- Metadata
    document_path TEXT,
    generated_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Approvals table
CREATE TABLE approvals (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    signoff_document_id UUID NOT NULL REFERENCES signoff_documents(id),
    approver_id UUID NOT NULL REFERENCES users(id),
    position VARCHAR(255) NOT NULL,
    status VARCHAR(50) NOT NULL DEFAULT 'pending',
    approved_at TIMESTAMP WITH TIME ZONE,
    comments TEXT,
    reminder_count INTEGER DEFAULT 0,
    last_reminder_at TIMESTAMP WITH TIME ZONE,
    message_id VARCHAR(500),
    in_reply_to_message_id VARCHAR(500),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Submissions table - tracks when documents are sent to approvers
CREATE TABLE submissions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    signoff_document_id UUID NOT NULL REFERENCES signoff_documents(id),
    user_id UUID NOT NULL REFERENCES users(id),
    sent_to_email VARCHAR(255) NOT NULL,
    sent_to_name VARCHAR(255) NOT NULL,
    sent_date TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    document_path TEXT NOT NULL,
    message_id VARCHAR(500),
    status VARCHAR(50) NOT NULL DEFAULT 'pending',
    approval_date TIMESTAMP WITH TIME ZONE,
    approved_by_id UUID REFERENCES users(id),
    approved_by_name VARCHAR(255),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Indexes
CREATE INDEX idx_signoff_project ON signoff_documents(project_id);
CREATE INDEX idx_signoff_status ON signoff_documents(status);
CREATE INDEX idx_approvals_document ON approvals(signoff_document_id);
CREATE INDEX idx_approvals_status ON approvals(status);
CREATE INDEX idx_approvals_approver ON approvals(approver_id);
CREATE INDEX idx_submissions_user ON submissions(user_id);
CREATE INDEX idx_submissions_document ON submissions(signoff_document_id);
CREATE INDEX idx_submissions_status ON submissions(status);

-- Status enum values reference:
-- signoff_documents.status: draft, in_progress, generated, pending_approval, approved, rejected
-- approvals.status: pending, approved, rejected
-- signoff_documents.signoff_response: signed_off, not_accepted, provisional
