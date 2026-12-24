const express = require("express");
const pool = require("../database/pool");
const authService = require("../services/auth-service");
const { createRateLimiter } = require("../middleware/rate-limit");
const sessionService = require("../services/session-service");
const { requireSession } = require("../middleware/authentication");
const { requireCsrf } = require("../middleware/csrf");
const { parseCookies, getSessionCookieOptions, clearSessionCookie } = require("../utils/cookies");
const { requireExpectedOrigin } = require("../middleware/origin");

const router = express.Router();

const registrationLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many registration attempts",
});

const loginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: "Too many login attempts",
});

router.use((_req, _res, next) => {
  if (process.env.AUTH_API_ENABLED !== "true") {
    const error = new Error("Not found");
    error.status = 404;
    error.code = "NOT_FOUND";
    return next(error);
  }
  return next();
});

router.use(requireExpectedOrigin);

router.post("/register", registrationLimiter, async (req, res, next) => {
  try {
    const user = await authService.register(pool, req.body);
    res.status(201).json({
      status: "registered",
      user: {
        id: user.id,
        email: user.email,
        roles: user.roles,
      },
    });
  } catch (error) {
    next(error);
  }
});

router.post("/login", loginLimiter, async (req, res, next) => {
  try {
    const user = await authService.verifyCredentials(pool, req.body);
    const cookies = parseCookies(req.headers.cookie);
    const oldSessionId = cookies[sessionService.SESSION_COOKIE_NAME];
    const session = await sessionService.createSession(pool, {
      userId: user.id,
      sessionIdToRotate: oldSessionId,
      ipAddress: req.ip,
      userAgent: req.get("user-agent") || null,
    });

    res.setHeader("Set-Cookie", sessionService.serializeSessionCookie(session.id, session.expiresAt));
    res.status(200).json({
      status: "authenticated",
      csrfToken: session.csrfToken,
      user: {
        id: user.id,
        email: user.email,
        roles: user.roles,
      },
    });
  } catch (error) {
    next(error);
  }
});

router.post("/logout", requireSession, requireCsrf, async (req, res, next) => {
  try {
    await sessionService.invalidateSession(pool, req.auth.sessionId);
    res.setHeader("Set-Cookie", clearSessionCookie());
    res.status(200).json({ status: "logged_out" });
  } catch (error) {
    next(error);
  }
});

router.get("/me", requireSession, async (req, res) => {
  res.status(200).json({
    status: "authenticated",
    user: req.auth.user,
  });
});

module.exports = router;
