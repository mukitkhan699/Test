const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { Pool } = require("pg");
const { migrateUp } = require("../../src/database/migrate");
const sessionService = require("../../src/services/session-service");
const { randomToken, hashToken } = require("../../src/utils/crypto");

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const pool = testDatabaseUrl ? new Pool({ connectionString: testDatabaseUrl }) : null;

process.env.AUTH_API_ENABLED = "true";

const createApp = testDatabaseUrl ? require("../../src/app") : null;
let server;
let baseUrl;

async function resetRows() {
  await pool.query("DELETE FROM pdf_documents");
  await pool.query("DELETE FROM media");
  await pool.query("DELETE FROM newsletter_subscribers");
  await pool.query("DELETE FROM audit_logs");
  await pool.query("DELETE FROM sessions");
  await pool.query("DELETE FROM user_roles");
  await pool.query("DELETE FROM users");
  // Isolate rate-limit counters between tests so concurrency tests are
  // deterministic regardless of how many subscribe calls earlier tests made.
  await pool.query("DELETE FROM rate_limits");
}

async function createUser(email, roleSlug) {
  const user = await pool.query(
    `INSERT INTO users (email, display_name, account_status)
     VALUES ($1, $2, 'active')
     RETURNING id`,
    [email, email.split("@")[0]]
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
// POST /api/v1/newsletter/subscribe
// ---------------------------------------------------------------------------

test("POST /api/v1/newsletter/subscribe subscribes a new email", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("POST", "/api/v1/newsletter/subscribe", {
    body: { email: "subscriber@example.test" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "subscription_requested");
  assert.equal(res.body.alreadySubscribed, false);

  const subscriber = await pool.query(
    "SELECT email, subscription_status, verification_status FROM newsletter_subscribers WHERE email = $1",
    ["subscriber@example.test"]
  );
  assert.equal(subscriber.rowCount, 1);
  assert.equal(subscriber.rows[0].subscription_status, "pending");
  assert.equal(subscriber.rows[0].verification_status, "unverified");
});

test("POST /api/v1/newsletter/subscribe is idempotent for already-verified subscriber", { skip: !pool }, async () => {
  await resetRows();
  await request("POST", "/api/v1/newsletter/subscribe", { body: { email: "subscriber@example.test" } });
  const res = await request("POST", "/api/v1/newsletter/subscribe", {
    body: { email: "subscriber@example.test" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.alreadySubscribed, true);
});

test("POST /api/v1/newsletter/subscribe rejects invalid email", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("POST", "/api/v1/newsletter/subscribe", {
    body: { email: "not-an-email" },
  });
  assert.equal(res.status, 400);
});

test("POST /api/v1/newsletter/subscribe rejects missing email", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("POST", "/api/v1/newsletter/subscribe", { body: {} });
  assert.equal(res.status, 400);
});

// ---------------------------------------------------------------------------
// POST /api/v1/newsletter/unsubscribe
// ---------------------------------------------------------------------------

test("POST /api/v1/newsletter/unsubscribe unsubscribes by email", { skip: !pool }, async () => {
  await resetRows();
  await request("POST", "/api/v1/newsletter/subscribe", { body: { email: "subscriber@example.test" } });
  const res = await request("POST", "/api/v1/newsletter/unsubscribe", {
    body: { email: "subscriber@example.test" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "unsubscribed");
});

test("POST /api/v1/newsletter/unsubscribe returns generic response for unknown email", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("POST", "/api/v1/newsletter/unsubscribe", {
    body: { email: "unknown@example.test" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "unsubscription_processed");
});

test("POST /api/v1/newsletter/unsubscribe requires email or token", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("POST", "/api/v1/newsletter/unsubscribe", { body: {} });
  assert.equal(res.status, 400);
});

// ---------------------------------------------------------------------------
// POST /api/v1/newsletter/verify-email
// ---------------------------------------------------------------------------

test("POST /api/v1/newsletter/verify-email verifies a valid token", { skip: !pool }, async () => {
  await resetRows();
  const plainToken = randomToken(32);
  const tokenHash = hashToken(plainToken);
  await pool.query(
    `INSERT INTO newsletter_subscribers (email, subscription_status, verification_status, verification_token_hash)
     VALUES ($1, 'pending', 'unverified', $2)`,
    ["subscriber@example.test", tokenHash]
  );
  const res = await request("POST", "/api/v1/newsletter/verify-email", {
    body: { token: plainToken },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "email_verified");

  const subscriber = await pool.query(
    "SELECT verification_status, subscription_status FROM newsletter_subscribers WHERE email = $1",
    ["subscriber@example.test"]
  );
  assert.equal(subscriber.rows[0].verification_status, "verified");
  assert.equal(subscriber.rows[0].subscription_status, "subscribed");
});

test("POST /api/v1/newsletter/verify-email rejects invalid token", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("POST", "/api/v1/newsletter/verify-email", {
    body: { token: "invalid-token" },
  });
  assert.equal(res.status, 404);
});

test("POST /api/v1/newsletter/verify-email requires token", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("POST", "/api/v1/newsletter/verify-email", { body: {} });
  assert.equal(res.status, 400);
});

// ---------------------------------------------------------------------------
// GET /api/v1/newsletter/admin/subscribers (admin)
// ---------------------------------------------------------------------------

test("GET /api/v1/newsletter/admin/subscribers requires authentication", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("GET", "/api/v1/newsletter/admin/subscribers");
  assert.equal(res.status, 401);
});

test("GET /api/v1/newsletter/admin/subscribers requires newsletter.manage permission", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("contributor@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(contributorId);
  const res = await request("GET", "/api/v1/newsletter/admin/subscribers", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 403);
});

test("GET /api/v1/newsletter/admin/subscribers lists subscribers for administrator", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  await pool.query(
    `INSERT INTO newsletter_subscribers (email, subscription_status, verification_status)
     VALUES ($1, 'subscribed', 'verified'), ($2, 'pending', 'unverified')`,
    ["a@example.test", "b@example.test"]
  );
  const res = await request("GET", "/api/v1/newsletter/admin/subscribers", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.subscribers.length, 2);
});

test("GET /api/v1/newsletter/admin/subscribers supports pagination and status filter", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  for (let i = 0; i < 5; i++) {
    await pool.query(
      `INSERT INTO newsletter_subscribers (email, subscription_status, verification_status)
       VALUES ($1, 'subscribed', 'verified')`,
      [`user${i}@example.test`]
    );
  }
  const res = await request("GET", "/api/v1/newsletter/admin/subscribers?limit=2&offset=1", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.subscribers.length, 2);
  assert.equal(res.body.pagination.total, 5);
  assert.equal(res.body.pagination.limit, 2);
  assert.equal(res.body.pagination.offset, 1);
});

// ---------------------------------------------------------------------------
// PATCH /api/v1/newsletter/admin/subscribers/:id/status (admin)
// ---------------------------------------------------------------------------

test("PATCH /api/v1/newsletter/admin/subscribers/:id/status requires authentication", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("PATCH", "/api/v1/newsletter/admin/subscribers/00000000-0000-0000-0000-000000000000/status", {
    body: { status: "unsubscribed" },
  });
  assert.equal(res.status, 401);
});

