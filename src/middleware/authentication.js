const sessionService = require("../services/session-service");
const { parseCookies } = require("../utils/cookies");
const pool = require("../database/pool");

async function requireSession(req, res, next) {
  if (process.env.AUTH_API_ENABLED !== "true") {
    return res.status(404).json({ error: "Not found" });
  }

  const cookies = parseCookies(req.headers.cookie);
  const sessionId = cookies[sessionService.SESSION_COOKIE_NAME];
  if (!sessionId) {
    return res.status(401).json({ error: "Authentication required" });
  }

  try {
    const auth = await sessionService.validateSession(pool, sessionId);
    if (!auth) {
      return res.status(401).json({ error: "Authentication required" });
    }
    req.auth = auth;
    return next();
  } catch (_error) {
    return res.status(503).json({ error: "Authentication unavailable" });
  }
}

async function optionalSession(req, res, next) {
  if (process.env.AUTH_API_ENABLED !== "true") {
    return res.status(404).json({ error: "Not found" });
  }

  const cookies = parseCookies(req.headers.cookie);
  const sessionId = cookies[sessionService.SESSION_COOKIE_NAME];
  if (!sessionId) {
    return next();
  }

  try {
    const auth = await sessionService.validateSession(pool, sessionId);
    if (auth) {
      req.auth = auth;
    }
  } catch (_error) {
    // Invalid/expired/malformed session: fall back to public browsing.
  }
  return next();
}

module.exports = { requireSession, optionalSession };
