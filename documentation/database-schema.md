# ZUNARI Database Schema

## Identifier and timestamp conventions

Most entities use UUID primary keys generated with `gen_random_uuid()`. Timestamps use `TIMESTAMPTZ` and default to `now()` where appropriate.

## Core relationships

```text
roles <--- user_roles ---> users
users ---> sessions
users ---> articles.author_id
articles <--- article_revisions
users ---> article_revisions.revision_author_id
articles <--- article_workflow_events
users ---> article_workflow_events.acting_user_id
users ---> media.owner_id
articles <--- media.article_id
media <--- articles.cover_media_id
media ---> pdf_documents
users ---> password_reset_tokens
users ---> email_verification_tokens
users ---> audit_logs
```

## Tables

### Identity

- `roles`: Administrator, Editor, Contributor, and Reader reference roles.
- `users`: login-independent account record for future authentication, verification, status, and soft deletion.
- `user_roles`: many-to-many role assignment with assignment audit.
- `sessions`: server-side session records, hashed session identifiers, expiry, idle expiry, and revocation.

### Articles

- `articles`: current article state and metadata.
- `article_revisions`: immutable historical snapshots. `(article_id, revision_number)` is unique.
- `article_workflow_events`: submission, review, change, approval, publication, rejection, and archival history.

Supported article states:

`draft`, `pending_review`, `changes_requested`, `approved`, `published`, `rejected`, `archived`.

Published and archived timestamps are constrained to remain consistent with their status. Meaningful future edits must insert a new revision rather than overwrite a historical revision.

### Media

- `media`: B2 provider metadata, server object key, MIME type, size, checksum, owner, visibility, and processing status.
- `pdf_documents`: PDF-specific metadata linked one-to-one with media.

No binary file data is stored in PostgreSQL.

### Communication

- `newsletter_subscribers`: unique normalized email address, subscription status, verification state, and hashed verification token storage.

### Security

- `audit_logs`: actor, action, entity reference, JSON metadata, IP, and user agent.
- `password_reset_tokens`: one-way token hash, expiry, usage, and owner.
- `email_verification_tokens`: one-way token hash, expiry, usage, and owner.

## Constraints and indexes

Foreign keys prevent orphaned records. Users and articles use restrict deletion where history must remain; sessions, roles assignments, revision snapshots, and workflow events use cascading deletion where appropriate. Unique constraints protect user and subscriber emails, slugs, object keys, role slugs, session hashes, and token hashes.

Check constraints validate publication states, account states, media visibility and processing states, revision numbers, page counts, slug shape, and time consistency.

Indexes cover user roles, article author/status/category/publication time, revision history, workflow history, active sessions, token expiry, audit activity, subscriber status, and media ownership.
