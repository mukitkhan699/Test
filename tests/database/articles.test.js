const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { Pool } = require("pg");
const { migrateUp } = require("../../src/database/migrate");
const sessionService = require("../../src/services/session-service");
const articleRepository = require("../../src/repositories/article-repository");
const articleService = require("../../src/services/article-service");
const authorization = require("../../src/services/authorization-service");

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const pool = testDatabaseUrl ? new Pool({ connectionString: testDatabaseUrl }) : null;

// Authentication is enabled for these integration tests so session/CSRF
// enforcement can be exercised over HTTP.
process.env.AUTH_API_ENABLED = "true";

const createApp = testDatabaseUrl ? require("../../src/app") : null;
let server;
let baseUrl;

async function resetRows() {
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

function articleInput(overrides = {}) {
  return {
    title: "My Article",
    slug: "my-article",
    summary: "A summary",
    body: "Body content",
    category: "tech",
    tags: ["a", "b"],
    ...overrides,
  };
}

// Helper: draft -> submitted -> approved -> published, exercised through the
// service layer so each transition is validated.
async function createPublishedArticle(slug) {
  const authorId = await createUser(`pub-${slug}@example.test`, "contributor");
  const editorId = await createUser(`pub-edit-${slug}@example.test`, "editor");
  const article = await articleService.createArticle(pool, {
    auth: { user: { id: authorId, roles: ["contributor"] } },
    input: articleInput({ slug }),
  });
  await articleService.submitArticle(pool, {
    articleId: article.id,
    auth: { user: { id: authorId, roles: ["contributor"] } },
  });
  await articleService.approveArticle(pool, {
    articleId: article.id,
    auth: { user: { id: editorId, roles: ["editor"] } },
  });
  const published = await articleService.publishArticle(pool, {
    articleId: article.id,
    auth: { user: { id: editorId, roles: ["editor"] } },
  });
  return { article: published, authorId, editorId };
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
// Role and permission checks (service layer, real database)
// ---------------------------------------------------------------------------

test("contributor can create, editor cannot create, administrator can create", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("c@example.test", "contributor");
  const editorId = await createUser("e@example.test", "editor");
  const adminId = await createUser("a@example.test", "administrator");

  const contributor = { user: { id: contributorId, roles: ["contributor"] } };
  const editor = { user: { id: editorId, roles: ["editor"] } };
  const administrator = { user: { id: adminId, roles: ["administrator"] } };

  await assert.rejects(
    articleService.createArticle(pool, { auth: editor, input: articleInput({ slug: "editor-article" }) }),
    (error) => error.status === 403 && error.code === "FORBIDDEN"
  );

  const created = await articleService.createArticle(pool, {
    auth: contributor, input: articleInput({ slug: "c-article" }),
  });
  assert.equal(created.status, "draft");
  assert.equal(created.author_id, contributorId);

  const adminCreated = await articleService.createArticle(pool, {
    auth: administrator, input: articleInput({ slug: "a-article" }),
  });
  assert.equal(adminCreated.status, "draft");
});

test("revision number one is created on article creation", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("rev@example.test", "contributor");
  const article = await articleService.createArticle(pool, {
    auth: { user: { id: contributorId, roles: ["contributor"] } },
    input: articleInput({ slug: "rev-article" }),
  });
  const revisions = await articleService.listRevisions(pool, article.id);
  assert.equal(revisions.revisions.length, 1);
  assert.equal(revisions.revisions[0].revision_number, 1);
  assert.equal(revisions.revisions[0].revision_author_id, contributorId);
  assert.equal(revisions.revisions[0].title, "My Article");
});

// ---------------------------------------------------------------------------
// HTTP: authentication and CSRF enforcement
// ---------------------------------------------------------------------------

test("mutation endpoints require an authenticated session", { skip: !pool }, async () => {
  await resetRows();
  const res = await request("POST", "/api/v1/articles", { body: articleInput({ slug: "no-auth" }) });
  assert.equal(res.status, 401);
});

