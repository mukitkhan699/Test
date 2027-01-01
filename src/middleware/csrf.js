const crypto = require("node:crypto");
const { hashToken, timingSafeTokenEqual } = require("../utils/crypto");

function requireCsrf(req, res, next) {
  if (!req.auth) {
    return res.status(401).json({ error: "Authentication required" });
  }

  const token = req.get("x-csrf-token");
  if (!token) {
    return res.status(403).json({ error: "CSRF token required" });
  }

  if (
    typeof req.auth.csrfTokenHash !== "string" ||
    !/^[a-f0-9]{64}$/i.test(req.auth.csrfTokenHash)
  ) {
    return res.status(403).json({ error: "Invalid CSRF token" });
  }

  const suppliedBuffer = Buffer.from(hashToken(token), "hex");
  const storedBuffer = Buffer.from(req.auth.csrfTokenHash, "hex");
  if (suppliedBuffer.length !== 32
      || storedBuffer.length !== 32
      || !crypto.timingSafeEqual(suppliedBuffer, storedBuffer)) {
    return res.status(403).json({ error: "Invalid CSRF token" });
  }
  return next();
}

function requireCsrfForCookieMethods(req, res, next) {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  return requireCsrf(req, res, next);
}

module.exports = { requireCsrf, requireCsrfForCookieMethods, timingSafeTokenEqual };
