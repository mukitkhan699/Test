-- Rollback of 005_article_workflow_states.
--
-- "submitted" is a Phase D addition. The pre-Phase D constraint does not allow
-- "submitted", so any rows using it are converted back to the legacy
-- "pending_review" state before the original constraint is restored. This keeps
-- the rollback data-safe even after Phase D articles exist.

UPDATE articles SET status = 'pending_review' WHERE status = 'submitted';
UPDATE article_revisions SET status = 'pending_review' WHERE status = 'submitted';

ALTER TABLE article_revisions
  DROP CONSTRAINT IF EXISTS article_revisions_status_check,
  ADD CONSTRAINT article_revisions_status_check CHECK (
    status IS NULL OR status IN (
      'draft', 'pending_review', 'changes_requested', 'approved',
      'published', 'rejected', 'archived'
    )
  );

ALTER TABLE articles
  DROP CONSTRAINT IF EXISTS articles_status_check,
  ADD CONSTRAINT articles_status_check CHECK (
    status IN ('draft', 'pending_review', 'changes_requested', 'approved',
               'published', 'rejected', 'archived')
  );
