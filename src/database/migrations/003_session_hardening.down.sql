ALTER TABLE sessions
  DROP CONSTRAINT IF EXISTS sessions_idle_before_absolute_check;

DROP INDEX IF EXISTS sessions_revoked_cleanup_idx;
DROP INDEX IF EXISTS sessions_idle_expiry_idx;
