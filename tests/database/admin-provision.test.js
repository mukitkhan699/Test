const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { Pool } = require("pg");
const { migrateUp } = require("../../src/database/migrate");
const { hashToken } = require("../../src/utils/crypto");

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const pool = testDatabaseUrl ? new Pool({ connectionString: testDatabaseUrl }) : null;

const PROVISION_TOKEN = "test-provision-token-123";

process.env.AUTH_API_ENABLED = "true";
process.env.ADMIN_PROVISION_TOKEN = hashToken(PROVISION_TOKEN);

const createApp = testDatabaseUrl ? require("../../src/app") : null;
let server;
let baseUrl;

async function resetRows() {
  await pool.query("DELETE FROM audit_logs");
  await pool.query("DELETE FROM user_roles");
  await pool.query("DELETE FROM users");
}

async function request(method, path, { body, headers } = {}) {
  const h = { ...headers };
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

function provisionInput(overrides = {}) {
  return {
    provisionToken: PROVISION_TOKEN,
    email: "admin@example.test",
    displayName: "Admin User",
    password: "Correct-Horse9-Battery",
    ...overrides,
  };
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
// GET /api/v1/admin/provision/status
// ---------------------------------------------------------------------------

test("GET /api/v1/admin/provision/status returns provisioning status", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("GET", "/api/v1/admin/provision/status");
  assert.equal(res.status, 200);
  assert.equal(res.body.provisioningEnabled, true);
  assert.equal(res.body.administratorExists, false);
});

test("GET /api/v1/admin/provision/status reports administrator exists after provisioning", { skip: !pool }, async () => {
  await resetRows();
  await request("POST", "/api/v1/admin/provision", { body: provisionInput() });
  const res = await request("GET", "/api/v1/admin/provision/status");
  assert.equal(res.status, 200);
  assert.equal(res.body.administratorExists, true);
});

// ---------------------------------------------------------------------------
// POST /api/v1/admin/provision
// ---------------------------------------------------------------------------

test("POST /api/v1/admin/provision returns 403 when auth API disabled", { skip: !pool }, async () => {
  await resetRows();
  const originalAuth = process.env.AUTH_API_ENABLED;
  process.env.AUTH_API_ENABLED = "false";
  const res = await request("POST", "/api/v1/admin/provision", { body: provisionInput() });
  assert.equal(res.status, 403);
  process.env.AUTH_API_ENABLED = originalAuth;
});

test("POST /api/v1/admin/provision returns 403 when provisioning not configured", { skip: !pool }, async () => {
  await resetRows();
  const originalToken = process.env.ADMIN_PROVISION_TOKEN;
  delete process.env.ADMIN_PROVISION_TOKEN;
  const res = await request("POST", "/api/v1/admin/provision", { body: provisionInput() });
  assert.equal(res.status, 403);
  process.env.ADMIN_PROVISION_TOKEN = originalToken;
});

test("POST /api/v1/admin/provision rejects missing provision token", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("POST", "/api/v1/admin/provision", {
    body: provisionInput({ provisionToken: undefined }),
  });
  assert.equal(res.status, 403);
});

test("POST /api/v1/admin/provision rejects invalid provision token", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("POST", "/api/v1/admin/provision", {
    body: provisionInput({ provisionToken: "wrong-token" }),
  });
  assert.equal(res.status, 403);
});

test("POST /api/v1/admin/provision provisions initial administrator", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("POST", "/api/v1/admin/provision", { body: provisionInput() });
  assert.equal(res.status, 201);
  assert.equal(res.body.status, "provisioned");
  assert.equal(res.body.user.email, "admin@example.test");
  assert.equal(res.body.user.displayName, "Admin User");
  assert.equal(res.body.user.accountStatus, "active");
  assert.deepEqual(res.body.user.roles, ["administrator"]);
  assert.ok(res.body.user.id);

  // Verify user exists in database
  const user = await pool.query("SELECT id, email, account_status FROM users WHERE email = $1", [
    "admin@example.test",
  ]);
  assert.equal(user.rowCount, 1);
  assert.equal(user.rows[0].account_status, "active");

  // Verify administrator role assigned
  const roles = await pool.query(
    `SELECT r.slug FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1`,
    [user.rows[0].id]
  );
  assert.equal(roles.rows[0].slug, "administrator");

  // Verify audit log created
  const audit = await pool.query(
    "SELECT action FROM audit_logs WHERE action = 'administrator.provisioned'"
  );
  assert.equal(audit.rowCount, 1);
});

test("POST /api/v1/admin/provision rejects already-provisioned administrator", { skip: !pool }, async () => {
  await resetRows();
  await request("POST", "/api/v1/admin/provision", { body: provisionInput() });
  const res = await request("POST", "/api/v1/admin/provision", { body: provisionInput() });
  assert.equal(res.status, 409);
});

test("POST /api/v1/admin/provision rejects duplicate provisioning requests", { skip: !pool }, async () => {
  await resetRows();
  const res1 = await request("POST", "/api/v1/admin/provision", { body: provisionInput() });
  assert.equal(res1.status, 201);
  const res2 = await request("POST", "/api/v1/admin/provision", { body: provisionInput() });
  assert.equal(res2.status, 409);
});

test("POST /api/v1/admin/provision rejects invalid email", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("POST", "/api/v1/admin/provision", {
    body: provisionInput({ email: "not-an-email" }),
  });
  assert.equal(res.status, 400);
});

test("POST /api/v1/admin/provision rejects weak password", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("POST", "/api/v1/admin/provision", {
    body: provisionInput({ password: "weak" }),
  });
  assert.equal(res.status, 400);
});

test("POST /api/v1/admin/provision rejects short display name", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("POST", "/api/v1/admin/provision", {
    body: provisionInput({ displayName: "A" }),
  });
  assert.equal(res.status, 400);
});

// ---------------------------------------------------------------------------
// Concurrency: simultaneous provisioning requests
// ---------------------------------------------------------------------------

test("concurrent provisioning requests cannot create multiple administrators", { skip: !pool }, async () => {
  await resetRows();
  // Ensure no administrator exists first
  const adminExistsBefore = await pool.query(
    `SELECT COUNT(*)::int AS count FROM users u
     JOIN user_roles ur ON ur.user_id = u.id
     JOIN roles r ON r.id = ur.role_id
     WHERE r.slug = 'administrator'`
  );
  assert.equal(Number(adminExistsBefore.rows[0].count), 0);

  // Fire 5 concurrent provisioning requests with the same valid token
  const promises = Array.from({ length: 5 }, () =>
    request("POST", "/api/v1/admin/provision", { body: provisionInput() })
  );
  const results = await Promise.all(promises);

  // Exactly one should succeed (201), the rest should get 409
  const successes = results.filter((r) => r.status === 201);
  const conflicts = results.filter((r) => r.status === 409);
  assert.equal(successes.length, 1, `Expected 1 success, got ${successes.length}`);
  assert.equal(conflicts.length, 4, `Expected 4 conflicts, got ${conflicts.length}`);

  // Verify only one administrator exists in the database
  const adminCount = await pool.query(
    `SELECT COUNT(*)::int AS count FROM users u
     JOIN user_roles ur ON ur.user_id = u.id
     JOIN roles r ON r.id = ur.role_id
     WHERE r.slug = 'administrator'`
  );
  assert.equal(Number(adminCount.rows[0].count), 1);
});
