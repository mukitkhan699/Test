const test = require("node:test");
const assert = require("node:assert/strict");
const articleService = require("../../src/services/article-service");
const authorization = require("../../src/services/authorization-service");

test("article service exposes the Phase D article states", () => {
  assert.deepEqual(articleService.ARTICLE_STATES, [
    "draft", "submitted", "changes_requested", "approved", "published", "archived",
  ]);
});

test("valid workflow transitions are allowed", () => {
  assert.equal(articleService.canTransition("draft", "submitted"), true);
  assert.equal(articleService.canTransition("submitted", "changes_requested"), true);
  assert.equal(articleService.canTransition("submitted", "approved"), true);
  assert.equal(articleService.canTransition("changes_requested", "submitted"), true);
  assert.equal(articleService.canTransition("changes_requested", "draft"), true);
  assert.equal(articleService.canTransition("approved", "published"), true);
  assert.equal(articleService.canTransition("published", "archived"), true);
});

test("invalid workflow transitions are rejected", () => {
  assert.equal(articleService.canTransition("submitted", "published"), false);
  assert.equal(articleService.canTransition("draft", "approved"), false);
  assert.equal(articleService.canTransition("draft", "published"), false);
  assert.equal(articleService.canTransition("approved", "submitted"), false);
  assert.equal(articleService.canTransition("published", "submitted"), false);
  assert.equal(articleService.canTransition("archived", "draft"), false);
  assert.equal(articleService.canTransition(undefined, "submitted"), false);
  assert.equal(articleService.canTransition("draft", undefined), false);
});

test("isValidState recognizes the six states and rejects others", () => {
  for (const state of articleService.ARTICLE_STATES) {
    assert.equal(articleService.isValidState(state), true);
  }
  assert.equal(articleService.isValidState("pending_review"), false);
  assert.equal(articleService.isValidState("rejected"), false);
  assert.equal(articleService.isValidState(null), false);
});

test("contributor permissions: create, edit own, submit own, no approve/publish", () => {
  assert.equal(authorization.hasPermission(["contributor"], "articles.create"), true);
  assert.equal(authorization.hasPermission(["contributor"], "articles.edit_own"), true);
  assert.equal(authorization.hasPermission(["contributor"], "articles.submit_own"), true);
  assert.equal(authorization.hasPermission(["contributor"], "articles.view_own"), true);
  assert.equal(authorization.hasPermission(["contributor"], "articles.approve"), false);
  assert.equal(authorization.hasPermission(["contributor"], "articles.publish"), false);
});

test("editor permissions: review, request changes, approve, publish, archive, no create", () => {
  assert.equal(authorization.hasPermission(["editor"], "articles.view_submitted"), true);
  assert.equal(authorization.hasPermission(["editor"], "articles.review"), true);
  assert.equal(authorization.hasPermission(["editor"], "articles.request_changes"), true);
  assert.equal(authorization.hasPermission(["editor"], "articles.approve"), true);
  assert.equal(authorization.hasPermission(["editor"], "articles.publish"), true);
  assert.equal(authorization.hasPermission(["editor"], "articles.archive"), true);
  assert.equal(authorization.hasPermission(["editor"], "articles.create"), false);
});

test("administrator has article manage/create/approve/publish/archive permissions", () => {
  for (const permission of ["articles.manage", "articles.create", "articles.approve", "articles.publish", "articles.archive"]) {
    assert.equal(authorization.hasPermission(["administrator"], permission), true);
  }
  // Administrators also bypass ownership/state checks via role authority.
  const draft = { id: "a-1", author_id: "other-user", status: "draft" };
  assert.equal(
    authorization.canAccessArticle("admin-user", ["administrator"], "edit", draft),
    true
  );
  assert.equal(
    authorization.canAccessArticle("admin-user", ["administrator"], "publish", draft),
    true
  );
});

test("reader has no article management permissions", () => {
  assert.equal(authorization.hasPermission(["reader"], "articles.create"), false);
  assert.equal(authorization.hasPermission(["reader"], "articles.review"), false);
  assert.equal(authorization.hasPermission(["reader"], "articles.approve"), false);
  assert.equal(authorization.hasPermission(["reader"], "articles.publish"), false);
});

test("canAccessArticle enforces submitted-state visibility and ownership", async () => {
  const contributorId = "user-1";
  const otherId = "user-2";

  const draft = { id: "a-1", author_id: contributorId, status: "draft" };
  const submitted = { id: "a-2", author_id: contributorId, status: "submitted" };
  const changesRequested = { id: "a-3", author_id: contributorId, status: "changes_requested" };
  const approved = { id: "a-4", author_id: contributorId, status: "approved" };
  const published = { id: "a-5", author_id: contributorId, status: "published" };

  // Contributor can edit own draft and changes-requested.
  assert.equal(
    await authorization.canAccessArticle(contributorId, ["contributor"], "edit", draft),
    true
  );
  assert.equal(
    await authorization.canAccessArticle(contributorId, ["contributor"], "edit", changesRequested),
    true
  );
  // Contributor cannot edit submitted/approved/published.
  assert.equal(
    await authorization.canAccessArticle(contributorId, ["contributor"], "edit", submitted),
    false
  );
  assert.equal(
    await authorization.canAccessArticle(contributorId, ["contributor"], "edit", approved),
    false
  );
  assert.equal(
    await authorization.canAccessArticle(contributorId, ["contributor"], "edit", published),
    false
  );
  // Contributor cannot edit another contributor's draft.
  assert.equal(
    await authorization.canAccessArticle(otherId, ["contributor"], "edit", draft),
    false
  );
  // Contributor cannot publish.
  assert.equal(
    await authorization.canAccessArticle(contributorId, ["contributor"], "publish", draft),
    false
  );
  // Administrator can do anything.
  assert.equal(
    await authorization.canAccessArticle(otherId, ["administrator"], "edit", draft),
    true
  );
  assert.equal(
    await authorization.canAccessArticle(otherId, ["administrator"], "publish", draft),
    true
  );
});

test("serializeArticle maps database columns to camelCase", () => {
  const article = {
    id: "a-1", title: "T", slug: "t", summary: "S", body: "B", author_id: "u-1",
    category: "c", tags: ["a"], cover_media_id: null, seo_title: null, seo_description: null,
    status: "draft", created_at: new Date(), updated_at: new Date(),
    published_at: null, archived_at: null,
  };
  const serialized = articleService.serializeArticle(article);
  assert.equal(serialized.authorId, "u-1");
  assert.equal(serialized.coverMediaId, null);
  assert.equal(serialized.seoTitle, null);
  assert.equal(serialized.seoDescription, null);
  assert.equal(serialized.status, "draft");
  assert.equal(serialized.tags[0], "a");
});

test("normalizeTags deduplicates and trims", () => {
  assert.deepEqual(articleService.normalizeTags(["a", "A", " a ", "", "a"]), ["a", "A"]);
});

test("validateSlug accepts valid slugs and rejects invalid ones", () => {
  assert.equal(articleService.validateSlug("my-article"), null);
  assert.equal(articleService.validateSlug("a"), null);
  assert.ok(articleService.validateSlug("My Article"));
  assert.ok(articleService.validateSlug(""));
  assert.ok(articleService.validateSlug("not_slug!"));
});
