const { hasRole } = require("../services/authorization-service");

function requireRole(...requiredRoles) {
  return function roleMiddleware(req, res, next) {
    const roles = req.auth?.user?.roles || [];
    if (!requiredRoles.some((role) => hasRole(roles, role))) {
      return res.status(403).json({ error: "Forbidden" });
    }
    return next();
  };
}

module.exports = { requireRole };
