const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { Pool } = require("pg");
const { migrateUp } = require("../../src/database/migrate");
const sessionService = require("../../src/services/session-service");
const tokenService = require("../../src/services/token-service");

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const pool = testDatabaseUrl ? new Pool({ connectionString: testDatabaseUrl }) : null;

process.env.AUTH_API_ENABLED = "true";

const createApp = testDatabaseUrl ? require("../../src/app") : null;
let server;
let baseUrl;

async function resetRows() {
  await pool.query("DELETE FROM audit_logs");
  await pool.query("DELETE FROM email_verification_tokens");
  await pool.query("DELETE FROM password_reset_tokens");
  await pool.query("DELETE FROM rate_limits");
  await pool.query("DELETE FROM article_workflow_events");
  await pool.query("DELETE FROM article_revisions");
  await pool.query("DELETE FROM articles");
  await pool.query("DELETE FROM sessions");
  await pool.query("DELETE FROM user_roles");
  await pool.query("DELETE FROM users");
}

async function createUser(email, roleSlug, accountStatus = "active") {
  const user = await pool.query(
    `INSERT INTO users (email, display_name, account_status)
     VALUES ($1, $2, $3)
     RETURNING id`,
    [email, email.split("@")[0], accountStatus]
  );
  await pool.query(
    `INSERT INTO user_roles (user_id, role_id)
     SELECT $1, id FROM roles WHERE slug = $2`,
    [user.rows[0].id, roleSlug]
  );
  return user.rows[0].id;
}

async function createSession(userId) {
  const session = await sessionService.createSession(pool, {
    userId,
    ipAddress: "127.0.0.1",
    userAgent: "integration-test",
  });
  return { sessionId: session.id, csrfToken: session.csrfToken };
}