test("PATCH /api/v1/newsletter/admin/subscribers/:id/status requires newsletter.manage permission", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("contributor@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(contributorId);
  const res = await request("PATCH", "/api/v1/newsletter/admin/subscribers/00000000-0000-0000-0000-000000000000/status", {
    sessionId, csrfToken,
    body: { status: "unsubscribed" },
  });
  assert.equal(res.status, 403);
});

test("PATCH /api/v1/newsletter/admin/subscribers/:id/status updates subscriber status", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  const subscriber = await pool.query(
    `INSERT INTO newsletter_subscribers (email, subscription_status, verification_status)
     VALUES ($1, 'subscribed', 'verified')
     RETURNING id`,
    ["subscriber@example.test"]
  );
  const res = await request("PATCH", `/api/v1/newsletter/admin/subscribers/${subscriber.rows[0].id}/status`, {
    sessionId, csrfToken,
    body: { status: "unsubscribed" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.changed, true);
  assert.equal(res.body.previousStatus, "subscribed");
  assert.equal(res.body.subscriber.subscription_status, "unsubscribed");
});

test("PATCH /api/v1/newsletter/admin/subscribers/:id/status returns 404 for nonexistent subscriber", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  const res = await request("PATCH", "/api/v1/newsletter/admin/subscribers/00000000-0000-0000-0000-000000000000/status", {
    sessionId, csrfToken,
    body: { status: "unsubscribed" },
  });
  assert.equal(res.status, 404);
});

