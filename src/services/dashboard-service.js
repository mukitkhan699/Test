const { Pool } = require("pg");

const pool = require("../database/pool");

async function getDashboardSummary(pool) {
  const [
    userStats,
    articleStats,
    workflowStats,
    newsletterStats,
    mediaStats,
    auditStats,
  ] = await Promise.all([
    getUserStats(pool),
    getArticleStats(pool),
    getWorkflowStats(pool),
    getNewsletterStats(pool),
    getMediaStats(pool),
    getAuditStats(pool),
  ]);

  return {
    users: userStats,
    articles: articleStats,
    workflow: workflowStats,
    newsletter: newsletterStats,
    media: mediaStats,
    audit: auditStats,
    generatedAt: new Date().toISOString(),
  };
}

async function getUserStats(pool) {
  const result = await pool.query(
    `SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE account_status = 'active')::int AS active,
      COUNT(*) FILTER (WHERE account_status = 'disabled')::int AS disabled,
      COUNT(*) FILTER (WHERE account_status = 'pending')::int AS pending,
      COUNT(*) FILTER (WHERE account_status = 'deleted')::int AS deleted,
      COUNT(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS softDeleted
     FROM users`
  );
  const total = result.rows[0];

  const roleResult = await pool.query(
    `SELECT r.slug AS role, COUNT(*)::int AS count
     FROM users u
     JOIN user_roles ur ON ur.user_id = u.id
     JOIN roles r ON r.id = ur.role_id
     WHERE u.deleted_at IS NULL
     GROUP BY r.slug`
  );
  const roles = {};
  for (const row of roleResult.rows) {
    roles[row.role] = row.count;
  }

  return {
    total: total.total,
    active: total.active,
    disabled: total.disabled,
    pending: total.pending,
    deleted: total.deleted,
    softDeleted: total.softDeleted,
    byRole: roles,
  };
}

async function getArticleStats(pool) {
  const result = await pool.query(
    `SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE status = 'draft')::int AS draft,
      COUNT(*) FILTER (WHERE status = 'submitted')::int AS submitted,
      COUNT(*) FILTER (WHERE status = 'changes_requested')::int AS changesRequested,
      COUNT(*) FILTER (WHERE status = 'approved')::int AS approved,
      COUNT(*) FILTER (WHERE status = 'published')::int AS published,
      COUNT(*) FILTER (WHERE status = 'archived')::int AS archived
     FROM articles`
  );
  const byStatus = result.rows[0];

  const categoryResult = await pool.query(
    `SELECT category, COUNT(*)::int AS count
     FROM articles
     WHERE category IS NOT NULL
     GROUP BY category`
  );
  const byCategory = {};
  for (const row of categoryResult.rows) {
    byCategory[row.category] = row.count;
  }

  return {
    total: byStatus.total,
    byStatus: {
      draft: byStatus.draft,
      submitted: byStatus.submitted,
      changesRequested: byStatus.changesRequested,
      approved: byStatus.approved,
      published: byStatus.published,
      archived: byStatus.archived,
    },
    byCategory,
  };
}

async function getWorkflowStats(pool) {
  const result = await pool.query(
    `SELECT event_type, COUNT(*)::int AS count
     FROM article_workflow_events
     GROUP BY event_type`
  );
  const byEvent = {};
  for (const row of result.rows) {
    byEvent[row.event_type] = row.count;
  }

  const totalResult = await pool.query(
    `SELECT COUNT(*)::int AS total FROM article_workflow_events`
  );

  return {
    total: totalResult.rows[0].total,
    byEvent,
  };
}

async function getNewsletterStats(pool) {
  const result = await pool.query(
    `SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE subscription_status = 'subscribed')::int AS subscribed,
      COUNT(*) FILTER (WHERE subscription_status = 'pending')::int AS pending,
      COUNT(*) FILTER (WHERE subscription_status = 'unsubscribed')::int AS unsubscribed,
      COUNT(*) FILTER (WHERE verification_status = 'verified')::int AS verified,
      COUNT(*) FILTER (WHERE verification_status = 'unverified')::int AS unverified
     FROM newsletter_subscribers`
  );
  return result.rows[0];
}

async function getMediaStats(pool) {
  const result = await pool.query(
    `SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE visibility = 'public')::int AS public,
      COUNT(*) FILTER (WHERE visibility = 'private')::int AS private,
      COUNT(*) FILTER (WHERE processing_status = 'pending')::int AS pending,
      COUNT(*) FILTER (WHERE processing_status = 'processing')::int AS processing,
      COUNT(*) FILTER (WHERE processing_status = 'ready')::int AS ready,
      COUNT(*) FILTER (WHERE processing_status = 'failed')::int AS failed,
      COUNT(*) FILTER (WHERE processing_status = 'deleted')::int AS deleted,
      SUM(file_size_bytes)::int AS totalSizeBytes
     FROM media`
  );
  return result.rows[0];
}

async function getAuditStats(pool) {
  const result = await pool.query(
    `SELECT action, COUNT(*)::int AS count
     FROM audit_logs
     GROUP BY action`
  );
  const byAction = {};
  for (const row of result.rows) {
    byAction[row.action] = row.count;
  }

  const recentResult = await pool.query(
    `SELECT id, acting_user_id, action, entity_type, entity_id, created_at
     FROM audit_logs
     ORDER BY created_at DESC
     LIMIT 10`
  );

  return {
    total: Object.values(byAction).reduce((sum, count) => sum + count, 0),
    byAction,
    recent: recentResult.rows,
  };
}

module.exports = {
  getDashboardSummary,
  getUserStats,
  getArticleStats,
  getWorkflowStats,
  getNewsletterStats,
  getMediaStats,
  getAuditStats,
};