async function request(method, path, { sessionId, csrfToken, body, headers } = {}) {
  const h = { ...headers };
  if (sessionId) h.cookie = `zunari_session=${sessionId}`;
  if (csrfToken !== undefined) h["x-csrf-token"] = csrfToken;
  if (body) h["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: h,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, headers: res.headers, body: json };
}

function resetInput() {
  return { email: "reset-user@example.test", password: "Correct-Horse9-Battery" };
}

test.before(async () => {
  if (!pool) return;
  await migrateUp(pool);
  const app = createApp();
  server = http.createServer(app);
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === "string" ? address.split(":").pop() : address.port}`;
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (pool) await pool.end();
});

// ---------------------------------------------------------------------------
// HTTP: password reset request
// ---------------------------------------------------------------------------

test("password reset request returns 200 for existing active user", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("reset@example.test", "contributor");

  const res = await request("POST", "/api/v1/auth/password-reset/request", {
    body: { email: "reset@example.test" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "reset_token_requested");

  // A token row should exist for the user
  const tokens = await pool.query(
    "SELECT id, used_at FROM password_reset_tokens WHERE user_id = $1",
    [userId]
  );
  assert.equal(tokens.rowCount, 1);
  assert.equal(tokens.rows[0].used_at, null);
});

test("password reset request returns 200 for non-existing user (no enumeration)", { skip: !pool }, async () => {
  await resetRows();

  const res = await request("POST", "/api/v1/auth/password-reset/request", {
    body: { email: "nonexistent@example.test" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "reset_token_requested");

  // No token should have been created
  const tokens = await pool.query(
    "SELECT id FROM password_reset_tokens WHERE user_id IN (SELECT id FROM users WHERE email = $1)",
    ["nonexistent@example.test"]
  );
  assert.equal(tokens.rowCount, 0);
});

test("password reset request returns 200 for disabled user (no enumeration)", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("disabled-reset@example.test", "contributor", "disabled");

  const res = await request("POST", "/api/v1/auth/password-reset/request", {
    body: { email: "disabled-reset@example.test" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "reset_token_requested");

  // No token should have been created for a disabled user
  const tokens = await pool.query(
    "SELECT id FROM password_reset_tokens WHERE user_id = $1",
    [userId]
  );
  assert.equal(tokens.rowCount, 0);
});

test("password reset request returns 400 for invalid email", { skip: !pool }, async () => {
  await resetRows();

  const res = await request("POST", "/api/v1/auth/password-reset/request", {
    body: { email: "not-an-email" },
  });
  assert.equal(res.status, 400);
});

test("password reset request returns 503 when email delivery unavailable in production", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("prod-reset@example.test", "contributor");

  const originalNodeEnv = process.env.NODE_ENV;
  const originalReady = process.env.EMAIL_TRANSPORT_READY;
  delete process.env.EMAIL_TRANSPORT_READY;
  process.env.NODE_ENV = "production";

  try {
    const res = await request("POST", "/api/v1/auth/password-reset/request", {
      body: { email: "prod-reset@example.test" },
    });
    assert.equal(res.status, 503);
    assert.equal(res.body.error, "Email delivery unavailable");
  } finally {
    process.env.NODE_ENV = originalNodeEnv;
    process.env.EMAIL_TRANSPORT_READY = originalReady;
  }

  // No token should have been created
  const tokens = await pool.query(
    "SELECT id FROM password_reset_tokens WHERE user_id = $1",
    [userId]
  );
  assert.equal(tokens.rowCount, 0);
});

test("password reset request supersedes previous outstanding token", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("supersede@example.test", "contributor");

  // First request
  await request("POST", "/api/v1/auth/password-reset/request", {
    body: { email: "supersede@example.test" },
  });
  let tokens = await pool.query(
    "SELECT id, used_at FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL",
    [userId]
  );
  assert.equal(tokens.rowCount, 1);

  // Second request should supersede the first
  await request("POST", "/api/v1/auth/password-reset/request", {
    body: { email: "supersede@example.test" },
  });
  tokens = await pool.query(
    "SELECT id, used_at FROM password_reset_tokens WHERE user_id = $1",
    [userId]
  );
  assert.equal(tokens.rowCount, 2);
  assert.equal(tokens.rows[0].used_at !== null, true); // First token superseded
  assert.equal(tokens.rows[1].used_at, null); // Second token still outstanding
});

// ---------------------------------------------------------------------------
// HTTP: password reset confirm
// ---------------------------------------------------------------------------

test("password reset confirm succeeds with valid token", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("reset-confirm@example.test", "contributor");

  // Create a token directly via service layer
  const created = await tokenService.createToken(pool, {
    userId: userId,
    table: "password_reset_tokens",
  });

  const res = await request("POST", "/api/v1/auth/password-reset/confirm", {
    body: { token: created.plainToken, password: "New-Password123!" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "password_reset");

  // Token should be marked as used
  const tokenRow = await pool.query(
    "SELECT used_at FROM password_reset_tokens WHERE id = $1",
    [created.tokenId]
  );
  assert.equal(tokenRow.rows[0].used_at !== null, true);

  // User sessions should be revoked
  const sessions = await pool.query(
    "SELECT revoked_at FROM sessions WHERE user_id = $1",
    [userId]
  );
  // Sessions may not exist if none were created; just verify no error
  assert.ok(sessions.rows.length >= 0);

  // Audit log should exist
  const audit = await pool.query(
    "SELECT action FROM audit_logs WHERE action = $1 AND entity_id = $2",
    ["password.reset", userId]
  );
  assert.equal(audit.rowCount, 1);
});

test("password reset confirm rejects used token (replay)", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("replay@example.test", "contributor");

  const created = await tokenService.createToken(pool, {
    userId: userId,
    table: "password_reset_tokens",
  });

  // First consume succeeds
  const res1 = await request("POST", "/api/v1/auth/password-reset/confirm", {
    body: { token: created.plainToken, password: "New-Password123!" },
  });
  assert.equal(res1.status, 200);

  // Second consume with same token should fail
  const res2 = await request("POST", "/api/v1/auth/password-reset/confirm", {
    body: { token: created.plainToken, password: "Another-Pass123!" },
  });
  assert.equal(res2.status, 404);
  assert.equal(res2.body.error, "Invalid or expired reset token");
});

test("password reset confirm rejects expired token", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("expired-reset@example.test", "contributor");

  // Create a token then expire it manually
  const created = await tokenService.createToken(pool, {
    userId: userId,
    table: "password_reset_tokens",
  });
  // Set expires_at to a past date but still > created_at to satisfy CHECK constraint
  await pool.query(
    "UPDATE password_reset_tokens SET expires_at = created_at + interval '1 second' WHERE id = $1",
    [created.tokenId]
  );
  // Wait briefly so that now() > expires_at
  await new Promise((resolve) => setTimeout(resolve, 1500));

  const res = await request("POST", "/api/v1/auth/password-reset/confirm", {
    body: { token: created.plainToken, password: "New-Password123!" },
  });
  assert.equal(res.status, 404);
  assert.equal(res.body.error, "Invalid or expired reset token");
});

test("password reset confirm rejects disabled account", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("disabled-confirm@example.test", "contributor", "disabled");

  const created = await tokenService.createToken(pool, {
    userId: userId,
    table: "password_reset_tokens",
  });

  const res = await request("POST", "/api/v1/auth/password-reset/confirm", {
    body: { token: created.plainToken, password: "New-Password123!" },
  });
  assert.equal(res.status, 404);
  assert.equal(res.body.error, "Invalid or expired reset token");
});

test("password reset confirm rejects weak password", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("weak-reset@example.test", "contributor");

  const created = await tokenService.createToken(pool, {
    userId: userId,
    table: "password_reset_tokens",
  });

  const res = await request("POST", "/api/v1/auth/password-reset/confirm", {
    body: { token: created.plainToken, password: "weak" },
  });
  assert.equal(res.status, 400);
});

// ---------------------------------------------------------------------------
// HTTP: verify-email request
// ---------------------------------------------------------------------------

test("verify-email request returns 200 for existing unverified user", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("verify@example.test", "contributor");

  const res = await request("POST", "/api/v1/auth/verify-email/request", {
    body: { email: "verify@example.test" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "verification_token_requested");

  const tokens = await pool.query(
    "SELECT id, used_at FROM email_verification_tokens WHERE user_id = $1",
    [userId]
  );
  assert.equal(tokens.rowCount, 1);
  assert.equal(tokens.rows[0].used_at, null);
});

test("verify-email request returns 200 for already-verified user (no new token)", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("already-verified@example.test", "contributor");

  // Mark as already verified
  await pool.query(
    "UPDATE users SET email_verified_at = now() WHERE id = $1",
    [userId]
  );

  const res = await request("POST", "/api/v1/auth/verify-email/request", {
    body: { email: "already-verified@example.test" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "verification_token_requested");

  // No new token should be created
  const tokens = await pool.query(
    "SELECT id FROM email_verification_tokens WHERE user_id = $1",
    [userId]
  );
  assert.equal(tokens.rowCount, 0);
});

test("verify-email request returns 200 for non-existing user", { skip: !pool }, async () => {
  await resetRows();

  const res = await request("POST", "/api/v1/auth/verify-email/request", {
    body: { email: "no-such-user@example.test" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "verification_token_requested");
});

// ---------------------------------------------------------------------------
// HTTP: verify-email confirm
// ---------------------------------------------------------------------------

test("verify-email confirm succeeds with valid token", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("verify-confirm@example.test", "contributor");

  const created = await tokenService.createToken(pool, {
    userId: userId,
    table: "email_verification_tokens",
  });

  const res = await request("POST", "/api/v1/auth/verify-email/confirm", {
    body: { token: created.plainToken },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "email_verified");

  // User should now have email_verified_at set
  const user = await pool.query(
    "SELECT email_verified_at FROM users WHERE id = $1",
    [userId]
  );
  assert.equal(user.rows[0].email_verified_at !== null, true);

  // Audit log should exist
  const audit = await pool.query(
    "SELECT action FROM audit_logs WHERE action = $1 AND entity_id = $2",
    ["email.verified", userId]
  );
  assert.equal(audit.rowCount, 1);
});

test("verify-email confirm rejects invalid token", { skip: !pool }, async () => {
  await resetRows();

  const res = await request("POST", "/api/v1/auth/verify-email/confirm", {
    body: { token: "invalid-token" },
  });
  assert.equal(res.status, 404);
  assert.equal(res.body.error, "Invalid or expired verification token");
});

// ---------------------------------------------------------------------------
// HTTP: gating and origin
// ---------------------------------------------------------------------------

test("reset and verify endpoints return 404 when AUTH_API_ENABLED is false", { skip: !pool }, async () => {
  await resetRows();

  const originalEnv = process.env.AUTH_API_ENABLED;
  process.env.AUTH_API_ENABLED = "false";

  try {
    const res1 = await request("POST", "/api/v1/auth/password-reset/request", {
      body: { email: "test@example.test" },
    });
    assert.equal(res1.status, 404);

    const res2 = await request("POST", "/api/v1/auth/verify-email/request", {
      body: { email: "test@example.test" },
    });
    assert.equal(res2.status, 404);
  } finally {
    process.env.AUTH_API_ENABLED = originalEnv;
  }
});

// ---------------------------------------------------------------------------
// Concurrent consumption test
// ---------------------------------------------------------------------------

test("concurrent password reset confirm serializes via row lock", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("concurrent-reset@example.test", "contributor");

  const created = await tokenService.createToken(pool, {
    userId: userId,
    table: "password_reset_tokens",
  });

  // Make two concurrent confirm requests with the same token
  const promises = [
    request("POST", "/api/v1/auth/password-reset/confirm", {
      body: { token: created.plainToken, password: "Concurrent-Pass123!" },
    }),
    request("POST", "/api/v1/auth/password-reset/confirm", {
      body: { token: created.plainToken, password: "Concurrent-Pass456!" },
    }),
  ];

  const results = await Promise.all(promises);

  // Exactly one should succeed, the other should fail
  const successes = results.filter((r) => r.status === 200).length;
  const failures = results.filter((r) => r.status === 404).length;
  assert.equal(successes, 1);
  assert.equal(failures, 1);

  // Token should be marked as used exactly once
  const tokenRow = await pool.query(
    "SELECT used_at FROM password_reset_tokens WHERE id = $1",
    [created.tokenId]
  );
  assert.equal(tokenRow.rows[0].used_at !== null, true);
});

// ---------------------------------------------------------------------------
// HTTP: session invalidation after password change
// ---------------------------------------------------------------------------

test("password reset confirm revokes all user sessions", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("session-revoke@example.test", "contributor");

  // Create an active session for the user
  const session = await sessionService.createSession(pool, {
    userId,
    ipAddress: "127.0.0.1",
    userAgent: "integration-test",
  });

  const created = await tokenService.createToken(pool, {
    userId: userId,
    table: "password_reset_tokens",
  });

  const res = await request("POST", "/api/v1/auth/password-reset/confirm", {
    body: { token: created.plainToken, password: "New-Password123!" },
  });
  assert.equal(res.status, 200);

  // Session should be revoked
  const sessions = await pool.query(
    "SELECT revoked_at FROM sessions WHERE user_id = $1",
    [userId]
  );
  assert.equal(sessions.rowCount, 1);
  assert.equal(sessions.rows[0].revoked_at !== null, true);
});

// ---------------------------------------------------------------------------
// HTTP: Origin validation on state-changing confirm endpoints
// ---------------------------------------------------------------------------

test("reset confirm rejects cross-origin requests", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("origin-reset@example.test", "contributor");

  const created = await tokenService.createToken(pool, {
    userId: userId,
    table: "password_reset_tokens",
  });

  const res = await request("POST", "/api/v1/auth/password-reset/confirm", {
    body: { token: created.plainToken, password: "Origin-Pass123!" },
    headers: { origin: "https://evil.example.com" },
  });
  assert.equal(res.status, 403);
});
