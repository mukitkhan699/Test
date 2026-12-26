const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { Pool } = require("pg");
const { migrateUp } = require("../../src/database/migrate");
const sessionService = require("../../src/services/session-service");

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const pool = testDatabaseUrl ? new Pool({ connectionString: testDatabaseUrl }) : null;

// Authentication is enabled for these integration tests so session/CSRF
// enforcement can be exercised over HTTP.
process.env.AUTH_API_ENABLED = "true";

const createApp = testDatabaseUrl ? require("../../src/app") : null;
let server;
let baseUrl;

async function resetRows() {
  await pool.query("DELETE FROM pdf_documents");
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

function mediaInput(overrides = {}) {
  return {
    originalFilename: "document.pdf",
    mimeType: "application/pdf",
    fileSizeBytes: 1024,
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
// POST /api/v1/media — register media metadata
// ---------------------------------------------------------------------------

test("POST /api/v1/media returns 404 when auth API is disabled", { skip: !pool }, async () => {
  process.env.AUTH_API_ENABLED = "false";
  const res = await request("POST", "/api/v1/media", { body: mediaInput() });
  assert.equal(res.status, 404);
  process.env.AUTH_API_ENABLED = "true";
});

test("POST /api/v1/media requires authentication", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("POST", "/api/v1/media", { body: mediaInput() });
  assert.equal(res.status, 401);
});

test("POST /api/v1/media rejects missing required fields", { skip: !pool }, async () => {
  await resetRows();
  const { sessionId, csrfToken } = await createSession(await createUser("owner@example.test", "contributor"));
  const res = await request("POST", "/api/v1/media", {
    sessionId, csrfToken,
    body: { originalFilename: "doc.pdf" }, // missing mimeType and fileSizeBytes
  });
  assert.equal(res.status, 400);
});

test("POST /api/v1/media rejects unsupported MIME type", { skip: !pool }, async () => {
  await resetRows();
  const { sessionId, csrfToken } = await createSession(await createUser("owner@example.test", "contributor"));
  const res = await request("POST", "/api/v1/media", {
    sessionId, csrfToken,
    body: mediaInput({ mimeType: "text/plain" }),
  });
  assert.equal(res.status, 400);
});

test("POST /api/v1/media rejects oversized file", { skip: !pool }, async () => {
  await resetRows();
  const { sessionId, csrfToken } = await createSession(await createUser("owner@example.test", "contributor"));
  const res = await request("POST", "/api/v1/media", {
    sessionId, csrfToken,
    body: mediaInput({ fileSizeBytes: 51 * 1024 * 1024 }), // 51 MB > 50 MB limit
  });
  assert.equal(res.status, 413);
});

test("POST /api/v1/media creates media metadata for authenticated owner", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("owner@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(userId);
  const res = await request("POST", "/api/v1/media", {
    sessionId, csrfToken,
    body: mediaInput(),
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.status, "registered");
  assert.equal(res.body.media.original_filename, "document.pdf");
  assert.equal(res.body.media.mime_type, "application/pdf");
  assert.equal(res.body.media.file_size_bytes, 1024);
  assert.equal(res.body.media.owner_id, userId);
  assert.equal(res.body.media.visibility, "private");
  assert.equal(res.body.media.processing_status, "pending");
  assert.ok(res.body.media.id);
  assert.ok(res.body.media.object_key);
});

test("POST /api/v1/media rejects duplicate object key", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("owner@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(userId);
  const input = mediaInput({ objectKey: "media/duplicate-key.pdf" });
  await request("POST", "/api/v1/media", { sessionId, csrfToken, body: input });
  const res = await request("POST", "/api/v1/media", {
    sessionId, csrfToken,
    body: mediaInput({ objectKey: "media/duplicate-key.pdf" }),
  });
  assert.equal(res.status, 409);
});

// ---------------------------------------------------------------------------
// GET /api/v1/media/:id — get media metadata
// ---------------------------------------------------------------------------

test("GET /api/v1/media/:id returns 404 for nonexistent media", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("GET", "/api/v1/media/00000000-0000-0000-0000-000000000000");
  assert.equal(res.status, 404);
});

test("GET /api/v1/media/:id returns public media without authentication", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'public')
     RETURNING id`,
    [ownerId, "public.pdf", "media/public-key.pdf", "application/pdf", 1024]
  );
  const res = await request("GET", `/api/v1/media/${media.rows[0].id}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.media.id, media.rows[0].id);
});

test("GET /api/v1/media/:id returns private media to its owner", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(ownerId);
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'private')
     RETURNING id`,
    [ownerId, "private.pdf", "media/private-key.pdf", "application/pdf", 1024]
  );
  const res = await request("GET", `/api/v1/media/${media.rows[0].id}`, { sessionId, csrfToken });
  assert.equal(res.status, 200);
  assert.equal(res.body.media.id, media.rows[0].id);
});

test("GET /api/v1/media/:id returns private media to an administrator", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'private')
     RETURNING id`,
    [ownerId, "private.pdf", "media/private-key.pdf", "application/pdf", 1024]
  );
  const res = await request("GET", `/api/v1/media/${media.rows[0].id}`, { sessionId, csrfToken });
  assert.equal(res.status, 200);
});

