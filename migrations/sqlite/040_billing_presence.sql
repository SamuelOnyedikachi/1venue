-- v110: persisted presence for meeting billing (see src/features/wallet/migrations/20261202180000_billing_presence.sql).
ALTER TABLE credit_billing_sessions ADD COLUMN last_seen_ms INTEGER;