test("PATCH /api/v1/newsletter/admin/subscribers/:id/status rejects invalid status", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  const res = await request("PATCH", "/api/v1/newsletter/admin/subscribers/00000000-0000-0000-0000-000000000000/status", {
    sessionId, csrfToken,
    body: { status: "invalid" },
  });
  assert.equal(res.status, 400);
});

// ---------------------------------------------------------------------------
// GET /api/v1/newsletter/admin/stats (admin)
// ---------------------------------------------------------------------------

test("GET /api/v1/newsletter/admin/stats requires authentication", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("GET", "/api/v1/newsletter/admin/stats");
  assert.equal(res.status, 401);
});

test("GET /api/v1/newsletter/admin/stats requires newsletter.manage permission", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("contributor@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(contributorId);
  const res = await request("GET", "/api/v1/newsletter/admin/stats", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 403);
});

test("GET /api/v1/newsletter/admin/stats returns subscriber counts", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  await pool.query(
    `INSERT INTO newsletter_subscribers (email, subscription_status, verification_status)
     VALUES ($1, 'subscribed', 'verified'), ($2, 'pending', 'unverified'), ($3, 'unsubscribed', 'unverified')`,
    ["a@example.test", "b@example.test", "c@example.test"]
  );
  const res = await request("GET", "/api/v1/newsletter/admin/stats", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.subscribed, 1);
  assert.equal(res.body.pending, 1);
  assert.equal(res.body.unsubscribed, 1);
  assert.equal(res.body.total, 3);
});

// ---------------------------------------------------------------------------
// Concurrency: simultaneous subscriptions of the same email
// ---------------------------------------------------------------------------

test("concurrent subscriptions of the same email do not create duplicates", { skip: !pool }, async () => {
  await resetRows();
  const email = "concurrent@example.test";

  // Fire 5 concurrent subscribe requests for the same email. The subscribe
  // limiter allows 5 requests per window, so all 5 must return 200; the
  // service's ON CONFLICT (email) DO NOTHING guarantees exactly one row.
  const promises = Array.from({ length: 5 }, () =>
    request("POST", "/api/v1/newsletter/subscribe", { body: { email } })
  );
  const results = await Promise.all(promises);

  // Every request must return 200 (no unexpected 500s or 429s)
  for (const res of results) {
    assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  }

  // Exactly one request created the subscriber; the rest report alreadySubscribed
  const created = results.filter((r) => r.body.alreadySubscribed === false);
  const duplicates = results.filter((r) => r.body.alreadySubscribed === true);
  assert.equal(created.length, 1, `Expected 1 created, got ${created.length}`);
  assert.equal(duplicates.length, 4, `Expected 4 duplicates, got ${duplicates.length}`);

  // Exactly one subscriber row must exist in the database
  const count = await pool.query(
    "SELECT COUNT(*)::int AS total FROM newsletter_subscribers WHERE email = $1",
    [email]
  );
  assert.equal(Number(count.rows[0].total), 1);
});
