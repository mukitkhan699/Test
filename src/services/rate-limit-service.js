const { withTransaction } = require("../database/transaction");

const DEFAULT_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const DEFAULT_MAX = 100;
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

class RateLimitError extends Error {
  constructor(code, message, status = 429) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/**
 * PostgreSQL-backed rate limiter using fixed-window algorithm.
 * Uses a single transaction for atomic increment and read.
 * Falls back to local in-memory limiter if database is unavailable.
 */
class RateLimiter {
  constructor({ windowMs = DEFAULT_WINDOW_MS, max = DEFAULT_MAX, message, pool }) {
    this.windowMs = windowMs;
    this.max = max;
    this.message = message || "Too many requests";
    this.pool = pool;
    this._localLimiter = createLocalLimiter({ windowMs, max, message });
    this._cleanupTimer = null;
    this._startCleanupTimer();
  }

  _startCleanupTimer() {
    if (this._cleanupTimer) {
      clearInterval(this._cleanupTimer);
    }
    this._cleanupTimer = setInterval(() => {
      this.cleanup().catch(() => {
        // Ignore cleanup errors
      });
    }, CLEANUP_INTERVAL_MS);
    if (this._cleanupTimer.unref) {
      this._cleanupTimer.unref();
    }
  }

  async cleanup() {
    const cutoff = new Date(Date.now() - this.windowMs * 2);
    await this.pool.query(
      `DELETE FROM rate_limits WHERE window_start < $1`,
      [cutoff]
    );
  }

  async middleware(req, res, next) {
    const key = `${req.ip || "unknown"}:${req.path}`;
    const now = Date.now();
    const windowStart = new Date(Math.floor(now / this.windowMs) * this.windowMs);

    try {
      const result = await this.pool.query(
        `INSERT INTO rate_limits (key, window_start, count)
         VALUES ($1, $2, 1)
         ON CONFLICT (key, window_start)
         DO UPDATE SET count = rate_limits.count + 1
         RETURNING count`,
        [key, windowStart]
      );

      const count = result.rows[0].count;
      if (count > this.max) {
        const retryAfter = Math.ceil(
          (windowStart.getTime() + this.windowMs - now) / 1000
        );
        res.set("Retry-After", String(Math.max(retryAfter, 1)));
        return res.status(429).json({ error: this.message });
      }

      res.set("Retry-After", String(Math.ceil((windowStart.getTime() + this.windowMs - now) / 1000)));
      return next();
    } catch (error) {
      // Database unavailable: fall back to local limiter
      return this._localLimiter(req, res, next);
    }
  }

  async getRemaining(key) {
    const windowStart = new Date(
      Math.floor(Date.now() / this.windowMs) * this.windowMs
    );
    const result = await this.pool.query(
      `SELECT count FROM rate_limits WHERE key = $1 AND window_start = $2`,
      [key, windowStart]
    );
    const count = result.rows[0] ? result.rows[0].count : 0;
    return Math.max(this.max - count, 0);
  }

  async reset(key) {
    await this.pool.query(
      `DELETE FROM rate_limits WHERE key = $1`,
      [key]
    );
  }

  destroy() {
    if (this._cleanupTimer) {
      clearInterval(this._cleanupTimer);
      this._cleanupTimer = null;
    }
  }
}

/**
 * Local in-memory rate limiter (fallback when database is unavailable).
 */
function createLocalLimiter({ windowMs, max, message }) {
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

module.exports = {
  RateLimitError,
  RateLimiter,
  createLocalLimiter,
  DEFAULT_WINDOW_MS,
  DEFAULT_MAX,
};