test("mutation endpoints require a valid CSRF token", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("csrf@example.test", "contributor");
  const { sessionId } = await createSession(contributorId);
  const res = await request("POST", "/api/v1/articles", {
    sessionId, body: articleInput({ slug: "no-csrf" }),
  });
  assert.equal(res.status, 403);

  const res2 = await request("POST", "/api/v1/articles", {
    sessionId, csrfToken: "wrong-token", body: articleInput({ slug: "bad-csrf" }),
  });
  assert.equal(res2.status, 403);
});

test("invalid CSRF token is rejected on every mutating endpoint", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("csrf-all@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(contributorId);
  const article = await articleService.createArticle(pool, {
    auth: { user: { id: contributorId, roles: ["contributor"] } },
    input: articleInput({ slug: "csrf-article" }),
  });

  const endpoints = [
    ["PATCH", `/api/v1/articles/${article.id}`],
    ["POST", `/api/v1/articles/${article.id}/submit`],
    ["POST", `/api/v1/articles/${article.id}/archive`],
  ];
  for (const [method, path] of endpoints) {
    const res = await request(method, path, { sessionId, csrfToken: "wrong" });
    assert.equal(res.status, 403, `${method} ${path} should require CSRF`);
  }
});

// ---------------------------------------------------------------------------
// HTTP: contributor workflow
// ---------------------------------------------------------------------------

