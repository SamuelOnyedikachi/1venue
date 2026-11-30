ALTER TABLE projects ADD COLUMN IF NOT EXISTS excerpt TEXT NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS excerpt_generated_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS project_slug_aliases (
  slug TEXT PRIMARY KEY,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_project_slug_aliases_project ON project_slug_aliases(project_id);
