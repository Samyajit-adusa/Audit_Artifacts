-- Migration: Add SharePoint URL to signoff_documents table
-- This allows storing the SharePoint link to uploaded sign-off documents

ALTER TABLE signoff_documents
ADD COLUMN IF NOT EXISTS sharepoint_url VARCHAR(2048) NULL AFTER document_path,
ADD COLUMN IF NOT EXISTS sharepoint_uploaded_at TIMESTAMP NULL AFTER sharepoint_url,
ADD INDEX idx_sharepoint_url (sharepoint_url);

-- Add a column to track upload status
ALTER TABLE signoff_documents
ADD COLUMN IF NOT EXISTS sharepoint_upload_status VARCHAR(50) DEFAULT 'pending' AFTER sharepoint_uploaded_at;
