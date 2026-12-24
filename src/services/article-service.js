const { withTransaction } = require("../database/transaction");
const articleRepository = require("../repositories/article-repository");
const authorization = require("../services/authorization-service");

const ARTICLE_STATES = Object.freeze([
  "draft", "submitted", "changes_requested", "approved", "published", "archived",
]);

const EDITABLE_STATES = Object.freeze(["draft", "changes_requested"]);

const TRANSITIONS = Object.freeze({
  draft: ["submitted"],
  submitted: ["changes_requested", "approved"],
  changes_requested: ["submitted", "draft"],
  approved: ["published", "archived"],
  published: ["archived"],
  archived: [],
});

const CONTENT_FIELDS = Object.freeze([
  "title", "summary", "body", "category", "tags", "coverMediaId",
  "seoTitle", "seoDescription",
]);
const MUTABLE_FIELDS = Object.freeze([
  ...CONTENT_FIELDS, "slug",
]);

class ArticleError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function isValidState(status) {
  return ARTICLE_STATES.includes(status);
}

function canTransition(from, to) {
  return Boolean(from && to) && [...(TRANSITIONS[from] || [])].includes(to);
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  return [...new Set(
    tags
      .filter((tag) => typeof tag === "string" && tag.trim().length > 0)
      .map((tag) => tag.trim())
  )].slice(0, 20);
}

function validateSlug(slug) {
  if (typeof slug !== "string" || slug.length < 1 || slug.length > 300) {
    return "Slug must be between 1 and 300 characters";
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    return "Slug must contain lowercase letters, numbers, and hyphens only";
  }
  return null;
}

function viewerFromAuth(auth) {
  if (!auth) return { roles: [], userId: null };
  return {
    roles: auth.user && auth.user.roles ? auth.user.roles : [],
    userId: auth.user && auth.user.id ? String(auth.user.id) : null,
  };
}

function isArticleVisible(article, viewer) {
  if (article.status === "published") return true;
  const roles = viewer.roles || [];
  if (authorization.hasRole(roles, "administrator")) return true;
  if (authorization.hasRole(roles, "editor")) return true;
  if (authorization.hasRole(roles, "contributor")
      && viewer.userId
      && String(article.author_id) === viewer.userId) {
    return true;
  }
  return false;
}

function serializeArticle(article) {
  if (!article) return null;
  return {
    id: article.id,
    title: article.title,
    slug: article.slug,
    summary: article.summary,
    body: article.body,
    authorId: article.author_id,
    category: article.category,
    tags: article.tags || [],
    coverMediaId: article.cover_media_id,
    seoTitle: article.seo_title,
    seoDescription: article.seo_description,
    status: article.status,
    createdAt: article.created_at,
    updatedAt: article.updated_at,
    publishedAt: article.published_at,
    archivedAt: article.archived_at,
  };
}

async function createArticle(pool, { auth, input }) {
  const viewer = viewerFromAuth(auth);
  if (!authorization.hasPermission(viewer.roles, "articles.create")) {
    throw new ArticleError("FORBIDDEN", "Cannot create articles", 403);
  }

  const { title, slug, summary, body, category, tags, coverMediaId,
    seoTitle, seoDescription } = input || {};

  if (typeof title !== "string" || title.length < 1 || title.length > 300) {
    throw new ArticleError("INVALID_TITLE",
      "Title must be between 1 and 300 characters");
  }
  const slugError = validateSlug(slug);
  if (slugError) throw new ArticleError("INVALID_SLUG", slugError);
  if (typeof body !== "string") throw new ArticleError("INVALID_BODY", "Body is required");
  const normalizedTags = normalizeTags(tags);

  return withTransaction(pool, async (client) => {
    const existing = await articleRepository.findArticleBySlug(client, slug);
    if (existing) {
      throw new ArticleError("SLUG_TAKEN", "Slug already in use", 409);
    }
    let article;
    try {
      article = await articleRepository.insertArticle(client, {
        authorId: viewer.userId, title, slug, summary, body, category,
        tags: normalizedTags, coverMediaId, seoTitle, seoDescription,
        status: "draft",
      });
    } catch (error) {
      if (error && error.code === "23505") {
        throw new ArticleError("SLUG_TAKEN", "Slug already in use", 409);
      }
      throw error;
    }
    const revisionNumber = await articleRepository.getNextRevisionNumber(client, article.id);
    await articleRepository.insertRevision(client, {
      articleId: article.id, revisionNumber, revisionAuthorId: viewer.userId,
      title, summary, body, category, tags: normalizedTags, coverMediaId,
      seoTitle, seoDescription, status: "draft",
    });
    return article;
  });
}

