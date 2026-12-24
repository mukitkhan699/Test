const express = require("express");
const pool = require("../database/pool");
const articleService = require("../services/article-service");
const { requireSession, optionalSession } = require("../middleware/authentication");
const { requireCsrf } = require("../middleware/csrf");
const { requirePermission } = require("../middleware/require-permission");
const { requireExpectedOrigin } = require("../middleware/origin");

const router = express.Router();

router.use(requireExpectedOrigin);

function handleError(error, _req, res, next) {
  if (error && error.status) {
    return res.status(error.status).json({ error: error.message });
  }
  return next(error);
}

// GET /api/v1/articles — published articles publicly; role-based visibility when authenticated.
router.get("/", optionalSession, async (req, res, next) => {
  try {
    const result = await articleService.listArticles(pool, req.query, req.auth);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/articles — create a draft article.
router.post("/",
  requireSession,
  requireCsrf,
  requirePermission("articles.create"),
  async (req, res, next) => {
    try {
      const article = await articleService.createArticle(pool, {
        auth: req.auth,
        input: req.body,
      });
      res.status(201).json({
        status: "created",
        article: articleService.serializeArticle(article),
      });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/articles/:id — public for published, role-based otherwise.
router.get("/:id", async (req, res, next) => {
  try {
    const article = await articleService.getArticle(pool, req.params.id, req.auth);
    if (!article) {
      return res.status(404).json({ error: "Article not found" });
    }
    res.status(200).json({ article: articleService.serializeArticle(article) });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/articles/:id — edit own draft/changes-requested (contributor) or any (administrator).
router.patch("/:id",
  requireSession,
  requireCsrf,
  async (req, res, next) => {
    try {
      const updated = await articleService.editArticle(pool, {
        articleId: req.params.id,
        auth: req.auth,
        input: req.body,
        ifMatch: req.headers["if-match"],
      });
      res.status(200).json({
        status: "updated",
        article: articleService.serializeArticle(updated),
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/articles/:id/submit — submit own draft.
router.post("/:id/submit",
  requireSession,
  requireCsrf,
  requirePermission("articles.submit_own"),
  async (req, res, next) => {
    try {
      const article = await articleService.submitArticle(pool, {
        articleId: req.params.id,
        auth: req.auth,
      });
      res.status(200).json({
        status: "submitted",
        article: articleService.serializeArticle(article),
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/articles/:id/request-changes — editor requests changes with feedback.
router.post("/:id/request-changes",
  requireSession,
  requireCsrf,
  requirePermission("articles.request_changes"),
  async (req, res, next) => {
    try {
      const article = await articleService.requestChanges(pool, {
        articleId: req.params.id,
        auth: req.auth,
        comment: req.body && req.body.comment,
      });
      res.status(200).json({
        status: "changes_requested",
        article: articleService.serializeArticle(article),
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/articles/:id/approve — editor approves a submission (not own).
router.post("/:id/approve",
  requireSession,
  requireCsrf,
  requirePermission("articles.approve"),
  async (req, res, next) => {
    try {
      const article = await articleService.approveArticle(pool, {
        articleId: req.params.id,
        auth: req.auth,
      });
      res.status(200).json({
        status: "approved",
        article: articleService.serializeArticle(article),
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/articles/:id/publish — editor publishes an approved article.
router.post("/:id/publish",
  requireSession,
  requireCsrf,
  requirePermission("articles.publish"),
  async (req, res, next) => {
    try {
      const article = await articleService.publishArticle(pool, {
        articleId: req.params.id,
        auth: req.auth,
      });
      res.status(200).json({
        status: "published",
        article: articleService.serializeArticle(article),
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/articles/:id/archive — editor archives an article.
router.post("/:id/archive",
  requireSession,
  requireCsrf,
  requirePermission("articles.archive"),
  async (req, res, next) => {
    try {
      const article = await articleService.archiveArticle(pool, {
        articleId: req.params.id,
        auth: req.auth,
      });
      res.status(200).json({
        status: "archived",
        article: articleService.serializeArticle(article),
      });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/articles/:id/revisions — revision history (authenticated, visibility protected).
router.get("/:id/revisions",
  requireSession,
  async (req, res, next) => {
    try {
      const article = await articleService.getArticle(pool, req.params.id, req.auth);
      if (!article) {
        return res.status(404).json({ error: "Article not found" });
      }
      const result = await articleService.listWorkflowEvents(pool, req.params.id, req.query);
      // Also return the article's content revisions for the client.
      const content = await articleService.listRevisions(pool, req.params.id, req.query);
      res.status(200).json({
        article: articleService.serializeArticle(article),
        revisions: content.revisions,
        workflowEvents: result,
        pagination: content.pagination,
      });
    } catch (error) {
      next(error);
    }
  }
);

router.use(handleError);

module.exports = router;
