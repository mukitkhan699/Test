const express = require("express");
const pool = require("../database/pool");
const { withTransaction } = require("../database/transaction");
const authService = require("../services/auth-service");
const tokenService = require("../services/token-service");
const userRepository = require("../repositories/user-repository");
const { createRateLimiter } = require("../middleware/rate-limit");
const sessionService = require("../services/session-service");
const { requireSession } = require("../middleware/authentication");
const { requireCsrf } = require("../middleware/csrf");
const {
  parseCookies,
  getSessionCookieOptions,
  clearSessionCookie,
  CSRF_COOKIE_NAME,
  serializeCsrfCookie,
  clearCsrfCookie,
} = require("../utils/cookies");
const { requireExpectedOrigin } = require("../middleware/origin");
const { normalizeEmail } = require("../utils/validation");
const { hashPassword, validatePasswordPolicy } = require("../utils/password");

const router = express.Router();

const registrationLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many registration attempts",
  pool,
});

const loginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: "Too many login attempts",
  pool,
});

const resetRequestLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 3,
  message: "Too many password reset requests",
  pool,
});

const resetConfirmLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many password reset confirmation attempts",
  pool,
});

const verifyRequestLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 3,
  message: "Too many email verification requests",
  pool,
});

const verifyConfirmLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many email verification confirmation attempts",
  pool,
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

    res.setHeader("Set-Cookie", [
      sessionService.serializeSessionCookie(session.id, session.expiresAt),
      serializeCsrfCookie(session.csrfToken, session.expiresAt),
    ]);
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
    res.setHeader("Set-Cookie", [clearSessionCookie(), clearCsrfCookie()]);
    res.status(200).json({ status: "logged_out" });
  } catch (error) {
    next(error);
  }
});

