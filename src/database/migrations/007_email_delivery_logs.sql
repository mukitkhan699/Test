-- Phase E.9 / Milestone 33: Add email delivery log table for tracking
-- audit trail of all email delivery attempts (password reset, verification).
--
-- This table records every attempt to send an email through the
-- ZUNARI mail transport, whether successful or failed, so that
-- delivery reliability can be monitored and audited.

CREATE TABLE email_delivery_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  email CITEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('password-reset', 'verify-email')),
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed')),
  error_code TEXT,
  error_message TEXT,
  provider TEXT NOT NULL DEFAULT 'gmail',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX email_delivery_logs_user_idx ON email_delivery_logs(user_id);
CREATE INDEX email_delivery_logs_email_idx ON email_delivery_logs(email);
CREATE INDEX email_delivery_logs_type_idx ON email_delivery_logs(type);
CREATE INDEX email_delivery_logs_status_idx ON email_delivery_logs(status);
CREATE INDEX email_delivery_logs_created_at_idx ON email_delivery_logs(created_at DESC);

COMMENT ON TABLE email_delivery_logs IS 'Audit log of all email delivery attempts';
COMMENT ON COLUMN email_delivery_logs.user_id IS 'User who triggered the email (may be NULL for unknown recipients)';
COMMENT ON COLUMN email_delivery_logs.email IS 'Recipient email address';
COMMENT ON COLUMN email_delivery_logs.type IS 'Type of email: password-reset or verify-email';
COMMENT ON COLUMN email_delivery_logs.status IS 'Delivery status: sent or failed';
COMMENT ON COLUMN email_delivery_logs.error_code IS 'Provider error code (if failed)';
COMMENT ON COLUMN email_delivery_logs.error_message IS 'Provider error message (if failed)';
COMMENT ON COLUMN email_delivery_logs.provider IS 'Email provider used (e.g., gmail)';
