const { hasPermission } = require("../services/authorization-service");

function requirePermission(...requiredPermissions) {
  return function permissionMiddleware(req, res, next) {
    const roles = req.auth?.user?.roles || [];
    if (!requiredPermissions.some((permission) => hasPermission(roles, permission))) {
      return res.status(403).json({ error: "Forbidden" });
    }
    return next();
  };
}

module.exports = { requirePermission };
