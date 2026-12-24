ALTER TABLE users
  ADD CONSTRAINT users_password_hash_argon2_check
  CHECK (
    password_hash IS NULL
    OR password_hash ~ '^[$]argon2id[$]v=19[$]'
  );

CREATE INDEX users_account_status_idx ON users(account_status);
CREATE INDEX users_email_verified_at_idx ON users(email_verified_at);
