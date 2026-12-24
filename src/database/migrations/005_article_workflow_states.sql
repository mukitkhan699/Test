-- Phase D: add the "submitted" article workflow state.
--
-- The initial schema (001) recognizes "pending_review" as the submitted/review
-- state. Phase D standardizes on "submitted". This migration adds "submitted"
-- as a valid article and revision status while keeping the legacy values so
-- existing data remains valid. The application writes "submitted" going forward.

ALTER TABLE articles
  DROP CONSTRAINT IF EXISTS articles_status_check,
  ADD CONSTRAINT articles_status_check CHECK (
    status IN ('draft', 'submitted', 'changes_requested', 'approved',
               'published', 'archived', 'pending_review', 'rejected')
  );

ALTER TABLE article_revisions
  DROP CONSTRAINT IF EXISTS article_revisions_status_check,
  ADD CONSTRAINT article_revisions_status_check CHECK (
    status IS NULL OR status IN (
      'draft', 'submitted', 'changes_requested', 'approved',
      'published', 'archived', 'pending_review', 'rejected'
    )
  );
