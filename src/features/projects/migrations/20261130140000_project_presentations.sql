ALTER TABLE events ADD COLUMN IF NOT EXISTS project_id BIGINT REFERENCES projects(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_events_project ON events(project_id);

ALTER TABLE scheduled_meetings ADD COLUMN IF NOT EXISTS project_id BIGINT REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE scheduled_meetings ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'meeting';
CREATE INDEX IF NOT EXISTS idx_scheduled_meetings_project ON scheduled_meetings(project_id);
