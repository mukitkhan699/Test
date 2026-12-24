const { withTransaction } = require("../database/transaction");

function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

async function createReaderUser(pool, { email, displayName, passwordHash }) {
  return withTransaction(pool, async (client) => {
    const existing = await client.query(
      "SELECT id FROM users WHERE email = $1 AND deleted_at IS NULL",
      [normalizeEmail(email)]
    );
    if (existing.rowCount > 0) {
      const error = new Error("Account already exists");
      error.code = "ACCOUNT_EXISTS";
      throw error;
    }

    const created = await client.query(
      `INSERT INTO users
        (email, display_name, password_hash, account_status)
       VALUES ($1, $2, $3, 'active')
       RETURNING id, email, display_name, account_status, created_at`,
      [normalizeEmail(email), displayName, passwordHash]
    );
    const user = created.rows[0];

    await client.query(
      `INSERT INTO user_roles (user_id, role_id)
       SELECT $1, id FROM roles WHERE slug = 'reader'
       ON CONFLICT (user_id, role_id) DO NOTHING`,
      [user.id]
    );

    const role = await client.query(
      `SELECT r.slug
       FROM roles r
       JOIN user_roles ur ON ur.role_id = r.id
       WHERE ur.user_id = $1
       ORDER BY r.slug`,
      [user.id]
    );

    return { ...user, roles: role.rows.map((row) => row.slug) };
  });
}

async function findCredentialByEmail(pool, email) {
  const result = await pool.query(
    `SELECT id, email, display_name, password_hash, account_status,
            deleted_at, email_verified_at
     FROM users
     WHERE email = $1
     LIMIT 1`,
    [normalizeEmail(email)]
  );
  return result.rows[0] || null;
}

async function recordSuccessfulLogin(pool, userId) {
  await pool.query(
    `UPDATE users
     SET last_login_at = now(), updated_at = now()
     WHERE id = $1`,
    [userId]
  );
}

async function getUserRoles(pool, userId) {
  const result = await pool.query(
    `SELECT r.slug
     FROM roles r
     JOIN user_roles ur ON ur.role_id = r.id
     WHERE ur.user_id = $1
     ORDER BY r.slug`,
    [userId]
  );
  return result.rows.map((row) => row.slug);
}

module.exports = {
  createReaderUser,
  findCredentialByEmail,
  recordSuccessfulLogin,
  getUserRoles,
};
