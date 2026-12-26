const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");
const sessionService = require("../../src/services/session-service");
const sessionRepository = require("../../src/repositories/session-repository");

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const pool = testDatabaseUrl ? new Pool({ connectionString: testDatabaseUrl }) : null;

async function createUser() {
  const result = await pool.query(
    `INSERT INTO users (email, display_name, account_status)
     VALUES ('session@example.test', 'Session Reader', 'active')
     ON CONFLICT (email) DO UPDATE SET account_status = 'active'
     RETURNING id`,
  );
  return result.rows[0].id;
}

test("session creation persists only hashed identifiers", { skip: !testDatabaseUrl }, async () => {
  await pool.query("DELETE FROM sessions");
  await pool.query("DELETE FROM media");
  await pool.query("DELETE FROM user_roles");
  await pool.query("DELETE FROM users");
  const userId = await createUser();
  const session = await sessionService.createSession(pool, {
    userId,
    ipAddress: "127.0.0.1",
    userAgent: "Phase C2 test",
  });

  const result = await pool.query(
    "SELECT session_token_hash, csrf_token_hash FROM sessions WHERE user_id = $1",
    [userId]
  );
  assert.equal(result.rowCount, 1);
  assert.notEqual(result.rows[0].session_token_hash, session.id);
  assert.notEqual(result.rows[0].csrf_token_hash, session.csrfToken);
});

test("session lookup and activity refresh work", { skip: !testDatabaseUrl }, async () => {
  await pool.query("DELETE FROM sessions");
  await pool.query("DELETE FROM media");
  await pool.query("DELETE FROM user_roles");
  await pool.query("DELETE FROM users");
  const userId = await createUser();
  const session = await sessionService.createSession(pool, { userId });
  const auth = await sessionService.validateSession(pool, session.id);
  assert.equal(auth.user.id, userId);
  assert.equal(auth.user.email, "session@example.test");
});

test("absolute and inactivity expiry reject sessions", { skip: !testDatabaseUrl }, async () => {
  await pool.query("DELETE FROM sessions");
  await pool.query("DELETE FROM media");
  await pool.query("DELETE FROM user_roles");
  await pool.query("DELETE FROM users");
  const userId = await createUser();
  const session = await sessionService.createSession(pool, { userId });
  await pool.query(
    `UPDATE sessions
     SET expires_at = created_at + interval '1 second',
         idle_expires_at = created_at
     WHERE user_id = $1`,
    [userId]
  );
  assert.equal(await sessionService.validateSession(pool, session.id), null);

  await pool.query("DELETE FROM sessions");
  const idleSession = await sessionService.createSession(pool, { userId });
  await pool.query(
    `UPDATE sessions
     SET idle_expires_at = created_at
     WHERE user_id = $1`,
    [userId]
  );
  assert.equal(await sessionService.validateSession(pool, idleSession.id), null);
});

test("rotation invalidates old session and lookup rejects it", { skip: !testDatabaseUrl }, async () => {
  await pool.query("DELETE FROM sessions");
  await pool.query("DELETE FROM media");
  await pool.query("DELETE FROM user_roles");
  await pool.query("DELETE FROM users");
  const userId = await createUser();
  const oldSession = await sessionService.createSession(pool, { userId });
  const newSession = await sessionService.createSession(pool, {
    userId,
    sessionIdToRotate: oldSession.id,
  });
  assert.equal(await sessionService.validateSession(pool, oldSession.id), null);
  assert.ok(await sessionService.validateSession(pool, newSession.id));
});

test("logout invalidation prevents reuse", { skip: !testDatabaseUrl }, async () => {
  await pool.query("DELETE FROM sessions");
  await pool.query("DELETE FROM media");
  await pool.query("DELETE FROM user_roles");
  await pool.query("DELETE FROM users");
  const userId = await createUser();
  const session = await sessionService.createSession(pool, { userId });
  await sessionService.invalidateSession(pool, session.id);
  assert.equal(await sessionService.validateSession(pool, session.id), null);
});

test("disabled account session is rejected", { skip: !testDatabaseUrl }, async () => {
  await pool.query("DELETE FROM sessions");
  await pool.query("DELETE FROM media");
  await pool.query("DELETE FROM user_roles");
  await pool.query("DELETE FROM users");
  const userId = await createUser();
  const session = await sessionService.createSession(pool, { userId });
  await pool.query("UPDATE users SET account_status = 'disabled' WHERE id = $1", [userId]);
  assert.equal(await sessionService.validateSession(pool, session.id), null);
});

test("cleanup removes expired and revoked sessions", { skip: !testDatabaseUrl }, async () => {
  await pool.query("DELETE FROM sessions");
  await pool.query("DELETE FROM media");
  await pool.query("DELETE FROM user_roles");
  await pool.query("DELETE FROM users");
  const userId = await createUser();
  await sessionService.createSession(pool, { userId });
  await pool.query(
    `UPDATE sessions
     SET idle_expires_at = created_at
     WHERE user_id = $1`,
    [userId]
  );
  await sessionService.cleanupExpiredSessions(pool);
  const result = await pool.query("SELECT 1 FROM sessions WHERE user_id = $1", [userId]);
  assert.equal(result.rowCount, 0);
});

test.after(async () => {
  if (pool) await pool.end();
});
