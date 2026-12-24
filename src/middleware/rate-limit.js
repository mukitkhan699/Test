function createRateLimiter({ windowMs, max, message }) {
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
