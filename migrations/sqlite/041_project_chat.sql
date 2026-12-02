-- v111: every project gets one group conversation in Messages. Membership mirrors project_members.
ALTER TABLE conversations ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_project ON conversations(project_id);
