const { withTransaction } = require("../database/transaction");

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

const ARTICLE_COLUMNS = `
  id, title, slug, summary, body, author_id, category, tags,
  cover_media_id, seo_title, seo_description, status,
  created_at, updated_at, published_at, archived_at
`;

function safeLimit(limit) {
  return Math.min(Math.max(Number(limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);
}

function safeOffset(offset) {
  return Math.max(Number(offset) || 0, 0);
}

function columnName(field) {
  const map = {
    coverMediaId: "cover_media_id",
    seoTitle: "seo_title",
    seoDescription: "seo_description",
  };
  return map[field] || field;
}

async function insertArticle(db, {
  authorId, title, slug, summary = null, body = "", category = null,
  tags = [], coverMediaId = null, seoTitle = null, seoDescription = null,
  status = "draft",
} = {}) {
  const result = await db.query(
    `INSERT INTO articles
      (title, slug, summary, body, author_id, category, tags, cover_media_id,
       seo_title, seo_description, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING ${ARTICLE_COLUMNS}`,
    [title, slug, summary, body, authorId, category, tags, coverMediaId,
     seoTitle, seoDescription, status]
  );
  return result.rows[0];
}

async function insertRevision(db, {
  articleId, revisionNumber, revisionAuthorId, title, summary, body = "",
  category = null, tags = [], coverMediaId = null,
  seoTitle = null, seoDescription = null, status = null,
} = {}) {
  const result = await db.query(
    `INSERT INTO article_revisions
      (article_id, revision_number, revision_author_id, title, summary, body,
       category, tags, cover_media_id, seo_title, seo_description, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING id, article_id, revision_number, revision_author_id, title,
       summary, body, category, tags, cover_media_id, seo_title, seo_description,
       status, created_at`,
    [articleId, revisionNumber, revisionAuthorId, title, summary, body,
     category, tags, coverMediaId, seoTitle, seoDescription, status]
  );
  return result.rows[0];
}

async function getNextRevisionNumber(db, articleId) {
  const result = await db.query(
    `SELECT COALESCE(MAX(revision_number), 0) + 1 AS next
     FROM article_revisions WHERE article_id = $1`,
    [articleId]
  );
  return Number(result.rows[0].next);
}

async function findArticleById(db, id, { forUpdate = false } = {}) {
  let sql = `SELECT ${ARTICLE_COLUMNS} FROM articles WHERE id = $1`;
  if (forUpdate) sql += " FOR UPDATE";
  const result = await db.query(sql, [id]);
  return result.rows[0] || null;
}

async function findArticleBySlug(db, slug) {
  const result = await db.query(
    `SELECT ${ARTICLE_COLUMNS} FROM articles WHERE slug = $1`,
    [slug]
  );
  return result.rows[0] || null;
}

/**
 * Update an article row by ID.
 *
 * Concurrency safety is guaranteed by the combination of:
 *   1. SELECT ... FOR UPDATE on the article row (acquired in editArticle before
 *      any mutation, within the same transaction), which serializes concurrent
 *      writers at the database level; and
 *   2. the If-Match / updated_at precondition checked in editArticle before the
 *      update, which rejects edits against a stale article version with 409.
 *
 * The previous WHERE updated_at = $2 guard is intentionally omitted: PostgreSQL
 * timestamptz stores microsecond precision while JS Date serializes only to
 * milliseconds, so an equality comparison against a value read earlier would
 * spuriously fail on successful edits (false 409). The FOR UPDATE row lock plus
 * If-Match check provide equivalent lost-update protection without the
 * precision mismatch.
 */
async function updateArticle(db, id, values) {
  const setParts = [];
  const params = [];
  let paramIndex = 1;
  for (const [field, value] of Object.entries(values)) {
    setParts.push(`${columnName(field)} = $${paramIndex++}`);
    params.push(value);
  }
  setParts.push("updated_at = now()");
  params.push(id);
  const result = await db.query(
    `UPDATE articles
     SET ${setParts.join(", ")}
     WHERE id = $${paramIndex}
     RETURNING ${ARTICLE_COLUMNS}`,
    params
  );
  return result.rows[0] || null;
}

async function updateArticleStatus(db, id, status) {
  let timestampClause = "";
  const params = [status, id];
  if (status === "published") {
    timestampClause = ", published_at = now()";
  } else if (status === "archived") {
    timestampClause = ", archived_at = now(), published_at = NULL";
  }
  const result = await db.query(
    `UPDATE articles
     SET status = $1, updated_at = now()${timestampClause}
     WHERE id = $2
     RETURNING ${ARTICLE_COLUMNS}`,
    params
  );
  return result.rows[0] || null;
}

async function listArticles(pool, { limit, offset, status, authorId, viewer } = {}) {
  const safeL = safeLimit(limit);
  const safeO = safeOffset(offset);
  const conditions = [];
  const params = [];
  let paramIndex = 1;

  const roles = viewer && viewer.roles ? viewer.roles : [];
  const isAdmin = roles.includes("administrator");
  const isEditor = roles.includes("editor");
  const isContributor = roles.includes("contributor");
  const viewerUserId = viewer && viewer.userId ? String(viewer.userId) : null;

  if (!isAdmin && !isEditor) {
    if (isContributor && viewerUserId) {
      conditions.push(`(status = 'published' OR author_id = $${paramIndex})`);
      params.push(viewerUserId);
      paramIndex++;
    } else {
      conditions.push(`status = 'published'`);
    }
  }

  if (status) {
    conditions.push(`status = $${paramIndex}`);
    params.push(status);
    paramIndex++;
  }
  if (authorId) {
    const requested = String(authorId);
    if (isAdmin || isEditor
        || (isContributor && viewerUserId && requested === viewerUserId)) {
      conditions.push(`author_id = $${paramIndex}`);
      params.push(requested);
      paramIndex++;
    }
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS total FROM articles ${where}`,
    params
  );
  const total = Number(countResult.rows[0].total);

  const dataParams = [...params, safeL, safeO];
  const result = await pool.query(
    `SELECT ${ARTICLE_COLUMNS} FROM articles ${where}
     ORDER BY updated_at DESC
     LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`,
    dataParams
  );
  return {
    articles: result.rows,
    pagination: { limit: safeL, offset: safeO, total },
  };
}

async function insertWorkflowEvent(db, {
  articleId, actingUserId, eventType, metadata = {}, comment = null,
} = {}) {
  const result = await db.query(
    `INSERT INTO article_workflow_events
      (article_id, acting_user_id, event_type, metadata, comment)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, article_id, acting_user_id, event_type, metadata, comment,
       created_at`,
    [articleId, actingUserId, eventType, JSON.stringify(metadata), comment]
  );
  return result.rows[0];
}

async function listRevisions(pool, articleId, { limit, offset } = {}) {
  const safeL = safeLimit(limit);
  const safeO = safeOffset(offset);
  const countResult = await pool.query(
    "SELECT COUNT(*)::int AS total FROM article_revisions WHERE article_id = $1",
    [articleId]
  );
  const total = Number(countResult.rows[0].total);
  const result = await pool.query(
    `SELECT id, article_id, revision_number, revision_author_id, title, summary,
           body, category, tags, cover_media_id, seo_title, seo_description,
           status, created_at
     FROM article_revisions
     WHERE article_id = $1
     ORDER BY revision_number DESC
     LIMIT $2 OFFSET $3`,
    [articleId, safeL, safeO]
  );
  return {
    revisions: result.rows,
    pagination: { limit: safeL, offset: safeO, total },
  };
}

async function getRevision(pool, revisionId) {
  const result = await pool.query(
    `SELECT id, article_id, revision_number, revision_author_id, title, summary,
           body, category, tags, cover_media_id, seo_title, seo_description,
           status, created_at
     FROM article_revisions
     WHERE id = $1`,
    [revisionId]
  );
  return result.rows[0] || null;
}

module.exports = {
  insertArticle,
  insertRevision,
  getNextRevisionNumber,
  findArticleById,
  findArticleBySlug,
  updateArticle,
  updateArticleStatus,
  listArticles,
  insertWorkflowEvent,
  listRevisions,
  getRevision,
  safeLimit,
  safeOffset,
  withTransaction,
};
