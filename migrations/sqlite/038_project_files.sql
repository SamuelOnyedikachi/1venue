CREATE TABLE IF NOT EXISTS project_files (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'doc' CHECK (kind IN ('doc','sheet','slides')),
  title TEXT NOT NULL DEFAULT 'Untitled',
  position INTEGER NOT NULL DEFAULT 0,
  theme TEXT NOT NULL DEFAULT 'light',
  latest_snapshot_html TEXT NOT NULL DEFAULT '',
  latest_snapshot_text TEXT NOT NULL DEFAULT '',
  latest_snapshot_json TEXT NOT NULL DEFAULT '',
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_project_files_project ON project_files(project_id, position, id);

CREATE TABLE IF NOT EXISTS project_file_documents (
  file_id INTEGER PRIMARY KEY REFERENCES project_files(id) ON DELETE CASCADE,
  data BLOB,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

ALTER TABLE project_commits ADD COLUMN file_id INTEGER REFERENCES project_files(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_project_commits_file ON project_commits(file_id, id DESC);

ALTER TABLE project_comments ADD COLUMN file_id INTEGER REFERENCES project_files(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_project_comments_file ON project_comments(file_id);

ALTER TABLE meeting_project_shares ADD COLUMN file_id INTEGER REFERENCES project_files(id) ON DELETE SET NULL;
ALTER TABLE meeting_project_shares ADD COLUMN present_index INTEGER NOT NULL DEFAULT 0;

ALTER TABLE events ADD COLUMN project_file_id INTEGER REFERENCES project_files(id) ON DELETE SET NULL;

INSERT INTO project_files (project_id, kind, title, position, theme, latest_snapshot_html, latest_snapshot_text, created_at, updated_at)
SELECT p.id, 'doc',
  CASE WHEN TRIM(COALESCE(p.title, '')) = '' THEN 'Document' ELSE p.title END,
  0, 'light',
  COALESCE(p.latest_snapshot_html, ''),
  COALESCE(p.latest_snapshot_text, ''),
  p.created_at, p.updated_at
FROM projects p
WHERE NOT EXISTS (SELECT 1 FROM project_files f WHERE f.project_id = p.id);

INSERT INTO project_file_documents (file_id, data, updated_at)
SELECT f.id, d.data, d.updated_at
FROM project_files f
JOIN project_documents d ON d.project_id = f.project_id
WHERE f.kind = 'doc' AND f.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM project_file_documents fd WHERE fd.file_id = f.id)
  AND d.data IS NOT NULL;

UPDATE project_commits
   SET file_id = (
     SELECT f.id FROM project_files f
      WHERE f.project_id = project_commits.project_id AND f.deleted_at IS NULL
      ORDER BY f.position, f.id LIMIT 1
   )
 WHERE file_id IS NULL;

UPDATE project_comments
   SET file_id = (
     SELECT f.id FROM project_files f
      WHERE f.project_id = project_comments.project_id AND f.deleted_at IS NULL
      ORDER BY f.position, f.id LIMIT 1
   )
 WHERE file_id IS NULL;