test("contributor creates and edits their own draft", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("owner@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(contributorId);

  const created = await request("POST", "/api/v1/articles", {
    sessionId, csrfToken, body: articleInput({ slug: "owner-draft" }),
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.article.status, "draft");
  assert.equal(created.body.article.authorId, contributorId);
  const etag = created.body.article.updatedAt;

  const updated = await request("PATCH", `/api/v1/articles/${created.body.article.id}`, {
    sessionId, csrfToken,
    headers: { "if-match": etag },
    body: { body: "Updated body content" },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.article.body, "Updated body content");
  assert.notEqual(updated.body.article.updatedAt, etag);

  const revisions = await articleService.listRevisions(pool, created.body.article.id);
  assert.equal(revisions.revisions.length, 2);
  assert.equal(revisions.revisions[0].revision_number, 2);
});

test("contributor cannot edit another contributor's draft", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("owner2@example.test", "contributor");
  const otherId = await createUser("other2@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(otherId);

  const article = await articleService.createArticle(pool, {
    auth: { user: { id: ownerId, roles: ["contributor"] } },
    input: articleInput({ slug: "owned-draft" }),
  });

  const res = await request("PATCH", `/api/v1/articles/${article.id}`, {
    sessionId, csrfToken,
    headers: { "if-match": article.updated_at.toISOString() },
    body: { body: "tamper" },
  });
  assert.equal(res.status, 403);
});

test("contributor submits their own draft (draft -> submitted)", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("submit@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(contributorId);

  const article = await articleService.createArticle(pool, {
    auth: { user: { id: contributorId, roles: ["contributor"] } },
    input: articleInput({ slug: "submit-article" }),
  });

  const res = await request("POST", `/api/v1/articles/${article.id}/submit`, {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.article.status, "submitted");

  const events = await pool.query(
    "SELECT event_type, acting_user_id, metadata FROM article_workflow_events WHERE article_id = $1",
    [article.id]
  );
  assert.equal(events.rows[0].event_type, "submitted");
  assert.equal(String(events.rows[0].acting_user_id), contributorId);
});

test("contributor cannot submit an already submitted article", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("resubmit@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(contributorId);

  const article = await articleService.createArticle(pool, {
    auth: { user: { id: contributorId, roles: ["contributor"] } },
    input: articleInput({ slug: "resubmit-article" }),
  });
  await articleService.submitArticle(pool, {
    articleId: article.id,
    auth: { user: { id: contributorId, roles: ["contributor"] } },
  });

  const res = await request("POST", `/api/v1/articles/${article.id}/submit`, {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 409);
});

test("contributor cannot publish or approve", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("cant-pub@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(contributorId);

  const article = await articleService.createArticle(pool, {
    auth: { user: { id: contributorId, roles: ["contributor"] } },
    input: articleInput({ slug: "cant-pub-article" }),
  });

  const publish = await request("POST", `/api/v1/articles/${article.id}/publish`, {
    sessionId, csrfToken,
  });
  assert.equal(publish.status, 403);

  const approve = await request("POST", `/api/v1/articles/${article.id}/approve`, {
    sessionId, csrfToken,
  });
  assert.equal(approve.status, 403);
});

// ---------------------------------------------------------------------------
// HTTP: editor workflow
// ---------------------------------------------------------------------------

test("editor requests changes with feedback (submitted -> changes_requested)", { skip: !pool }, async () => {
  await resetRows();
  const authorId = await createUser("ed-author@example.test", "contributor");
  const editorId = await createUser("ed-editor@example.test", "editor");
  const { sessionId, csrfToken } = await createSession(editorId);

  const article = await articleService.createArticle(pool, {
    auth: { user: { id: authorId, roles: ["contributor"] } },
    input: articleInput({ slug: "ed-article" }),
  });
  await articleService.submitArticle(pool, {
    articleId: article.id,
    auth: { user: { id: authorId, roles: ["contributor"] } },
  });

  const res = await request("POST", `/api/v1/articles/${article.id}/request-changes`, {
    sessionId, csrfToken,
    body: { comment: "Needs more detail in section two." },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.article.status, "changes_requested");

  const events = await pool.query(
    "SELECT event_type, comment FROM article_workflow_events WHERE article_id = $1 ORDER BY created_at DESC LIMIT 1",
    [article.id]
  );
  assert.equal(events.rows[0].event_type, "changes_requested");
  assert.equal(events.rows[0].comment, "Needs more detail in section two.");
});

test("editor cannot approve their own submission (self-approval prevention)", { skip: !pool }, async () => {
  await resetRows();
  const editorId = await createUser("self-approve@example.test", "editor");
  const { sessionId, csrfToken } = await createSession(editorId);

  // An editor is also treated as an author for ownership purposes via the article
  // they create directly; here we make the editor the author.
  const article = await pool.query(
    `INSERT INTO articles (title, slug, body, author_id, status)
     VALUES ($1, $2, $3, $4, 'submitted')
     RETURNING id`,
    ["Editor Own", "editor-own", "Body", editorId]
  );

  const res = await request("POST", `/api/v1/articles/${article.rows[0].id}/approve`, {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, "Cannot approve your own submission");

  // The article must remain submitted.
  const still = await pool.query("SELECT status FROM articles WHERE id = $1", [article.rows[0].id]);
  assert.equal(still.rows[0].status, "submitted");
});

test("editor approves another contributor's submission (submitted -> approved)", { skip: !pool }, async () => {
  await resetRows();
  const authorId = await createUser("ap-author@example.test", "contributor");
  const editorId = await createUser("ap-editor@example.test", "editor");
  const { sessionId, csrfToken } = await createSession(editorId);

  const article = await articleService.createArticle(pool, {
    auth: { user: { id: authorId, roles: ["contributor"] } },
    input: articleInput({ slug: "ap-article" }),
  });
  await articleService.submitArticle(pool, {
    articleId: article.id,
    auth: { user: { id: authorId, roles: ["contributor"] } },
  });

  const res = await request("POST", `/api/v1/articles/${article.id}/approve`, {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.article.status, "approved");

  const events = await pool.query(
    "SELECT event_type FROM article_workflow_events WHERE article_id = $1 AND event_type = 'approved'",
    [article.id]
  );
  assert.equal(events.rowCount, 1);
});

test("editor publishes an approved article (approved -> published)", { skip: !pool }, async () => {
  await resetRows();
  const authorId = await createUser("pub-author@example.test", "contributor");
  const editorId = await createUser("pub-editor@example.test", "editor");
  const { sessionId, csrfToken } = await createSession(editorId);

  const article = await articleService.createArticle(pool, {
    auth: { user: { id: authorId, roles: ["contributor"] } },
    input: articleInput({ slug: "pub-article" }),
  });
  await articleService.submitArticle(pool, {
    articleId: article.id,
    auth: { user: { id: authorId, roles: ["contributor"] } },
  });
  await articleService.approveArticle(pool, {
    articleId: article.id,
    auth: { user: { id: editorId, roles: ["editor"] } },
  });

  const res = await request("POST", `/api/v1/articles/${article.id}/publish`, {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.article.status, "published");
  assert.ok(res.body.article.publishedAt);
});

test("editor cannot publish an article that is not approved", { skip: !pool }, async () => {
  await resetRows();
  const authorId = await createUser("nopub-author@example.test", "contributor");
  const editorId = await createUser("nopub-editor@example.test", "editor");
  const { sessionId, csrfToken } = await createSession(editorId);

  const article = await articleService.createArticle(pool, {
    auth: { user: { id: authorId, roles: ["contributor"] } },
    input: articleInput({ slug: "nopub-article" }),
  });
  await articleService.submitArticle(pool, {
    articleId: article.id,
    auth: { user: { id: authorId, roles: ["contributor"] } },
  });

  const res = await request("POST", `/api/v1/articles/${article.id}/publish`, {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 409);
});

test("editor archives a published article (published -> archived)", { skip: !pool }, async () => {
  await resetRows();
  const authorId = await createUser("arc-author@example.test", "contributor");
  const editorId = await createUser("arc-editor@example.test", "editor");
  const { sessionId, csrfToken } = await createSession(editorId);

  const article = await articleService.createArticle(pool, {
    auth: { user: { id: authorId, roles: ["contributor"] } },
    input: articleInput({ slug: "arc-article" }),
  });
  await articleService.submitArticle(pool, {
    articleId: article.id,
    auth: { user: { id: authorId, roles: ["contributor"] } },
  });
  await articleService.approveArticle(pool, {
    articleId: article.id,
    auth: { user: { id: editorId, roles: ["editor"] } },
  });
  await articleService.publishArticle(pool, {
    articleId: article.id,
    auth: { user: { id: editorId, roles: ["editor"] } },
  });

  const res = await request("POST", `/api/v1/articles/${article.id}/archive`, {
    sessionId, csrfToken,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.article.status, "archived");
  assert.ok(res.body.article.archivedAt);
  assert.equal(res.body.article.publishedAt, null);

  const events = await pool.query(
    "SELECT event_type FROM article_workflow_events WHERE article_id = $1 AND event_type = 'archived'",
    [article.id]
  );
  assert.equal(events.rowCount, 1);
});

// ---------------------------------------------------------------------------
// HTTP: reader / public visibility
// ---------------------------------------------------------------------------

test("published articles are publicly visible; unpublished are not", { skip: !pool }, async () => {
  await resetRows();
  const authorId = await createUser("vis-author@example.test", "contributor");
  const readerId = await createUser("vis-reader@example.test", "reader");

  const { article: published } = await createPublishedArticle("vis-published");
  const draft = await articleService.createArticle(pool, {
    auth: { user: { id: authorId, roles: ["contributor"] } },
    input: articleInput({ slug: "vis-draft" }),
  });

  // Public (no session) sees published.
  const publicList = await request("GET", "/api/v1/articles");
  assert.equal(publicList.status, 200);
  assert.equal(publicList.body.articles.find((a) => a.slug === "vis-published") !== undefined, true);
  assert.equal(publicList.body.articles.find((a) => a.slug === "vis-draft") !== undefined, false);

  // Public gets article by slug... by id for published.
  const publicGet = await request("GET", `/api/v1/articles/${published.id}`);
  assert.equal(publicGet.status, 200);

  // Public gets 404 for unpublished (does not leak existence).
  const unpublishedGet = await request("GET", `/api/v1/articles/${draft.id}`);
  assert.equal(unpublishedGet.status, 404);

  // Reader session also cannot see unpublished.
  const { sessionId } = await createSession(readerId);
  const readerGet = await request("GET", `/api/v1/articles/${draft.id}`, { sessionId });
  assert.equal(readerGet.status, 404);
});

test("contributor sees their own unpublished articles in the list", { skip: !pool }, async () => {
  await resetRows();
  const ownerId = await createUser("ownlist@example.test", "contributor");
  const otherId = await createUser("ownlist-other@example.test", "contributor");
  const { sessionId } = await createSession(ownerId);

  await articleService.createArticle(pool, {
    auth: { user: { id: ownerId, roles: ["contributor"] } },
    input: articleInput({ slug: "own-1" }),
  });
  await articleService.createArticle(pool, {
    auth: { user: { id: otherId, roles: ["contributor"] } },
    input: articleInput({ slug: "own-2" }),
  });

  const list = await request("GET", "/api/v1/articles", { sessionId });
  assert.equal(list.status, 200);
  const slugs = list.body.articles.map((a) => a.slug);
  assert.equal(slugs.includes("own-1"), true);
  assert.equal(slugs.includes("own-2"), false);
});

test("public visitor sees only published articles", { skip: !pool }, async () => {
  await resetRows();
  const authorId = await createUser("pub-list@example.test", "contributor");
  const editorId = await createUser("pub-list-edit@example.test", "editor");

  const published = await articleService.createArticle(pool, {
    auth: { user: { id: authorId, roles: ["contributor"] } },
    input: articleInput({ slug: "pub-list-published" }),
  });
  await articleService.submitArticle(pool, {
    articleId: published.id,
    auth: { user: { id: authorId }, roles: ["contributor"] },
  });
  await articleService.approveArticle(pool, {
    articleId: published.id,
    auth: { user: { id: editorId }, roles: ["editor"] },
  });
  await articleService.publishArticle(pool, {
    articleId: published.id,
    auth: { user: { id: editorId }, roles: ["editor"] },
  });

  await articleService.createArticle(pool, {
    auth: { user: { id: authorId, roles: ["contributor"] } },
    input: articleInput({ slug: "pub-list-draft" }),
  });

  // No session: public browsing, only published articles visible.
  const publicList = await request("GET", "/api/v1/articles");
  assert.equal(publicList.status, 200);
  const publicSlugs = publicList.body.articles.map((a) => a.slug);
  assert.equal(publicSlugs.includes("pub-list-published"), true);
  assert.equal(publicSlugs.includes("pub-list-draft"), false);
});

test("invalid session does not grant private article visibility", { skip: !pool }, async () => {
  await resetRows();
  const authorId = await createUser("invalid-session@example.test", "contributor");

  await articleService.createArticle(pool, {
    auth: { user: { id: authorId, roles: ["contributor"] } },
    input: articleInput({ slug: "invalid-session-draft" }),
  });

  // Invalid session cookie: should fall back to public browsing.
  const list = await request("GET", "/api/v1/articles", { sessionId: "invalid-session-id" });
  assert.equal(list.status, 200);
  const slugs = list.body.articles.map((a) => a.slug);
  assert.equal(slugs.includes("invalid-session-draft"), false);
});

test("editor and administrator see all articles regardless of publication state", { skip: !pool }, async () => {
  await resetRows();
  const authorId = await createUser("editor-list@example.test", "contributor");
  const editorId = await createUser("editor-list-edit@example.test", "editor");
  const adminId = await createUser("editor-list-admin@example.test", "administrator");

  const draft = await articleService.createArticle(pool, {
    auth: { user: { id: authorId, roles: ["contributor"] } },
    input: articleInput({ slug: "editor-list-draft" }),
  });

  // Editor session sees unpublished drafts.
  const { sessionId: editorSession } = await createSession(editorId);
  const editorList = await request("GET", "/api/v1/articles", { sessionId: editorSession });
  assert.equal(editorList.status, 200);
  const editorSlugs = editorList.body.articles.map((a) => a.slug);
  assert.equal(editorSlugs.includes("editor-list-draft"), true);

  // Administrator session sees unpublished drafts.
  const { sessionId: adminSession } = await createSession(adminId);
  const adminList = await request("GET", "/api/v1/articles", { sessionId: adminSession });
  assert.equal(adminList.status, 200);
  const adminSlugs = adminList.body.articles.map((a) => a.slug);
  assert.equal(adminSlugs.includes("editor-list-draft"), true);
});

// ---------------------------------------------------------------------------
// HTTP: revisions and workflow history access control
// ---------------------------------------------------------------------------

test("revisions and workflow history are visible to authorized roles", { skip: !pool }, async () => {
  await resetRows();
  const authorId = await createUser("hist-author@example.test", "contributor");
  const editorId = await createUser("hist-editor@example.test", "editor");
  const readerId = await createUser("hist-reader@example.test", "reader");

  const article = await articleService.createArticle(pool, {
    auth: { user: { id: authorId, roles: ["contributor"] } },
    input: articleInput({ slug: "hist-article" }),
  });
  await articleService.submitArticle(pool, {
    articleId: article.id,
    auth: { user: { id: authorId, roles: ["contributor"] } },
  });
  await articleService.requestChanges(pool, {
    articleId: article.id,
    auth: { user: { id: editorId, roles: ["editor"] } },
    comment: "Please revise.",
  });

  const { sessionId: editorSession } = await createSession(editorId);
  const hist = await request("GET", `/api/v1/articles/${article.id}/revisions`, { sessionId: editorSession });
  assert.equal(hist.status, 200);
  assert.ok(Array.isArray(hist.body.workflowEvents));
  assert.equal(hist.body.workflowEvents.find((e) => e.event_type === "submitted") !== undefined, true);
  assert.equal(hist.body.workflowEvents.find((e) => e.event_type === "changes_requested") !== undefined, true);
  assert.equal(hist.body.workflowEvents.find((e) => e.comment === "Please revise.") !== undefined, true);
});

test("revisions history requires authentication", { skip: !pool }, async () => {
  await resetRows();
  const authorId = await createUser("hist2@example.test", "contributor");
  const article = await articleService.createArticle(pool, {
    auth: { user: { id: authorId, roles: ["contributor"] } },
    input: articleInput({ slug: "hist2-article" }),
  });
  const res = await request("GET", `/api/v1/articles/${article.id}/revisions`);
  assert.equal(res.status, 401);
});

// ---------------------------------------------------------------------------
// Optimistic concurrency
// ---------------------------------------------------------------------------

test("concurrent update protection rejects stale If-Match", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("cc@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(contributorId);

  const created = await request("POST", "/api/v1/articles", {
    sessionId, csrfToken, body: articleInput({ slug: "cc-article" }),
  });
  const etag = created.body.article.updatedAt;

  const first = await request("PATCH", `/api/v1/articles/${created.body.article.id}`, {
    sessionId, csrfToken, headers: { "if-match": etag }, body: { title: "First update" },
  });
  assert.equal(first.status, 200);

  const second = await request("PATCH", `/api/v1/articles/${created.body.article.id}`, {
    sessionId, csrfToken, headers: { "if-match": etag }, body: { title: "Stale update" },
  });
  assert.equal(second.status, 409);
});

test("missing If-Match header is rejected", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("noetag@example.test", "contributor");
  const { sessionId, csrfToken } = await createSession(contributorId);

  const created = await request("POST", "/api/v1/articles", {
    sessionId, csrfToken, body: articleInput({ slug: "noetag-article" }),
  });

  const res = await request("PATCH", `/api/v1/articles/${created.body.article.id}`, {
    sessionId, csrfToken, body: { title: "no etag" },
  });
  assert.equal(res.status, 400);
});

test("concurrent edits serialize revision numbers without a 500", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("conc@example.test", "contributor");
  const article = await articleService.createArticle(pool, {
    auth: { user: { id: contributorId, roles: ["contributor"] } },
    input: articleInput({ slug: "conc-article" }),
  });

  const pool2 = new Pool({ connectionString: testDatabaseUrl });
  try {
    // Client A: lock the article, compute and insert revision #2, commit.
    const clientA = await pool2.connect();
    await clientA.query("BEGIN");
    await clientA.query("SELECT id FROM articles WHERE id = $1 FOR UPDATE", [
      article.id,
    ]);
    const revA = await articleRepository.getNextRevisionNumber(clientA, article.id);
    await articleRepository.insertRevision(clientA, {
      articleId: article.id,
      revisionNumber: revA,
      revisionAuthorId: contributorId,
      title: "Revision A",
      body: "Body A",
    });
    await clientA.query("UPDATE articles SET updated_at = now() WHERE id = $1", [
      article.id,
    ]);
    await clientA.query("COMMIT");
    clientA.release();

    // Client B: lock the article (serializes behind A), then compute its number.
    const clientB = await pool2.connect();
    await clientB.query("BEGIN");
    await clientB.query("SELECT id FROM articles WHERE id = $1 FOR UPDATE", [
      article.id,
    ]);
    const revB = await articleRepository.getNextRevisionNumber(clientB, article.id);
    // Serialization means B must see A's revision and take the next number.
    assert.equal(revB, revA + 1);
    await clientB.query("ROLLBACK");
    clientB.release();
  } finally {
    await pool2.end();
  }
});

// ---------------------------------------------------------------------------
// Transaction rollback: duplicate slug leaves no partial article
// ---------------------------------------------------------------------------

test("duplicate slug creation rolls back and leaves no partial record", { skip: !pool }, async () => {
  await resetRows();
  const contributorId = await createUser("tx@example.test", "contributor");
  const auth = { user: { id: contributorId, roles: ["contributor"] } };

  await articleService.createArticle(pool, { auth, input: articleInput({ slug: "tx-slug" }) });
  await assert.rejects(
    articleService.createArticle(pool, { auth, input: articleInput({ slug: "tx-slug" }) }),
    (error) => error.code === "SLUG_TAKEN" && error.status === 409
  );

  const count = await pool.query("SELECT COUNT(*)::int AS n FROM articles WHERE slug = $1", ["tx-slug"]);
  assert.equal(count.rows[0].n, 1);
  const revisions = await pool.query("SELECT COUNT(*)::int AS n FROM article_revisions");
  assert.equal(Number(revisions.rows[0].n), 1);
});

// ---------------------------------------------------------------------------
// Administrator full authority
// ---------------------------------------------------------------------------

test("administrator can edit any article regardless of author or status", { skip: !pool }, async () => {
  await resetRows();
  const authorId = await createUser("adm-author@example.test", "contributor");
  const adminId = await createUser("adm-admin@example.test", "administrator");
  const { sessionId, csrfToken } = await createSession(adminId);

  const { article } = await createPublishedArticle("adm-article");
  // Refresh the etag from the database row (publish updated it).
  const current = await pool.query("SELECT updated_at FROM articles WHERE id = $1", [article.id]);

  const res = await request("PATCH", `/api/v1/articles/${article.id}`, {
    sessionId, csrfToken,
    headers: { "if-match": current.rows[0].updated_at.toISOString() },
    body: { title: "Admin retitled" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.article.title, "Admin retitled");
});

// ---------------------------------------------------------------------------
// Pagination
// ---------------------------------------------------------------------------

test("list endpoint paginates results", { skip: !pool }, async () => {
  await resetRows();
  const authorId = await createUser("page@example.test", "contributor");
  const editorId = await createUser("page-edit@example.test", "editor");
  const authorAuth = { user: { id: authorId, roles: ["contributor"] } };
  const editorAuth = { user: { id: editorId, roles: ["editor"] } };

  for (let i = 0; i < 5; i++) {
    const article = await articleService.createArticle(pool, {
      auth: authorAuth, input: articleInput({ slug: `page-${i}`, title: `Page ${i}` }),
    });
    await articleService.submitArticle(pool, { articleId: article.id, auth: authorAuth });
    await articleService.approveArticle(pool, { articleId: article.id, auth: editorAuth });
    await articleService.publishArticle(pool, { articleId: article.id, auth: editorAuth });
  }

  const first = await request("GET", "/api/v1/articles?limit=2");
  assert.equal(first.status, 200);
  assert.equal(first.body.articles.length, 2);
  assert.equal(first.body.pagination.limit, 2);
  assert.equal(first.body.pagination.total, 5);

  const second = await request("GET", "/api/v1/articles?limit=2&offset=2");
  assert.equal(second.body.articles.length, 2);
  assert.equal(second.body.pagination.offset, 2);
});
