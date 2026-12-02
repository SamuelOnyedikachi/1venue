-- v110: persisted presence for meeting billing. Whichever server process sees people in a room
-- (WebSocket clients or LiveKit participants) stamps last_seen_ms; billing never charges time more
-- than BILLING_PRESENCE_GRACE_MS past it, so restarts/overlapping containers neither drop live
-- minutes nor bill rooms nobody is in. NULL (rows from before this migration) = use accounted_ms.
ALTER TABLE credit_billing_sessions ADD COLUMN IF NOT EXISTS last_seen_ms BIGINT;
