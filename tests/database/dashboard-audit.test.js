const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { Pool } = require("pg");
const { migrateUp } = require("../../src/database/migrate");
const sessionService = require("../../src/services/session-service");

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const pool = testDatabaseUrl ? new Pool({ connectionString: testDatabaseUrl }) : null;

process.env.AUTH_API_ENABLED = "true";

const createApp = testDatabaseUrl ? require("../../src/app") : null;
let server;
let baseUrl;

async function resetRows() {
  await pool.query("DELETE FROM audit_logs");
  await pool.query("DELETE FROM newsletter_subscribers");
  await pool.query("DELETE FROM media");
  await pool.query("DELETE FROM article_workflow_events");
  await pool.query("DELETE FROM article_revisions");
  await pool.query("DELETE FROM articles");
  await pool.query("DELETE FROM sessions");
  await pool.query("DELETE FROM user_roles");
  await pool.query("DELETE FROM users");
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
// Dashboard — all endpoints require audit.read permission (administrator only)
// ---------------------------------------------------------------------------

test("GET /api/v1/admin/dashboard/summary requires authentication", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("GET", "/api/v1/admin/dashboard/summary");
  assert.equal(res.status, 401);
});

test("GET /api/v1/admin/dashboard/summary requires audit.read permission", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("contributor@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(contributorId);
  const res = await request("GET", "/api/v1/admin/dashboard/summary", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 403);
});

test("GET /api/v1/admin/dashboard/summary returns aggregated stats for administrator", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  await pool.query(
    `INSERT INTO users (email, display_name, account_status)
     VALUES ('u@example.test', 'user1', 'active')`
  );
  await pool.query(
    `INSERT INTO articles (title, slug, summary, body, author_id, status, published_at)
     VALUES ('Art', 'art', 's', 'b', $1, 'published', now())`,
    [adminId]
  );
  await pool.query(
    `INSERT INTO newsletter_subscribers (email, subscription_status, verification_status)
     VALUES ('sub@example.test', 'subscribed', 'verified')`
  );
  await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, 'f.pdf', 'media/f.pdf', 'application/pdf', 100, 'public')`,
    [adminId]
  );
  await pool.query(
    `INSERT INTO audit_logs (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent)
     VALUES ($1, 'test.action', 'test', $1, '{}', null, null)`,
    [adminId]
  );

  const res = await request("GET", "/api/v1/admin/dashboard/summary", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.ok(res.body.users);
  assert.ok(res.body.articles);
  assert.ok(res.body.workflow);
  assert.ok(res.body.newsletter);
  assert.ok(res.body.media);
  assert.ok(res.body.audit);
  assert.ok(res.body.generatedAt);
  assert.equal(res.body.users.total, 2);
  assert.equal(res.body.articles.total, 1);
});

test("GET /api/v1/admin/dashboard/users returns user statistics", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  await pool.query(
    `INSERT INTO users (email, display_name, account_status)
     VALUES ('u@example.test', 'user1', 'active')`
  );
  const res = await request("GET", "/api/v1/admin/dashboard/users", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 2);
  assert.equal(res.body.active, 2);
});

test("GET /api/v1/admin/dashboard/articles returns article statistics", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  await pool.query(
    `INSERT INTO articles (title, slug, summary, body, author_id, status, published_at)
     VALUES ('Art', 'art', 's', 'b', $1, 'published', now())`,
    [adminId]
  );
  const res = await request("GET", "/api/v1/admin/dashboard/articles", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 1);
  assert.equal(res.body.byStatus.published, 1);
});

test("GET /api/v1/admin/dashboard/workflow returns workflow statistics", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  const article = await pool.query(
    `INSERT INTO articles (title, slug, summary, body, author_id, status)
     VALUES ('Art', 'art', 's', 'b', $1, 'draft')
     RETURNING id`,
    [adminId]
  );
  await pool.query(
    `INSERT INTO article_workflow_events (article_id, acting_user_id, event_type, metadata, comment)
     VALUES ($1, $2, 'submitted', '{}', null)`,
    [article.rows[0].id, adminId]
  );
  const res = await request("GET", "/api/v1/admin/dashboard/workflow", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 1);
  assert.equal(res.body.byEvent["submitted"], 1);
});

test("GET /api/v1/admin/dashboard/newsletter returns newsletter statistics", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  await pool.query(
    `INSERT INTO newsletter_subscribers (email, subscription_status, verification_status)
     VALUES ('sub@example.test', 'subscribed', 'verified')`
  );
  const res = await request("GET", "/api/v1/admin/dashboard/newsletter", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 1);
  assert.equal(res.body.subscribed, 1);
});

test("GET /api/v1/admin/dashboard/media returns media statistics", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, 'f.pdf', 'media/f.pdf', 'application/pdf', 100, 'public')`,
    [adminId]
  );
  const res = await request("GET", "/api/v1/admin/dashboard/media", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 1);
  assert.equal(res.body.public, 1);
});

test("GET /api/v1/admin/dashboard/audit returns audit statistics", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  await pool.query(
    `INSERT INTO audit_logs (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent)
     VALUES ($1, 'test.action', 'test', $1, '{}', null, null)`,
    [adminId]
  );
  const res = await request("GET", "/api/v1/admin/dashboard/audit", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 1);
});