async function getArticle(pool, id, auth) {
  const viewer = viewerFromAuth(auth);
  const article = await withTransaction(pool, async (client) =>
    articleRepository.findArticleById(client, id)
  );
  if (!article) return null;
  if (!isArticleVisible(article, viewer)) return null;
  return article;
}

async function listArticles(pool, query, auth) {
  const viewer = viewerFromAuth(auth);
  return articleRepository.listArticles(pool, {
    limit: query.limit,
    offset: query.offset,
    status: query.status,
    authorId: query.author,
    viewer,
  });
}

/**
 * Edit an article under optimistic-concurrency protection.
 *
 * Concurrency safety is guaranteed by:
 *   1. SELECT ... FOR UPDATE on the article row (acquired below within this
 *      transaction), which serializes concurrent writers at the database level;
 *   2. the If-Match precondition checked against the article's updated_at before
 *      any mutation, rejecting edits against a stale version with 409.
 *
 * The database-level WHERE updated_at = $2 guard is intentionally not repeated in
 * updateArticle: PostgreSQL timestamptz stores microsecond precision while JS
 * Date serializes only to milliseconds, so an equality comparison against a
 * previously-read value would spuriously fail on successful edits. FOR UPDATE +
 * If-Match provide equivalent lost-update protection without the precision
 * mismatch.
 */
async function editArticle(pool, { articleId, auth, input, ifMatch }) {
  const viewer = viewerFromAuth(auth);
  const isAdmin = authorization.hasRole(viewer.roles, "administrator");

  return withTransaction(pool, async (client) => {
    const article = await articleRepository.findArticleById(client, articleId, {
      forUpdate: true,
    });
    if (!article) throw new ArticleError("NOT_FOUND", "Article not found", 404);

    const isContributorOwner = authorization.hasRole(viewer.roles, "contributor")
      && viewer.userId
      && String(article.author_id) === viewer.userId
      && EDITABLE_STATES.includes(article.status);
    if (!isAdmin && !isContributorOwner) {
      throw new ArticleError("FORBIDDEN", "Cannot edit this article", 403);
    }

    if (ifMatch === undefined) {
      throw new ArticleError("PRECONDITION_REQUIRED",
        "If-Match header is required", 400);
    }
    const currentEtag = article.updated_at instanceof Date
      ? article.updated_at.toISOString()
      : String(article.updated_at);
    if (currentEtag !== String(ifMatch)) {
      throw new ArticleError("CONFLICT",
        "Article was modified by another user", 409);
    }

    const updates = {};
    let slugChanged = false;
    if ("slug" in input) {
      const slugError = validateSlug(input.slug);
      if (slugError) throw new ArticleError("INVALID_SLUG", slugError);
      if (String(input.slug) !== String(article.slug)) {
        slugChanged = true;
      }
    }
    let contentChanged = false;
    for (const field of MUTABLE_FIELDS) {
      if (!(field in input)) continue;
      const value = input[field];
      updates[field] = value;
      if (CONTENT_FIELDS.includes(field)) {
        const current = article[columnName(field)];
        if (String(value) !== String(current)) contentChanged = true;
      }
    }
    if (Object.keys(updates).length === 0) {
      throw new ArticleError("NO_CHANGES", "No updatable fields provided", 400);
    }

    if (contentChanged) {
      const revisionNumber = await articleRepository.getNextRevisionNumber(client, article.id);
      const merged = {
        title: updates.title !== undefined ? updates.title : article.title,
        summary: updates.summary !== undefined ? updates.summary : article.summary,
        body: updates.body !== undefined ? updates.body : article.body,
        category: updates.category !== undefined ? updates.category : article.category,
        tags: updates.tags !== undefined ? updates.tags : article.tags,
        coverMediaId: updates.coverMediaId !== undefined
          ? updates.coverMediaId : article.cover_media_id,
        seoTitle: updates.seoTitle !== undefined ? updates.seoTitle : article.seo_title,
        seoDescription: updates.seoDescription !== undefined
          ? updates.seoDescription : article.seo_description,
        status: article.status,
      };
      try {
        await articleRepository.insertRevision(client, {
          articleId: article.id, revisionNumber, revisionAuthorId: viewer.userId,
          title: merged.title, summary: merged.summary, body: merged.body,
          category: merged.category, tags: normalizeTags(merged.tags),
          coverMediaId: merged.coverMediaId, seoTitle: merged.seoTitle,
          seoDescription: merged.seoDescription, status: merged.status,
        });
      } catch (error) {
        if (error && error.code === "23505") {
          throw new ArticleError("CONFLICT",
            "Article was modified by another user", 409);
        }
        throw error;
      }
    }

    if (slugChanged) {
      const existing = await articleRepository.findArticleBySlug(client, input.slug);
      if (existing && String(existing.id) !== String(articleId)) {
        throw new ArticleError("SLUG_TAKEN", "Slug already in use", 409);
      }
    }

    const updated = await articleRepository.updateArticle(client, articleId, updates);
    if (!updated) {
      throw new ArticleError("CONFLICT", "Article was modified by another user", 409);
    }
    return updated;
  });
}

