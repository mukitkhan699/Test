const express = require("express");
const pool = require("../database/pool");
const newsletterService = require("../services/newsletter-service");
const { createRateLimiter } = require("../middleware/rate-limit");
const { requireSession } = require("../middleware/authentication");
const { requirePermission } = require("../middleware/require-permission");
const { requireExpectedOrigin } = require("../middleware/origin");
const { normalizeEmail } = require("../utils/validation");

const router = express.Router();

router.use(requireExpectedOrigin);

const subscribeLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: "Too many subscription requests",
  pool,
});

const unsubscribeLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many unsubscribe requests",
  pool,
});

const verifyLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many verification attempts",
  pool,
});

// POST /api/v1/newsletter/subscribe
router.post("/subscribe", subscribeLimiter, async (req, res, next) => {
  try {
    const email = normalizeEmail(req.body?.email);
    if (!email) {
      return res.status(400).json({ error: "Invalid email address" });
    }

    let result;
    try {
      result = await newsletterService.subscribe(pool, { email });
    } catch (error) {
      if (error instanceof newsletterService.NewsletterError) {
        return res.status(error.status).json({ error: error.message });
      }
      throw error;
    }

    // In a future phase, send a confirmation email here.
    // For now, the token is available in development via logs.

    return res.status(200).json({
      status: "subscription_requested",
      alreadySubscribed: result.alreadySubscribed || false,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/newsletter/unsubscribe
router.post("/unsubscribe", unsubscribeLimiter, async (req, res, next) => {
  try {
    const { email, token } = req.body || {};

    if (!email && !token) {
      return res.status(400).json({ error: "Email or token is required" });
    }

    let result;
    try {
      result = await newsletterService.unsubscribe(pool, { email, token });
    } catch (error) {
      if (error instanceof newsletterService.NewsletterError) {
        return res.status(error.status).json({ error: error.message });
      }
      throw error;
    }

    // Generic response to prevent enumeration
    if (result.notFound) {
      return res.status(200).json({ status: "unsubscription_processed" });
    }

    if (result.alreadyUnsubscribed) {
      return res.status(200).json({ status: "already_unsubscribed" });
    }

    return res.status(200).json({ status: "unsubscribed" });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/newsletter/verify-email
router.post("/verify-email", verifyLimiter, async (req, res, next) => {
  try {
    const { token } = req.body || {};
    if (typeof token !== "string") {
      return res.status(400).json({ error: "Token is required" });
    }

    let result;
    try {
      result = await newsletterService.verifyEmail(pool, { token });
    } catch (error) {
      if (error instanceof newsletterService.NewsletterError) {
        return res.status(error.status).json({ error: error.message });
      }
      throw error;
    }

    return res.status(200).json({
      status: "email_verified",
      subscriberId: result.subscriberId,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/admin/newsletter/subscribers
router.get(
  "/admin/subscribers",
  requireSession,
  requirePermission("newsletter.manage"),
  async (req, res, next) => {
    try {
      const { limit, offset, status } = req.query;
      const result = await newsletterService.listSubscribers(pool, {
        limit,
        offset,
        status,
      });
      return res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }
);

// PATCH /api/v1/admin/newsletter/subscribers/:id/status
router.patch(
  "/admin/subscribers/:id/status",
  requireSession,
  requirePermission("newsletter.manage"),
  async (req, res, next) => {
    try {
      const { id: subscriberId } = req.params;
      const { status } = req.body || {};

      if (!status || !["subscribed", "unsubscribed"].includes(status)) {
        return res.status(400).json({ error: "Invalid status" });
      }

      const result = await newsletterService.updateSubscriberStatus(pool, {
        subscriberId,
        status,
        actorId: req.auth.user.id,
      });

      return res.status(200).json({
        status: "updated",
        subscriber: result.subscriber,
        changed: result.changed,
        previousStatus: result.previousStatus,
      });
    } catch (error) {
      if (error instanceof newsletterService.NewsletterError) {
        return res.status(error.status).json({ error: error.message });
      }
      next(error);
    }
  }
);

// GET /api/v1/admin/newsletter/stats
router.get(
  "/admin/stats",
  requireSession,
  requirePermission("newsletter.manage"),
  async (req, res, next) => {
    try {
      const stats = await newsletterService.getSubscriberCount(pool);
      return res.status(200).json(stats);
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;