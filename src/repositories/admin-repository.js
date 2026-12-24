const { withTransaction } = require("../database/transaction");

async function listUsers(pool, { limit = 50, offset = 0 }) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  const result = await pool.query(
    `SELECT u.id, u.email, u.display_name, u.account_status,
            u.email_verified_at, u.last_login_at, u.created_at, u.updated_at,
            COALESCE(json_agg(r.slug ORDER BY r.slug) FILTER
              (WHERE r.id IS NOT NULL), '[]') AS roles
     FROM users u
     LEFT JOIN user_roles ur ON ur.user_id = u.id
     LEFT JOIN roles r ON r.id = ur.role_id
     WHERE u.deleted_at IS NULL
     GROUP BY u.id
     ORDER BY u.created_at DESC
     LIMIT $1 OFFSET $2`,
    [safeLimit, safeOffset]
  );
  return result.rows;
}

async function getUser(pool, userId) {
  const result = await pool.query(
    `SELECT u.id, u.email, u.display_name, u.account_status,
            u.email_verified_at, u.last_login_at, u.created_at, u.updated_at,
            COALESCE(json_agg(r.slug ORDER BY r.slug) FILTER
              (WHERE r.id IS NOT NULL), '[]') AS roles
     FROM users u
     LEFT JOIN user_roles ur ON ur.user_id = u.id
     LEFT JOIN roles r ON r.id = ur.role_id
     WHERE u.id = $1 AND u.deleted_at IS NULL
     GROUP BY u.id
     LIMIT 1`,
    [userId]
  );
  return result.rows[0] || null;
}

async function countActiveAdministrators(client) {
  const result = await client.query(
    `SELECT COUNT(*)::int AS count
     FROM users u
     JOIN user_roles ur ON ur.user_id = u.id
     JOIN roles r ON r.id = ur.role_id
     WHERE r.slug = 'administrator'
       AND u.account_status = 'active'
       AND u.deleted_at IS NULL`
  );
  return result.rows[0].count;
}

async function updateAccountStatus(pool, { targetId, status, actorId, ipAddress, userAgent }) {
  return withTransaction(pool, async (client) => {
    const target = await client.query(
      `SELECT u.id, u.account_status,
              COALESCE(json_agg(r.slug) FILTER (WHERE r.id IS NOT NULL), '[]') AS roles
       FROM users u
       LEFT JOIN user_roles ur ON ur.user_id = u.id
       LEFT JOIN roles r ON r.id = ur.role_id
       WHERE u.id = $1
       GROUP BY u.id
       LIMIT 1`,
      [targetId]
    );
    if (target.rowCount === 0) {
      const error = new Error("User not found");
      error.code = "USER_NOT_FOUND";
      throw error;
    }

    const user = target.rows[0];
    if (status === "active" && user.roles.includes("administrator")) {
      // Reactivation is permitted only as an existing administrator account.
    }
    if (status === "disabled" && user.roles.includes("administrator")) {
      const count = await countActiveAdministrators(client);
      if (count <= 1 && user.account_status === "active") {
        const error = new Error("Cannot suspend the last active administrator");
        error.code = "LAST_ADMINISTRATOR";
        throw error;
      }
    }

    await client.query(
      `UPDATE users
       SET account_status = $2, updated_at = now()
       WHERE id = $1`,
      [targetId, status]
    );

    if (status !== "active") {
      await client.query(
        `UPDATE sessions
         SET revoked_at = COALESCE(revoked_at, now()),
             idle_expires_at = LEAST(idle_expires_at, now())
         WHERE user_id = $1`,
        [targetId]
      );
    }

    await client.query(
      `INSERT INTO audit_logs
        (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent)
       VALUES ($1, $2, 'user', $3, $4, $5, $6)`,
      [
        actorId,
        status === "active" ? "account.reactivated" : "account.suspended",
        targetId,
        JSON.stringify({ previousStatus: user.account_status, newStatus: status }),
        ipAddress || null,
        userAgent || null,
      ]
    );
  });
}

async function replaceUserRoles(pool, { targetId, roleSlugs, actorId, ipAddress, userAgent }) {
  return withTransaction(pool, async (client) => {
    const target = await client.query(
      `SELECT u.id, u.account_status,
              COALESCE(json_agg(r.slug) FILTER (WHERE r.id IS NOT NULL), '[]') AS roles
       FROM users u
       LEFT JOIN user_roles ur ON ur.user_id = u.id
       LEFT JOIN roles r ON r.id = ur.role_id
       WHERE u.id = $1
       GROUP BY u.id
       LIMIT 1`,
      [targetId]
    );
    if (target.rowCount === 0) {
      const error = new Error("User not found");
      error.code = "USER_NOT_FOUND";
      throw error;
    }

    const allowed = new Set(["administrator", "editor", "contributor", "reader"]);
    const previousRoles = target.rows[0].roles;
    const nextRoles = [...new Set(roleSlugs)].filter((role) => allowed.has(role));
    if (nextRoles.length !== roleSlugs.length) {
      const error = new Error("Unknown role");
      error.code = "UNKNOWN_ROLE";
      throw error;
    }
    if (nextRoles.includes("administrator") && actorId === targetId) {
      const error = new Error("Self-escalation is prohibited");
      error.code = "SELF_ESCALATION";
      throw error;
    }
    if (previousRoles.includes("administrator")
        && !nextRoles.includes("administrator")
        && target.rows[0].account_status === "active") {
      const count = await countActiveAdministrators(client);
      if (count <= 1) {
        const error = new Error("Cannot remove the last active administrator");
        error.code = "LAST_ADMINISTRATOR";
        throw error;
      }
    }

    await client.query("DELETE FROM user_roles WHERE user_id = $1", [targetId]);
    await client.query(
      `INSERT INTO user_roles (user_id, role_id, assigned_by)
       SELECT $1, r.id, $2
       FROM roles r
       WHERE r.slug = ANY($3::text[])`,
      [targetId, actorId, nextRoles]
    );

    await client.query(
      `UPDATE sessions
       SET revoked_at = COALESCE(revoked_at, now()),
           idle_expires_at = LEAST(idle_expires_at, now())
       WHERE user_id = $1`,
      [targetId]
    );

    await client.query(
      `INSERT INTO audit_logs
        (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent)
       VALUES ($1, 'role.changed', 'user', $2, $3, $4, $5)`,
      [
        actorId,
        targetId,
        JSON.stringify({ previousRoles, newRoles: nextRoles }),
        ipAddress || null,
        userAgent || null,
      ]
    );
  });
}

async function listAuditLogs(pool, { limit = 50, offset = 0 }) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  const result = await pool.query(
    `SELECT id, acting_user_id, action, entity_type, entity_id,
            metadata, created_at
     FROM audit_logs
     ORDER BY created_at DESC
     LIMIT $1 OFFSET $2`,
    [safeLimit, safeOffset]
  );
  return result.rows;
}

module.exports = {
  listUsers,
  getUser,
  updateAccountStatus,
  replaceUserRoles,
  listAuditLogs,
};
