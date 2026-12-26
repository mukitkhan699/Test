const { withTransaction } = require("../database/transaction");
const { hashPassword, validatePasswordPolicy } = require("../utils/password");
const { normalizeEmail } = require("../utils/validation");
const { randomToken, hashToken } = require("../utils/crypto");

const PROVISION_TOKEN_ENV = "ADMIN_PROVISION_TOKEN";

class ProvisionError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function isProvisioningEnabled() {
  return process.env.AUTH_API_ENABLED === "true" && !!process.env[PROVISION_TOKEN_ENV];
}

function isProvisionTokenValid(token) {
  const expected = process.env[PROVISION_TOKEN_ENV];
  if (!expected || !token) {
    return false;
  }
  return hashToken(token) === expected;
}

async function isAdministratorExists(pool) {
  const result = await pool.query(
    `SELECT COUNT(*)::int AS count
     FROM users u
     JOIN user_roles ur ON ur.user_id = u.id
     JOIN roles r ON r.id = ur.role_id
     WHERE r.slug = 'administrator'
       AND u.account_status = 'active'
       AND u.deleted_at IS NULL
     LIMIT 1`
  );
  return result.rows[0].count > 0;
}

async function provisionAdministrator(pool, {
  provisionToken,
  email,
  displayName,
  password,
}) {
  // Check if authentication is enabled
  if (process.env.AUTH_API_ENABLED !== "true") {
    const error = new Error("Authentication API not enabled");
    error.code = "AUTH_DISABLED";
    error.status = 403;
    throw error;
  }

  // Check if provisioning token is configured
  if (!process.env[PROVISION_TOKEN_ENV]) {
    const error = new Error("Provisioning not configured");
    error.code = "PROVISION_NOT_CONFIGURED";
    error.status = 503;
    throw error;
  }

  // Validate provision token
  if (!isProvisionTokenValid(provisionToken)) {
    const error = new Error("Invalid provision token");
    error.code = "INVALID_PROVISION_TOKEN";
    error.status = 403;
    throw error;
  }

  // Check if administrator already exists
  const adminExists = await isAdministratorExists(pool);
  if (adminExists) {
    const error = new Error("Administrator already exists");
    error.code = "ADMINISTRATOR_EXISTS";
    error.status = 409;
    throw error;
  }

  // Validate email
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) {
    const error = new Error("Invalid email address");
    error.code = "INVALID_EMAIL";
    error.status = 400;
    throw error;
  }

  // Validate display name
  const rawDisplayName = typeof displayName === "string" ? displayName : "";
  const trimmedDisplayName = rawDisplayName.trim();
  const displayNameError =
    trimmedDisplayName.length < 2 ||
    trimmedDisplayName.length > 100 ||
    /[\u0000-\u001F\u007F]/u.test(trimmedDisplayName)
      ? "Invalid display name"
      : null;
  if (displayNameError) {
    const error = new Error(displayNameError);
    error.code = "INVALID_DISPLAY_NAME";
    error.status = 400;
    throw error;
  }

  // Validate password
  const passwordError = validatePasswordPolicy(password);
  if (passwordError) {
    const error = new Error(passwordError);
    error.code = "WEAK_PASSWORD";
    error.status = 400;
    throw error;
  }

  return withTransaction(pool, async (client) => {
    // Double-check administrator doesn't exist (race condition prevention)
    const adminExists = await isAdministratorExists(client);
    if (adminExists) {
      const error = new Error("Administrator already exists");
      error.code = "ADMINISTRATOR_EXISTS";
      error.status = 409;
      throw error;
    }

    // Check if email already exists
    const existingUser = await client.query(
      `SELECT id FROM users WHERE email = $1 AND deleted_at IS NULL LIMIT 1`,
      [normalizedEmail]
    );
    if (existingUser.rowCount > 0) {
      const error = new Error("Account already exists");
      error.code = "ACCOUNT_EXISTS";
      error.status = 409;
      throw error;
    }

    const passwordHash = hashPassword(password);

    // Create administrator user
    let userResult;
    try {
      userResult = await client.query(
        `INSERT INTO users
          (email, display_name, password_hash, account_status)
         VALUES ($1, $2, $3, 'active')
         RETURNING id, email, display_name, account_status, created_at`,
        [normalizedEmail, trimmedDisplayName, passwordHash]
      );
    } catch (err) {
      if (err.code === "23505") {
        // Unique violation (email): another concurrent request created the admin first
        const conflictError = new Error("Administrator already exists");
        conflictError.code = "ADMINISTRATOR_EXISTS";
        conflictError.status = 409;
        throw conflictError;
      }
      throw err;
    }
    const user = userResult.rows[0];

    // Get administrator role ID
    const roleResult = await client.query(
      `SELECT id FROM roles WHERE slug = 'administrator' LIMIT 1`
    );
    if (roleResult.rowCount === 0) {
      const error = new Error("Administrator role not found");
      error.code = "ROLE_NOT_FOUND";
      error.status = 500;
      throw error;
    }

    // Assign administrator role
    await client.query(
      `INSERT INTO user_roles (user_id, role_id)
       VALUES ($1, $2)
       ON CONFLICT (user_id, role_id) DO NOTHING`,
      [user.id, roleResult.rows[0].id]
    );

    // Audit log
    await client.query(
      `INSERT INTO audit_logs
        (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent)
       VALUES ($1, $2, 'user', $3, $4, $5, $6)`,
      [
        user.id,
        "administrator.provisioned",
        user.id,
        JSON.stringify({
          email: normalizedEmail,
          displayName,
          provisionedVia: "initial_provisioning",
        }),
        null,
        null,
      ]
    );

    return {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      accountStatus: user.account_status,
      roles: ["administrator"],
    };
  });
}

module.exports = {
  ProvisionError,
  isProvisioningEnabled,
  isProvisionTokenValid,
  isAdministratorExists,
  provisionAdministrator,
};
