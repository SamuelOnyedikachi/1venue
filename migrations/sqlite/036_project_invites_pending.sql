ALTER TABLE project_invites ADD COLUMN declined_at TEXT;
ALTER TABLE project_invites ADD COLUMN decline_comment TEXT;
ALTER TABLE project_invites ADD COLUMN expires_at TEXT;

CREATE TABLE IF NOT EXISTS project_invite_reports (
  id INTEGER PRIMARY KEY,
  invite_id INTEGER NOT NULL REFERENCES project_invites(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT NOT NULL DEFAULT '',
  comment TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','dismissed','actioned')),
  admin_note TEXT,
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_project_invite_reports_status ON project_invite_reports(status);
CREATE INDEX IF NOT EXISTS idx_project_invite_reports_project ON project_invite_reports(project_id);
