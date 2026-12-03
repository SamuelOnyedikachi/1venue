-- v113: per-contributor uncommitted edits on a project file.
CREATE TABLE IF NOT EXISTS project_file_uncommitted (
  file_id INTEGER NOT NULL REFERENCES project_files(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  additions INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  html TEXT,
  text TEXT,
  json TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (file_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_project_file_uncommitted_user ON project_file_uncommitted(user_id);