// ---------------------------------------------------------------------------
// Dashboard — empty database behavior
// ---------------------------------------------------------------------------

test("GET /api/v1/admin/dashboard/summary returns zeros on empty database", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  const res = await request("GET", "/api/v1/admin/dashboard/summary", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.users.total, 1);
  assert.equal(res.body.articles.total, 0);
  assert.equal(res.body.media.total, 0);
  assert.equal(res.body.audit.total, 0);
});

// ---------------------------------------------------------------------------
// Audit — all endpoints require audit.read permission (administrator only)
// ---------------------------------------------------------------------------

test("GET /api/v1/admin/audit/export requires authentication", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("GET", "/api/v1/admin/audit/export");
  assert.equal(res.status, 401);
});

test("GET /api/v1/admin/audit/export requires audit.read permission", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("contributor@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(contributorId);
  const res = await request("GET", "/api/v1/admin/audit/export", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 403);
});

test("GET /api/v1/admin/audit/export returns audit logs with pagination", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  for (let i = 0; i < 5; i++) {
    await pool.query(
      `INSERT INTO audit_logs (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent)
       VALUES ($1, 'test.action', 'test', $1, '{}', null, null)`,
      [adminId]
    );
  }
  const res = await request("GET", "/api/v1/admin/audit/export?limit=2&offset=1", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.logs.length, 2);
  assert.equal(res.body.pagination.total, 5);
  assert.equal(res.body.pagination.limit, 2);
  assert.equal(res.body.pagination.offset, 1);
});

test("GET /api/v1/admin/audit/export supports action filter", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  await pool.query(
    `INSERT INTO audit_logs (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent)
     VALUES ($1, 'article.published', 'article', $1, '{}', null, null)`,
    [adminId]
  );
  await pool.query(
    `INSERT INTO audit_logs (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent)
     VALUES ($1, 'media.deleted', 'media', $1, '{}', null, null)`,
    [adminId]
  );
  const res = await request("GET", "/api/v1/admin/audit/export?action=article.published", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.logs.length, 1);
  assert.equal(res.body.logs[0].action, "article.published");
});

test("GET /api/v1/admin/audit/stats returns audit statistics", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  await pool.query(
    `INSERT INTO audit_logs (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent)
     VALUES ($1, 'article.published', 'article', $1, '{}', null, null)`,
    [adminId]
  );
  const res = await request("GET", "/api/v1/admin/audit/stats", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 1);
  assert.equal(res.body.byAction["article.published"], 1);
});

test("GET /api/v1/admin/audit/retention-policy returns retention policy", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  const res = await request("GET", "/api/v1/admin/audit/retention-policy", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.retentionDays, 90);
});

test("POST /api/v1/admin/audit/cleanup deletes expired audit logs", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  // Insert an old audit log (91 days ago)
  await pool.query(
    `INSERT INTO audit_logs (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent, created_at)
     VALUES ($1, 'old.action', 'test', $1, '{}', null, null, NOW() - INTERVAL '91 days')`,
    [adminId]
  );
  // Insert a recent audit log
  await pool.query(
    `INSERT INTO audit_logs (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent)
     VALUES ($1, 'recent.action', 'test', $1, '{}', null, null)`,
    [adminId]
  );
  const res = await request("POST", "/api/v1/admin/audit/cleanup", {
    sessionId, csrfToken,
    body: { retentionDays: 90 },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.deletedCount, 1);

  // Verify recent log remains
  const remaining = await pool.query("SELECT COUNT(*)::int AS total FROM audit_logs");
  assert.equal(Number(remaining.rows[0].total), 1);
});

test("POST /api/v1/admin/audit/cleanup uses default 90-day retention", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  await pool.query(
    `INSERT INTO audit_logs (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent, created_at)
     VALUES ($1, 'old.action', 'test', $1, '{}', null, null, NOW() - INTERVAL '89 days')`,
    [adminId]
  );
  const res = await request("POST", "/api/v1/admin/audit/cleanup", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.deletedCount, 0);
});

// ---------------------------------------------------------------------------
// Audit event creation after sensitive operations
// ---------------------------------------------------------------------------

test("audit log is created when media is deleted", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(ownerId);
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, 'f.pdf', 'media/f.pdf', 'application/pdf', 100, 'private')
     RETURNING id`,
    [ownerId]
  );
  await request("DELETE", `/api/v1/media/${media.rows[0].id}`, {
    sessionId, csrfToken,
  });
  const audit = await pool.query(
    "SELECT action, entity_type FROM audit_logs WHERE entity_type = 'media' AND action = 'media.deleted'"
  );
  assert.equal(audit.rowCount, 1);
});

test("audit log is created when subscriber status changes", { skip: !pool }, async () => {
  await resetRows();
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  const subscriber = await pool.query(
    `INSERT INTO newsletter_subscribers (email, subscription_status, verification_status)
     VALUES ('sub@example.test', 'subscribed', 'verified')
     RETURNING id`
  );
  await request("PATCH", `/api/v1/admin/newsletter/subscribers/${subscriber.rows[0].id}/status`, {
    sessionId, csrfToken,
    body: { status: "unsubscribed" },
  });
  const audit = await pool.query(
    "SELECT action FROM audit_logs WHERE entity_type = 'newsletter_subscriber' AND action = 'newsletter.unsubscribed'"
  );
  assert.equal(audit.rowCount, 1);
});
