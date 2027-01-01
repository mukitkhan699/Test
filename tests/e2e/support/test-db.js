const { Pool } = require("pg");
const { assertSafeTestDatabaseUrl } = require("./safety");
const { hashPassword } = require("../../../src/utils/password");
const { hashToken, randomToken } = require("../../../src/utils/crypto");

// Synthetic credential used only for disposable local/CI E2E fixtures.
// It is not a real account credential and is never printed.
const FIXTURE_PASSWORD = "E2E-Fixture-Pass9!aA";

let emailCounter = 0;

function uniqueEmail(tag) {
  const safeTag = String(tag || "user")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  emailCounter += 1;
  return `e2e-${safeTag || "user"}-${process.pid.toString(36)}-${Date.now().toString(36)}-${emailCounter}@example.test`;
}

function createTestPool() {
  const connectionString = assertSafeTestDatabaseUrl(
    process.env.TEST_DATABASE_URL
  );
  return new Pool({
    connectionString,
    max: 4,
    ssl: false,
    connectionTimeoutMillis: 5000,
  });
}

async function createUserFixture(pool, {
  email,
  displayName = "E2E Test User",
  password = FIXTURE_PASSWORD,
  roles = ["reader"],
  accountStatus = "active",
  emailVerified = false,
} = {}) {
  if (!email) throw new Error("Fixture email is required");
  const passwordHash = password === null ? null : hashPassword(password);
  const inserted = await pool.query(
    `INSERT INTO users
       (email, display_name, password_hash, account_status, email_verified_at)
     VALUES ($1, $2, $3, $4, CASE WHEN $5::boolean THEN now() ELSE NULL END)
     RETURNING id, email, display_name, account_status`,
    [
      email.toLowerCase(),
      displayName,
      passwordHash,
      accountStatus,
      Boolean(emailVerified),
    ]
  );
  const user = inserted.rows[0];

  for (const roleSlug of roles) {
    const assigned = await pool.query(
      `INSERT INTO user_roles (user_id, role_id)
       SELECT $1, id FROM roles WHERE slug = $2
       ON CONFLICT (user_id, role_id) DO NOTHING`,
      [user.id, roleSlug]
    );
    if (assigned.rowCount !== 1) {
      throw new Error(`Unknown role fixture: ${roleSlug}`);
    }
  }

  const roleRows = await pool.query(
    `SELECT r.slug
     FROM roles r
     JOIN user_roles ur ON ur.role_id = r.id
     WHERE ur.user_id = $1
     ORDER BY r.slug`,
    [user.id]
  );

  return {
    ...user,
    password,
    roles: roleRows.rows.map((row) => row.slug),
  };
}

async function createTokenFixture(pool, { table, userId, expired = false }) {
  const allowedTables = new Set([
    "password_reset_tokens",
    "email_verification_tokens",
  ]);
  if (!allowedTables.has(table)) {
    throw new Error("Unsupported token fixture table");
  }

  const token = randomToken(32);
  const inserted = await pool.query(
    `INSERT INTO ${table}
       (user_id, token_hash, created_at, expires_at)
     VALUES (
       $1,
       $2,
       CASE WHEN $3::boolean
         THEN now() - interval '2 hours'
         ELSE now()
       END,
       CASE WHEN $3::boolean
         THEN now() - interval '1 hour'
         ELSE now() + interval '1 hour'
       END
     )
     RETURNING id`,
    [userId, hashToken(token), Boolean(expired)]
  );

  return { id: inserted.rows[0].id, token };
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

async function getUserById(pool, userId) {
  const result = await pool.query(
    `SELECT id, email, display_name, account_status, email_verified_at,
            last_login_at, created_at, updated_at
     FROM users
     WHERE id = $1`,
    [userId]
  );
  return result.rows[0] || null;
}

async function getActiveSessions(pool, userId) {
  const result = await pool.query(
    `SELECT id, revoked_at, expires_at, idle_expires_at
     FROM sessions
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId]
  );
  return result.rows;
}

module.exports = {
  FIXTURE_PASSWORD,
  uniqueEmail,
  createTestPool,
  createUserFixture,
  createTokenFixture,
  getUserRoles,
  getUserById,
  getActiveSessions,
};
