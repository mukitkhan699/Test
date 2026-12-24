CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT roles_slug_check CHECK (slug ~ '^[a-z0-9_-]+$')
);

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email CITEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT,
  account_status TEXT NOT NULL DEFAULT 'pending',
  email_verified_at TIMESTAMPTZ,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  CONSTRAINT users_email_check CHECK (length(email) <= 320),
  CONSTRAINT users_account_status_check CHECK (
    account_status IN ('pending', 'active', 'disabled', 'deleted')
  )
);

CREATE TABLE user_roles (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  assigned_by UUID REFERENCES users(id) ON DELETE SET NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_token_hash TEXT NOT NULL UNIQUE,
  ip_address INET,
  user_agent TEXT,
  csrf_token_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  idle_expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT sessions_expiry_check CHECK (expires_at > created_at),
  CONSTRAINT sessions_idle_expiry_check CHECK (idle_expires_at >= created_at)
);

CREATE INDEX sessions_user_id_idx ON sessions(user_id);
CREATE INDEX sessions_expires_at_idx ON sessions(expires_at);
CREATE INDEX sessions_active_idx ON sessions(user_id, revoked_at) WHERE revoked_at IS NULL;

CREATE TABLE media (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  article_id UUID,
  original_filename TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL,
  sha256_checksum TEXT,
  storage_provider TEXT NOT NULL DEFAULT 'backblaze_b2',
  visibility TEXT NOT NULL DEFAULT 'private',
  processing_status TEXT NOT NULL DEFAULT 'pending',
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT media_filename_check CHECK (length(original_filename) BETWEEN 1 AND 1024),
  CONSTRAINT media_object_key_check CHECK (length(object_key) BETWEEN 1 AND 2048),
  CONSTRAINT media_size_check CHECK (file_size_bytes >= 0),
  CONSTRAINT media_sha256_check CHECK (
    sha256_checksum IS NULL OR sha256_checksum ~ '^[a-f0-9]{64}$'
  ),
  CONSTRAINT media_visibility_check CHECK (visibility IN ('private', 'public')),
  CONSTRAINT media_processing_status_check CHECK (
    processing_status IN ('pending', 'processing', 'ready', 'failed', 'deleted')
  )
);

CREATE TABLE articles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  summary TEXT,
  body TEXT NOT NULL DEFAULT '',
  author_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  category TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}',
  cover_media_id UUID REFERENCES media(id) ON DELETE SET NULL,
  seo_title TEXT,
  seo_description TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  CONSTRAINT articles_title_check CHECK (length(title) BETWEEN 1 AND 300),
  CONSTRAINT articles_slug_check CHECK (
    slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' AND length(slug) <= 300
  ),
  CONSTRAINT articles_status_check CHECK (
    status IN ('draft', 'pending_review', 'changes_requested', 'approved',
               'published', 'rejected', 'archived')
  ),
  CONSTRAINT articles_published_consistency_check CHECK (
    (status = 'published' AND published_at IS NOT NULL)
    OR (status <> 'published' AND published_at IS NULL)
  ),
  CONSTRAINT articles_archived_consistency_check CHECK (
    (status = 'archived' AND archived_at IS NOT NULL)
    OR (status <> 'archived' AND archived_at IS NULL)
  )
);

ALTER TABLE media
  ADD CONSTRAINT media_article_fk
  FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE SET NULL;

CREATE INDEX articles_author_id_idx ON articles(author_id);
CREATE INDEX articles_status_idx ON articles(status);
CREATE INDEX articles_published_at_idx ON articles(published_at DESC);
CREATE INDEX articles_category_idx ON articles(category);

CREATE TABLE article_revisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id UUID NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  revision_number INTEGER NOT NULL,
  revision_author_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  summary TEXT,
  body TEXT NOT NULL,
  category TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}',
  cover_media_id UUID REFERENCES media(id) ON DELETE SET NULL,
  seo_title TEXT,
  seo_description TEXT,
  status TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  restored_from_revision_id UUID REFERENCES article_revisions(id) ON DELETE SET NULL,
  CONSTRAINT article_revisions_number_check CHECK (revision_number > 0),
  CONSTRAINT article_revisions_status_check CHECK (
    status IS NULL OR status IN (
      'draft', 'pending_review', 'changes_requested', 'approved',
      'published', 'rejected', 'archived'
    )
  ),
  UNIQUE (article_id, revision_number)
);

CREATE INDEX article_revisions_article_created_idx
  ON article_revisions(article_id, created_at DESC);

CREATE TABLE article_workflow_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id UUID NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  acting_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT article_workflow_events_type_check CHECK (
    event_type IN (
      'submitted', 'reviewed', 'changes_requested', 'approved',
      'published', 'rejected', 'archived'
    )
  )
);

CREATE INDEX article_workflow_events_article_created_idx
  ON article_workflow_events(article_id, created_at DESC);
CREATE INDEX article_workflow_events_type_idx
  ON article_workflow_events(event_type);

CREATE TABLE pdf_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  media_id UUID NOT NULL UNIQUE REFERENCES media(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  page_count INTEGER,
  document_status TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT pdf_documents_page_count_check CHECK (
    page_count IS NULL OR page_count > 0
  ),
  CONSTRAINT pdf_documents_status_check CHECK (
    document_status IN ('pending', 'processing', 'ready', 'failed', 'archived')
  )
);

CREATE TABLE newsletter_subscribers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email CITEXT NOT NULL UNIQUE,
  subscription_status TEXT NOT NULL DEFAULT 'pending',
  verification_status TEXT NOT NULL DEFAULT 'unverified',
  verification_token_hash TEXT,
  subscribed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  verified_at TIMESTAMPTZ,
  unsubscribed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT newsletter_subscribers_status_check CHECK (
    subscription_status IN ('pending', 'subscribed', 'unsubscribed')
  ),
  CONSTRAINT newsletter_verification_status_check CHECK (
    verification_status IN ('unverified', 'verified')
  )
);

CREATE INDEX newsletter_subscribers_status_idx
  ON newsletter_subscribers(subscription_status);

CREATE TABLE audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  acting_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id UUID,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address INET,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX audit_logs_created_at_idx ON audit_logs(created_at DESC);
CREATE INDEX audit_logs_action_idx ON audit_logs(action);
CREATE INDEX audit_logs_actor_idx ON audit_logs(acting_user_id);

CREATE TABLE password_reset_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT password_reset_expiry_check CHECK (expires_at > created_at)
);

CREATE INDEX password_reset_tokens_user_idx ON password_reset_tokens(user_id);
CREATE INDEX password_reset_tokens_expiry_idx ON password_reset_tokens(expires_at);

CREATE TABLE email_verification_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT email_verification_expiry_check CHECK (expires_at > created_at)
);

CREATE INDEX email_verification_tokens_user_idx
  ON email_verification_tokens(user_id);

INSERT INTO roles (name, slug) VALUES
  ('Administrator', 'administrator'),
  ('Editor', 'editor'),
  ('Contributor', 'contributor'),
  ('Reader', 'reader')
ON CONFLICT (slug) DO NOTHING;