test("GET /api/v1/media/:id returns 404 for private media accessed by non-owner", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const otherId = await createUser("other@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(otherId);
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'private')
     RETURNING id`,
    [ownerId, "private.pdf", "media/private-key.pdf", "application/pdf", 1024]
  );
  const res = await request("GET", `/api/v1/media/${media.rows[0].id}`, { sessionId, csrfToken });
  assert.equal(res.status, 404);
});

// ---------------------------------------------------------------------------
// PATCH /api/v1/media/:id — update media metadata (the fixed defect)
// ---------------------------------------------------------------------------

test("PATCH /api/v1/media/:id requires authentication", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("PATCH", "/api/v1/media/00000000-0000-0000-0000-000000000000", {
    body: { visibility: "public" },
  });
  assert.equal(res.status, 401);
});

test("PATCH /api/v1/media/:id returns 404 for nonexistent media", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(ownerId);
  const res = await request("PATCH", "/api/v1/media/00000000-0000-0000-0000-000000000000", {
    sessionId, csrfToken,
    body: { visibility: "public" },
  });
  assert.equal(res.status, 404);
});

test("PATCH /api/v1/media/:id returns 403 for non-owner non-admin", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const otherId = await createUser("other@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(otherId);
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'private')
     RETURNING id`,
    [ownerId, "private.pdf", "media/private-key.pdf", "application/pdf", 1024]
  );
  const res = await request("PATCH", `/api/v1/media/${media.rows[0].id}`, {
    sessionId, csrfToken,
    body: { visibility: "public" },
  });
  assert.equal(res.status, 403);
});

test("PATCH /api/v1/media/:id allows owner to update media", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(ownerId);
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'private')
     RETURNING id`,
    [ownerId, "private.pdf", "media/private-key.pdf", "application/pdf", 1024]
  );
  const res = await request("PATCH", `/api/v1/media/${media.rows[0].id}`, {
    sessionId, csrfToken,
    body: { visibility: "public", title: "Updated Title" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "updated");
  assert.equal(res.body.media.visibility, "public");
  assert.equal(res.body.media.title, "Updated Title");
  assert.equal(res.body.media.id, media.rows[0].id);
});

test("PATCH /api/v1/media/:id allows administrator to update any media", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'private')
     RETURNING id`,
    [ownerId, "private.pdf", "media/private-key.pdf", "application/pdf", 1024]
  );
  const res = await request("PATCH", `/api/v1/media/${media.rows[0].id}`, {
    sessionId, csrfToken,
    body: { visibility: "public" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.media.visibility, "public");
});

test("PATCH /api/v1/media/:id rejects empty update body", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(ownerId);
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'private')
     RETURNING id`,
    [ownerId, "private.pdf", "media/private-key.pdf", "application/pdf", 1024]
  );
  const res = await request("PATCH", `/api/v1/media/${media.rows[0].id}`, {
    sessionId, csrfToken,
    body: { invalidField: "ignored" },
  });
  assert.equal(res.status, 400);
});

test("PATCH /api/v1/media/:id ignores disallowed fields", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(ownerId);
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'private')
     RETURNING id`,
    [ownerId, "private.pdf", "media/private-key.pdf", "application/pdf", 1024]
  );
  const res = await request("PATCH", `/api/v1/media/${media.rows[0].id}`, {
    sessionId, csrfToken,
    body: { visibility: "public", owner_id: "00000000-0000-0000-0000-000000000000", object_key: "hacked" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.media.visibility, "public");
  // owner_id and object_key should not have changed
  assert.equal(res.body.media.owner_id, ownerId);
});

// ---------------------------------------------------------------------------
// DELETE /api/v1/media/:id — delete media
// ---------------------------------------------------------------------------

test("DELETE /api/v1/media/:id requires authentication", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("DELETE", "/api/v1/media/00000000-0000-0000-0000-000000000000");
  assert.equal(res.status, 401);
});

test("DELETE /api/v1/media/:id returns 404 for nonexistent media", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(ownerId);
  const res = await request("DELETE", "/api/v1/media/00000000-0000-0000-0000-000000000000", {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 404);
});

test("DELETE /api/v1/media/:id returns 403 for non-owner non-admin", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const otherId = await createUser("other@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(otherId);
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'private')
     RETURNING id`,
    [ownerId, "private.pdf", "media/private-key.pdf", "application/pdf", 1024]
  );
  const res = await request("DELETE", `/api/v1/media/${media.rows[0].id}`, {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 403);
});

test("DELETE /api/v1/media/:id allows owner to delete media", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(ownerId);
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'private')
     RETURNING id`,
    [ownerId, "private.pdf", "media/private-key.pdf", "application/pdf", 1024]
  );
  const res = await request("DELETE", `/api/v1/media/${media.rows[0].id}`, {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "deleted");
  assert.equal(res.body.mediaId, media.rows[0].id);

  // Verify media is actually deleted
  const check = await pool.query("SELECT id FROM media WHERE id = $1", [media.rows[0].id]);
  assert.equal(check.rowCount, 0);
});

