const express = require("express");
const pool = require("../database/pool");
const { requireSession } = require("../middleware/authentication");
const { requirePermission } = require("../middleware/require-permission");
const { requireCsrf } = require("../middleware/csrf");
const { requireExpectedOrigin } = require("../middleware/origin");
const adminRepository = require("../repositories/admin-repository");

const router = express.Router();

router.use((req, res, next) => {
  if (process.env.AUTH_API_ENABLED !== "true") {
    return res.status(404).json({ error: "Not found" });
  }
  return next();
});
router.use(requireExpectedOrigin, requireSession);

router.get("/users",
  requirePermission("users.manage"),
  async (req, res, next) => {
    try {
      const users = await adminRepository.listUsers(pool, req.query);
      res.status(200).json({ users });
    } catch (error) {
      next(error);
    }
  }
);

router.get("/users/:id",
  requirePermission("users.manage"),
  async (req, res, next) => {
    try {
      const user = await adminRepository.getUser(pool, req.params.id);
      if (!user) return res.status(404).json({ error: "User not found" });
      return res.status(200).json({ user });
    } catch (error) {
      return next(error);
    }
  }
);

router.patch("/users/:id/status",
  requireCsrf,
  requirePermission("accounts.manage"),
  async (req, res, next) => {
    try {
      if (!["active", "disabled"].includes(req.body?.status)) {
        return res.status(400).json({ error: "Invalid account status" });
      }
      await adminRepository.updateAccountStatus(pool, {
        targetId: req.params.id,
        status: req.body.status,
        actorId: req.auth.user.id,
        ipAddress: req.ip,
        userAgent: req.get("user-agent") || null,
      });
      return res.status(200).json({ status: "updated" });
    } catch (error) {
      if (error.code === "USER_NOT_FOUND") {
        return res.status(404).json({ error: "User not found" });
      }
      if (error.code === "LAST_ADMINISTRATOR") {
        return res.status(409).json({ error: error.message });
      }
      return next(error);
    }
  }
);

router.put("/users/:id/roles",
  requireCsrf,
  requirePermission("roles.manage"),
  async (req, res, next) => {
    try {
      if (!Array.isArray(req.body?.roles)) {
        return res.status(400).json({ error: "Roles must be an array" });
      }
      await adminRepository.replaceUserRoles(pool, {
        targetId: req.params.id,
        roleSlugs: req.body.roles,
        actorId: req.auth.user.id,
        ipAddress: req.ip,
        userAgent: req.get("user-agent") || null,
      });
      return res.status(200).json({ status: "updated" });
    } catch (error) {
      if (error.code === "USER_NOT_FOUND") {
        return res.status(404).json({ error: "User not found" });
      }
      if (["UNKNOWN_ROLE", "SELF_ESCALATION", "LAST_ADMINISTRATOR"].includes(error.code)) {
        return res.status(error.code === "UNKNOWN_ROLE" ? 400 : 409)
          .json({ error: error.message });
      }
      return next(error);
    }
  }
);

router.get("/audit-logs",
  requirePermission("audit.read"),
  async (req, res, next) => {
    try {
      const logs = await adminRepository.listAuditLogs(pool, req.query);
      res.status(200).json({ logs });
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;
