DROP INDEX IF EXISTS users_email_verified_at_idx;
DROP INDEX IF EXISTS users_account_status_idx;

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_password_hash_argon2_check;