test("DELETE /api/v1/media/:id allows administrator to delete any media", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const adminId = await createUser("admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'private')
     RETURNING id`,
    [ownerId, "private.pdf", "media/private-key.pdf", "application/pdf", 1024]
  );
  const res = await request("DELETE", `/api/v1/media/${media.rows[0].id}`, {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
});

// ---------------------------------------------------------------------------
// GET /api/v1/media/:id/pdf — get PDF document metadata
// ---------------------------------------------------------------------------

test("GET /api/v1/media/:id/pdf returns 404 for nonexistent media", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("GET", "/api/v1/media/00000000-0000-0000-0000-000000000000/pdf");
  assert.equal(res.status, 404);
});

test("GET /api/v1/media/:id/pdf returns 404 when no PDF document registered", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'public')
     RETURNING id`,
    [ownerId, "doc.pdf", "media/doc-key.pdf", "application/pdf", 1024]
  );
  const res = await request("GET", `/api/v1/media/${media.rows[0].id}/pdf`);
  assert.equal(res.status, 404);
});

test("GET /api/v1/media/:id/pdf returns PDF document metadata", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'public')
     RETURNING id`,
    [ownerId, "document.pdf", "media/doc-key.pdf", "application/pdf", 2048]
  );
  await pool.query(
    `INSERT INTO pdf_documents (media_id, title, page_count, document_status)
     VALUES ($1, $2, $3, 'ready')`,
    [media.rows[0].id, "My Document", 10]
  );
  const res = await request("GET", `/api/v1/media/${media.rows[0].id}/pdf`);
  assert.equal(res.status, 200);
  assert.equal(res.body.pdf.title, "My Document");
  assert.equal(res.body.pdf.pageCount, 10);
  assert.equal(res.body.pdf.documentStatus, "ready");
});

// ---------------------------------------------------------------------------
// POST /api/v1/media/:id/pdf — register PDF document
// ---------------------------------------------------------------------------

test("POST /api/v1/media/:id/pdf requires authentication", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("POST", "/api/v1/media/00000000-0000-0000-0000-000000000000/pdf", {
    body: { title: "Test" },
  });
  assert.equal(res.status, 401);
});

test("POST /api/v1/media/:id/pdf returns 404 for nonexistent media", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(ownerId);
  const res = await request("POST", "/api/v1/media/00000000-0000-0000-0000-000000000000/pdf", {
    sessionId, csrfToken,
    body: { title: "Test" },
  });
  assert.equal(res.status, 404);
});

test("POST /api/v1/media/:id/pdf returns 400 for non-PDF media", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(ownerId);
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'private')
     RETURNING id`,
    [ownerId, "image.png", "media/img-key.png", "image/png", 1024]
  );
  const res = await request("POST", `/api/v1/media/${media.rows[0].id}/pdf`, {
    sessionId, csrfToken,
    body: { title: "Test" },
  });
  assert.equal(res.status, 400);
});

test("POST /api/v1/media/:id/pdf returns 403 for non-owner non-admin", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const otherId = await createUser("other@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(otherId);
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'private')
     RETURNING id`,
    [ownerId, "document.pdf", "media/doc-key.pdf", "application/pdf", 1024]
  );
  const res = await request("POST", `/api/v1/media/${media.rows[0].id}/pdf`, {
    sessionId, csrfToken,
    body: { title: "Test" },
  });
  assert.equal(res.status, 403);
});

test("POST /api/v1/media/:id/pdf registers PDF document for owner", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(ownerId);
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'private')
     RETURNING id`,
    [ownerId, "document.pdf", "media/doc-key.pdf", "application/pdf", 1024]
  );
  const res = await request("POST", `/api/v1/media/${media.rows[0].id}/pdf`, {
    sessionId, csrfToken,
    body: { title: "My Document", pageCount: 5 },
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.status, "registered");
  assert.equal(res.body.pdf.title, "My Document");
  assert.equal(res.body.pdf.pageCount, 5);
});

test("POST /api/v1/media/:id/pdf rejects duplicate PDF registration", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(ownerId);
  const media = await pool.query(
    `INSERT INTO media (owner_id, original_filename, object_key, mime_type, file_size_bytes, visibility)
     VALUES ($1, $2, $3, $4, $5, 'private')
     RETURNING id`,
    [ownerId, "document.pdf", "media/doc-key.pdf", "application/pdf", 1024]
  );
  await pool.query(
    `INSERT INTO pdf_documents (media_id, title, page_count, document_status)
     VALUES ($1, $2, $3, 'ready')`,
    [media.rows[0].id, "Existing", 1]
  );
  const res = await request("POST", `/api/v1/media/${media.rows[0].id}/pdf`, {
    sessionId, csrfToken,
    body: { title: "Duplicate" },
  });
  assert.equal(res.status, 409);
});
