CREATE INDEX sessions_idle_expiry_idx ON sessions(idle_expires_at);
CREATE INDEX sessions_revoked_cleanup_idx
  ON sessions(revoked_at) WHERE revoked_at IS NOT NULL;

ALTER TABLE sessions
  ADD CONSTRAINT sessions_idle_before_absolute_check
  CHECK (idle_expires_at <= expires_at);
