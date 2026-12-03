-- Each project file belongs to the person who added it, and can be public, contributors only, or private.
ALTER TABLE project_files ADD COLUMN created_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE project_files ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public';
UPDATE project_files SET created_by = (SELECT owner_id FROM projects p WHERE p.id = project_files.project_id) WHERE created_by IS NULL;
CREATE INDEX IF NOT EXISTS idx_project_files_creator ON project_files(created_by);
