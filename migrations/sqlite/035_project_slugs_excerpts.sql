ALTER TABLE projects ADD COLUMN excerpt TEXT NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN excerpt_generated_at TEXT;

CREATE TABLE IF NOT EXISTS project_slug_aliases (
  slug TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_project_slug_aliases_project ON project_slug_aliases(project_id);
