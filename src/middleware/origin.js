function requireExpectedOrigin(req, res, next) {
  const origin = req.get("origin");
  if (!origin) return next();

  try {
    const originUrl = new URL(origin);
    const host = req.get("host");
    if (host && originUrl.host === host) return next();

    const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS || "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    if (allowedOrigins.includes(origin)) return next();
  } catch (_error) {
    return res.status(403).json({ error: "Invalid origin" });
  }

  return res.status(403).json({ error: "Invalid origin" });
}

module.exports = { requireExpectedOrigin };