router.get("/me", requireSession, async (req, res, next) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const supplied = cookies[CSRF_COOKIE_NAME];
    let csrfToken = supplied;

    if (!sessionService.isValidCsrfToken(supplied, req.auth.csrfTokenHash)) {
      // Restore CSRF state for sessions created before the CSRF cookie
      // existed, or when the cookie is missing/invalid. The new token is
      // bound to this session by replacing its stored hash.
      csrfToken = await sessionService.rotateCsrfToken(pool, req.auth.sessionDbId);
      res.setHeader("Set-Cookie", [
        serializeCsrfCookie(csrfToken, req.auth.expiresAt),
      ]);
    }

    res.status(200).json({
      status: "authenticated",
      user: req.auth.user,
      csrfToken,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/auth/password-reset/request
router.post("/password-reset/request", resetRequestLimiter, async (req, res, next) => {
  try {
    const email = normalizeEmail(req.body?.email);
    if (!email) {
      return res.status(400).json({ error: "Invalid email address" });
    }

    // Check email transport readiness before creating any token. Checking
    // before account lookup also keeps the unavailable response uniform
    // for existing and non-existing addresses.
    if (!tokenService.isEmailTransportReady()) {
      return res.status(503).json({ error: "Email delivery unavailable" });
    }

    const user = await userRepository.findCredentialByEmail(pool, email);
    if (!user || user.deleted_at || user.account_status !== "active") {
      // Generic response to prevent account enumeration
      return res.status(200).json({ status: "reset_token_requested" });
    }

    let created = null;
    try {
      created = await tokenService.createToken(pool, {
        userId: user.id,
        table: "password_reset_tokens",
      });
      await tokenService.sendToken(
        email,
        created.plainToken,
        "password-reset",
        pool,
        { userId: user.id }
      );
    } catch (error) {
      // Creation failures are internal errors; delivery failures use a
      // generic response. Tokens are revoked only when delivery definitely
      // did not happen: missing configuration (EMAIL_NOT_CONFIGURED) or an
      // explicitly identified permanent recipient-specific rejection
      // (error.shouldRevoke === true). All other failures — OAuth credential
      // errors, quota errors, insufficient permissions, rate limiting,
      // provider outages, network timeouts, invalid MIME, ambiguous
      // outcomes — preserve the token until its expiration.
      if (!created) {
        return next(error);
      }
      const shouldRevoke =
        error &&
        (error.code === "EMAIL_NOT_CONFIGURED" ||
          (!error.isRetryable && error.shouldRevoke === true));
      if (shouldRevoke && created.tokenId) {
        try {
          await tokenService.revokeToken(pool, {
            tokenId: created.tokenId,
            table: "password_reset_tokens",
          });
        } catch (_revokeError) {
          // Best-effort revocation; delivery failure is the primary error.
        }
      }
      return res.status(503).json({ error: "Email delivery unavailable" });
    }

    return res.status(200).json({ status: "reset_token_requested" });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/auth/password-reset/confirm
router.post(
  "/password-reset/confirm",
  resetConfirmLimiter,
  async (req, res, next) => {
    try {
      const { token, password } = req.body || {};
      if (typeof token !== "string" || typeof password !== "string") {
        return res.status(400).json({ error: "Token and password are required" });
      }

      const passwordError = validatePasswordPolicy(password);
      if (passwordError) {
        return res.status(400).json({ error: passwordError });
      }

      let userId;
      try {
        const result = await tokenService.consumeToken(pool, {
          token,
          table: "password_reset_tokens",
        });
        userId = result.userId;
      } catch (error) {
        if (error.code === "TOKEN_INVALID") {
          return res.status(404).json({ error: "Invalid or expired reset token" });
        }
        throw error;
      }

      const passwordHash = hashPassword(password);

      await withTransaction(pool, async (client) => {
        await client.query(
          `UPDATE users
           SET password_hash = $1, updated_at = now()
           WHERE id = $2`,
          [passwordHash, userId]
        );

        await client.query(
          `UPDATE sessions
           SET revoked_at = COALESCE(revoked_at, now()),
               idle_expires_at = LEAST(idle_expires_at, now())
           WHERE user_id = $1`,
          [userId]
        );

        await client.query(
          `INSERT INTO audit_logs
            (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent)
           VALUES ($1, $2, 'user', $3, $4, $5, $6)`,
          [
            userId,
            "password.reset",
            userId,
            JSON.stringify({ reason: "password_reset" }),
            req.ip || null,
            req.get("user-agent") || null,
          ]
        );
      });

      return res.status(200).json({ status: "password_reset" });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/auth/verify-email/request
router.post("/verify-email/request", verifyRequestLimiter, async (req, res, next) => {
  try {
    const email = normalizeEmail(req.body?.email);
    if (!email) {
      return res.status(400).json({ error: "Invalid email address" });
    }

    if (!tokenService.isEmailTransportReady()) {
      return res.status(503).json({ error: "Email delivery unavailable" });
    }

    const user = await userRepository.findCredentialByEmail(pool, email);
    if (!user || user.deleted_at || user.account_status !== "active") {
      return res.status(200).json({ status: "verification_token_requested" });
    }

    // Do not issue unnecessary verification tokens for already-verified accounts
    if (user.email_verified_at) {
      return res.status(200).json({ status: "verification_token_requested" });
    }

    let created = null;
    try {
      created = await tokenService.createToken(pool, {
        userId: user.id,
        table: "email_verification_tokens",
      });
      await tokenService.sendToken(
        email,
        created.plainToken,
        "verify-email",
        pool,
        { userId: user.id }
      );
    } catch (error) {
      if (!created) {
        return next(error);
      }
      const shouldRevoke =
        error &&
        (error.code === "EMAIL_NOT_CONFIGURED" ||
          (!error.isRetryable && error.shouldRevoke === true));
      if (shouldRevoke && created.tokenId) {
        try {
          await tokenService.revokeToken(pool, {
            tokenId: created.tokenId,
            table: "email_verification_tokens",
          });
        } catch (_revokeError) {
          // Best-effort revocation.
        }
      }
      return res.status(503).json({ error: "Email delivery unavailable" });
    }

    return res.status(200).json({ status: "verification_token_requested" });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/auth/verify-email/confirm
router.post(
  "/verify-email/confirm",
  verifyConfirmLimiter,
  async (req, res, next) => {
    try {
      const { token } = req.body || {};
      if (typeof token !== "string") {
        return res.status(400).json({ error: "Token is required" });
      }

      let userId;
      try {
        const result = await tokenService.consumeToken(pool, {
          token,
          table: "email_verification_tokens",
        });
        userId = result.userId;
      } catch (error) {
        if (error.code === "TOKEN_INVALID") {
          return res.status(404).json({ error: "Invalid or expired verification token" });
        }
        throw error;
      }

      await withTransaction(pool, async (client) => {
        await client.query(
          `UPDATE users
           SET email_verified_at = now(), updated_at = now()
           WHERE id = $1`,
          [userId]
        );

        await client.query(
          `INSERT INTO audit_logs
            (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent)
           VALUES ($1, $2, 'user', $3, $4, $5, $6)`,
          [
            userId,
            "email.verified",
            userId,
            JSON.stringify({ reason: "email_verification" }),
            req.ip || null,
            req.get("user-agent") || null,
          ]
        );
      });

      return res.status(200).json({ status: "email_verified" });
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;