function columnName(field) {
  const map = {
    coverMediaId: "cover_media_id",
    seoTitle: "seo_title",
    seoDescription: "seo_description",
  };
  return map[field] || field;
}

async function submitArticle(pool, { articleId, auth }) {
  const viewer = viewerFromAuth(auth);
  const isAdmin = authorization.hasRole(viewer.roles, "administrator");
  if (!isAdmin && !authorization.hasPermission(viewer.roles, "articles.submit_own")) {
    throw new ArticleError("FORBIDDEN", "Cannot submit articles", 403);
  }

  return withTransaction(pool, async (client) => {
    const article = await articleRepository.findArticleById(client, articleId);
    if (!article) throw new ArticleError("NOT_FOUND", "Article not found", 404);

    if (!isAdmin && String(article.author_id) !== viewer.userId) {
      throw new ArticleError("FORBIDDEN", "Can only submit own articles", 403);
    }
    if (!canTransition(article.status, "submitted")) {
      throw new ArticleError("INVALID_TRANSITION",
        `Cannot submit from ${article.status}`, 409);
    }

    await articleRepository.updateArticleStatus(client, articleId, "submitted");
    await articleRepository.insertWorkflowEvent(client, {
      articleId, actingUserId: viewer.userId, eventType: "submitted",
      metadata: { from: article.status, to: "submitted" },
    });
    return articleRepository.findArticleById(client, articleId);
  });
}

async function requestChanges(pool, { articleId, auth, comment }) {
  const viewer = viewerFromAuth(auth);
  if (!authorization.hasPermission(viewer.roles, "articles.request_changes")) {
    throw new ArticleError("FORBIDDEN", "Cannot request changes", 403);
  }

  return withTransaction(pool, async (client) => {
    const article = await articleRepository.findArticleById(client, articleId);
    if (!article) throw new ArticleError("NOT_FOUND", "Article not found", 404);
    if (!canTransition(article.status, "changes_requested")) {
      throw new ArticleError("INVALID_TRANSITION",
        `Cannot request changes from ${article.status}`, 409);
    }

    await articleRepository.updateArticleStatus(client, articleId, "changes_requested");
    await articleRepository.insertWorkflowEvent(client, {
      articleId, actingUserId: viewer.userId, eventType: "changes_requested",
      metadata: { from: article.status, to: "changes_requested" },
      comment: typeof comment === "string" ? comment.trim() || null : null,
    });
    return articleRepository.findArticleById(client, articleId);
  });
}

