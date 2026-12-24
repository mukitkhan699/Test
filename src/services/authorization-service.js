const ROLE_PERMISSIONS = Object.freeze({
  administrator: Object.freeze([
    "users.manage",
    "roles.manage",
    "accounts.manage",
    "articles.create",
    "articles.manage",
    "articles.approve",
    "articles.publish",
    "articles.archive",
    "media.manage",
    "audit.read",
    "settings.manage",
    "newsletter.manage",
  ]),
  editor: Object.freeze([
    "articles.view_submitted",
    "articles.review",
    "articles.request_changes",
    "articles.approve",
    "articles.publish",
    "articles.archive",
    "newsletter.manage",
  ]),
  contributor: Object.freeze([
    "articles.create",
    "articles.edit_own",
    "articles.submit_own",
    "articles.view_own",
  ]),
  reader: Object.freeze([
    "profile.manage_own",
    "newsletter.manage_own",
  ]),
});

function normalizeRoles(roles) {
  return Array.isArray(roles)
    ? [...new Set(roles.map((role) => String(role).toLowerCase()))]
    : [];
}

function hasRole(roles, role) {
  return normalizeRoles(roles).includes(role);
}

function hasPermission(roles, permission) {
  return normalizeRoles(roles).some((role) =>
    ROLE_PERMISSIONS[role]?.includes(permission)
  );
}

function getPermissions(roles) {
  return [...new Set(normalizeRoles(roles).flatMap((role) =>
    ROLE_PERMISSIONS[role] || []
  ))].sort();
}

async function getArticleOwnership(pool, articleId) {
  const result = await pool.query(
    `SELECT id, author_id, status
     FROM articles
     WHERE id = $1
     LIMIT 1`,
    [articleId]
  );
  return result.rows[0] || null;
}

const SUBMITTED_LIKE = Object.freeze(["submitted", "pending_review"]);

function canAccessArticle(poolOrArticle, roles, action, article) {
  if (!article) return false;
  if (hasRole(roles, "administrator")) return true;
  if (hasRole(roles, "editor")
      && ["review", "request_changes", "approve", "publish", "archive"].includes(action)) {
    if (action === "review" && SUBMITTED_LIKE.includes(article.status)) return true;
    if (["request_changes", "approve"].includes(action)
        && [...SUBMITTED_LIKE, "changes_requested", "approved"].includes(article.status)) return true;
    if (action === "publish" && article.status === "approved") return true;
    if (action === "archive" && article.status !== "draft" && article.status !== "archived") return true;
  }
  if (hasRole(roles, "contributor")
      && ["view", "edit", "submit", "history"].includes(action)) {
    if (String(article.author_id) !== String(poolOrArticle)) return false;
    if (["edit", "submit"].includes(action)
        && !["draft", "changes_requested"].includes(article.status)) return false;
    return true;
  }
  return false;
}

async function canContributorMutateArticle(pool, userId, roles, articleId) {
  if (hasRole(roles, "administrator")) return true;
  if (hasRole(roles, "editor")
      && hasPermission(roles, "articles.manage")) return true;
  if (!hasRole(roles, "contributor")) return false;

  const article = await getArticleOwnership(pool, articleId);
  if (!article) return false;
  if (String(article.author_id) !== String(userId)) return false;
  return ["draft", "changes_requested"].includes(article.status);
}

module.exports = {
  ROLE_PERMISSIONS,
  normalizeRoles,
  hasRole,
  hasPermission,
  getPermissions,
  getArticleOwnership,
  canAccessArticle,
  canContributorMutateArticle,
};
