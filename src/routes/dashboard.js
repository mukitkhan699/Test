const express = require("express");
const pool = require("../database/pool");
const dashboardService = require("../services/dashboard-service");
const { requireSession } = require("../middleware/authentication");
const { requirePermission } = require("../middleware/require-permission");
const { requireExpectedOrigin } = require("../middleware/origin");

const router = express.Router();

router.use(requireExpectedOrigin);

// GET /api/v1/admin/dashboard/summary — overall dashboard summary
router.get(
  "/summary",
  requireSession,
  requirePermission("audit.read"),
  async (req, res, next) => {
    try {
      const summary = await dashboardService.getDashboardSummary(pool);
      return res.status(200).json(summary);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/admin/dashboard/users — user statistics
router.get(
  "/users",
  requireSession,
  requirePermission("audit.read"),
  async (req, res, next) => {
    try {
      const stats = await dashboardService.getUserStats(pool);
      return res.status(200).json(stats);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/admin/dashboard/articles — article statistics
router.get(
  "/articles",
  requireSession,
  requirePermission("audit.read"),
  async (req, res, next) => {
    try {
      const stats = await dashboardService.getArticleStats(pool);
      return res.status(200).json(stats);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/admin/dashboard/workflow — editorial workflow statistics
router.get(
  "/workflow",
  requireSession,
  requirePermission("audit.read"),
  async (req, res, next) => {
    try {
      const stats = await dashboardService.getWorkflowStats(pool);
      return res.status(200).json(stats);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/admin/dashboard/newsletter — subscriber statistics
router.get(
  "/newsletter",
  requireSession,
  requirePermission("audit.read"),
  async (req, res, next) => {
    try {
      const stats = await dashboardService.getNewsletterStats(pool);
      return res.status(200).json(stats);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/admin/dashboard/media — media statistics
router.get(
  "/media",
  requireSession,
  requirePermission("audit.read"),
  async (req, res, next) => {
    try {
      const stats = await dashboardService.getMediaStats(pool);
      return res.status(200).json(stats);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/admin/dashboard/audit — audit event summary
router.get(
  "/audit",
  requireSession,
  requirePermission("audit.read"),
  async (req, res, next) => {
    try {
      const stats = await dashboardService.getAuditStats(pool);
      return res.status(200).json(stats);
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;