async function approveArticle(pool, { articleId, auth }) {
  const viewer = viewerFromAuth(auth);
  const isAdmin = authorization.hasRole(viewer.roles, "administrator");
  if (!isAdmin && !authorization.hasPermission(viewer.roles, "articles.approve")) {
    throw new ArticleError("FORBIDDEN", "Cannot approve articles", 403);
  }

  return withTransaction(pool, async (client) => {
    const article = await articleRepository.findArticleById(client, articleId);
    if (!article) throw new ArticleError("NOT_FOUND", "Article not found", 404);
    if (!canTransition(article.status, "approved")) {
      throw new ArticleError("INVALID_TRANSITION",
        `Cannot approve from ${article.status}`, 409);
    }
    if (!isAdmin && String(article.author_id) === viewer.userId) {
      throw new ArticleError("SELF_APPROVAL",
        "Cannot approve your own submission", 403);
    }

    await articleRepository.updateArticleStatus(client, articleId, "approved");
    await articleRepository.insertWorkflowEvent(client, {
      articleId, actingUserId: viewer.userId, eventType: "approved",
      metadata: { from: article.status, to: "approved" },
    });
    return articleRepository.findArticleById(client, articleId);
  });
}

async function publishArticle(pool, { articleId, auth }) {
  const viewer = viewerFromAuth(auth);
  const isAdmin = authorization.hasRole(viewer.roles, "administrator");
  if (!isAdmin && !authorization.hasPermission(viewer.roles, "articles.publish")) {
    throw new ArticleError("FORBIDDEN", "Cannot publish articles", 403);
  }

  return withTransaction(pool, async (client) => {
    const article = await articleRepository.findArticleById(client, articleId);
    if (!article) throw new ArticleError("NOT_FOUND", "Article not found", 404);
    if (!canTransition(article.status, "published")) {
      throw new ArticleError("INVALID_TRANSITION",
        `Cannot publish from ${article.status}`, 409);
    }

    await articleRepository.updateArticleStatus(client, articleId, "published");
    await articleRepository.insertWorkflowEvent(client, {
      articleId, actingUserId: viewer.userId, eventType: "published",
      metadata: { from: article.status, to: "published" },
    });
    return articleRepository.findArticleById(client, articleId);
  });
}

async function archiveArticle(pool, { articleId, auth }) {
  const viewer = viewerFromAuth(auth);
  const isAdmin = authorization.hasRole(viewer.roles, "administrator");
  if (!isAdmin && !authorization.hasPermission(viewer.roles, "articles.archive")) {
    throw new ArticleError("FORBIDDEN", "Cannot archive articles", 403);
  }

  return withTransaction(pool, async (client) => {
    const article = await articleRepository.findArticleById(client, articleId);
    if (!article) throw new ArticleError("NOT_FOUND", "Article not found", 404);
    if (!canTransition(article.status, "archived")) {
      throw new ArticleError("INVALID_TRANSITION",
        `Cannot archive from ${article.status}`, 409);
    }

    await articleRepository.updateArticleStatus(client, articleId, "archived");
    await articleRepository.insertWorkflowEvent(client, {
      articleId, actingUserId: viewer.userId, eventType: "archived",
      metadata: { from: article.status, to: "archived" },
    });
    return articleRepository.findArticleById(client, articleId);
  });
}

async function listRevisions(pool, articleId, { limit, offset } = {}) {
  return articleRepository.listRevisions(pool, articleId, { limit, offset });
}

async function listWorkflowEvents(pool, articleId, { limit, offset } = {}) {
  const safeL = articleRepository.safeLimit(limit);
  const safeO = articleRepository.safeOffset(offset);
  const result = await pool.query(
    `SELECT id, article_id, acting_user_id, event_type, metadata, comment, created_at
     FROM article_workflow_events
     WHERE article_id = $1
     ORDER BY created_at DESC
     LIMIT $2 OFFSET $3`,
    [articleId, safeL, safeO]
  );
  return result.rows;
}

module.exports = {
  ArticleError,
  ARTICLE_STATES,
  EDITABLE_STATES,
  TRANSITIONS,
  isValidState,
  canTransition,
  normalizeTags,
  validateSlug,
  viewerFromAuth,
  isArticleVisible,
  serializeArticle,
  createArticle,
  getArticle,
  listArticles,
  editArticle,
  submitArticle,
  requestChanges,
  approveArticle,
  publishArticle,
  archiveArticle,
  listRevisions,
  listWorkflowEvents,
};
