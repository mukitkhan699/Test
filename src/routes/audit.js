const express = require("express");
const pool = require("../database/pool");
const auditService = require("../services/audit-service");
const { requireSession } = require("../middleware/authentication");
const { requirePermission } = require("../middleware/require-permission");
const { requireExpectedOrigin } = require("../middleware/origin");

const router = express.Router();

router.use(requireExpectedOrigin);

// GET /api/v1/admin/audit/export — export audit logs with filtering
router.get(
  "/export",
  requireSession,
  requirePermission("audit.read"),
  async (req, res, next) => {
    try {
      const {
        limit,
        offset,
        startDate,
        endDate,
        action,
        entityType,
        actorId,
      } = req.query;

      const result = await auditService.exportAuditLogs(pool, {
        limit,
        offset,
        startDate,
        endDate,
        action,
        entityType,
        actorId,
      });

      return res.status(200).json({
        status: "ok",
        ...result,
      });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/admin/audit/stats — audit statistics
router.get(
  "/stats",
  requireSession,
  requirePermission("audit.read"),
  async (req, res, next) => {
    try {
      const {
        startDate,
        endDate,
        action,
        entityType,
        actorId,
      } = req.query;

      const stats = await auditService.getAuditStats(pool, {
        startDate,
        endDate,
        action,
        entityType,
        actorId,
      });

      return res.status(200).json(stats);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/admin/audit/retention-policy — audit retention policy
router.get(
  "/retention-policy",
  requireSession,
  requirePermission("audit.read"),
  async (req, res, next) => {
    try {
      const policy = auditService.getRetentionPolicy();
      return res.status(200).json(policy);
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/admin/audit/cleanup — cleanup expired audit logs (admin only)
router.post(
  "/cleanup",
  requireSession,
  requirePermission("audit.read"),
  async (req, res, next) => {
    try {
      const { retentionDays } = req.body || {};
      const result = await auditService.cleanupExpiredAuditLogs(
        pool,
        retentionDays
      );
      return res.status(200).json({
        status: "ok",
        ...result,
      });
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;