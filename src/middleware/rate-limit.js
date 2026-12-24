const { RateLimiter } = require("../services/rate-limit-service");

/**
 * Create a rate limiter middleware.
 *
 * If a PostgreSQL pool is provided, uses a distributed PostgreSQL-backed
 * rate limiter with row-level locking for multi-instance safety.
 * Otherwise, falls back to a process-local in-memory limiter.
 *
 * @param {Object} options
 * @param {number} options.windowMs - Window duration in milliseconds
 * @param {number} options.max - Maximum requests per window
 * @param {string} options.message - Error message for rate-limited responses
 * @param {Object} [options.pool] - PostgreSQL pool for distributed rate limiting
 * @returns {Function} Express middleware function
 */
function createRateLimiter({ windowMs, max, message, pool }) {
  if (pool) {
    const rateLimiter = new RateLimiter({ windowMs, max, message, pool });
    return rateLimiter.middleware.bind(rateLimiter);
  }

  // Fallback: process-local in-memory rate limiter
  const attempts = new Map();
  let lastCleanup = Date.now();

  function cleanup(now) {
    if (now - lastCleanup < windowMs) return;
    lastCleanup = now;
    for (const [key, entry] of attempts) {
      if (now - entry.startedAt >= windowMs) attempts.delete(key);
    }
  }

  return function rateLimit(req, res, next) {
    const now = Date.now();
    cleanup(now);
    const key = `${req.ip || "unknown"}:${req.path}`;
    const entry = attempts.get(key);

    if (!entry || now - entry.startedAt >= windowMs) {
      attempts.set(key, { startedAt: now, count: 1 });
      return next();
    }
    if (entry.count >= max) {
      res.set("Retry-After", String(Math.ceil((windowMs - (now - entry.startedAt)) / 1000)));
      return res.status(429).json({ error: message });
    }

    entry.count += 1;
    return next();
  };
}

module.exports = { createRateLimiter };
