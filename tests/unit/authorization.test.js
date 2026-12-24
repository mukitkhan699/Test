const test = require("node:test");
const assert = require("node:assert/strict");
const authorization = require("../../src/services/authorization-service");

test("administrator receives full centralized permissions", () => {
  assert.equal(authorization.hasPermission(["administrator"], "roles.manage"), true);
  assert.equal(authorization.hasPermission(["administrator"], "audit.read"), true);
});

test("editor receives editorial permissions without role management", () => {
  assert.equal(authorization.hasPermission(["editor"], "articles.approve"), true);
  assert.equal(authorization.hasPermission(["editor"], "roles.manage"), false);
  assert.equal(authorization.hasPermission(["editor"], "settings.manage"), false);
});

test("contributor cannot publish or assign roles", () => {
  assert.equal(authorization.hasPermission(["contributor"], "articles.create"), true);
  assert.equal(authorization.hasPermission(["contributor"], "articles.publish"), false);
  assert.equal(authorization.hasPermission(["contributor"], "roles.manage"), false);
});

test("reader has only reader permissions", () => {
  assert.equal(authorization.hasPermission(["reader"], "profile.manage_own"), true);
  assert.equal(authorization.hasPermission(["reader"], "articles.review"), false);
  assert.equal(authorization.hasPermission(["reader"], "users.manage"), false);
});

test("unknown and duplicate roles are handled safely", () => {
  assert.deepEqual(authorization.normalizeRoles(["reader", "reader", "unknown"]), ["reader", "unknown"]);
  assert.equal(authorization.hasPermission(["unknown"], "users.manage"), false);
});

test("multiple role handling combines permissions", () => {
  assert.equal(authorization.hasPermission(["reader", "editor"], "articles.review"), true);
  assert.equal(authorization.hasPermission(["contributor", "editor"], "roles.manage"), false);
});

test("article ownership helper enforces contributor boundaries", () => {
  const ownDraft = {
    id: "article-1",
    author_id: "user-1",
    status: "draft",
  };
  assert.equal(
    authorization.canAccessArticle("user-1", ["contributor"], "edit", ownDraft),
    true
  );
  assert.equal(
    authorization.canAccessArticle("user-2", ["contributor"], "edit", ownDraft),
    false
  );
  assert.equal(
    authorization.canAccessArticle("user-1", ["contributor"], "publish", ownDraft),
    false
  );
  ownDraft.status = "published";
  assert.equal(
    authorization.canAccessArticle("user-1", ["contributor"], "edit", ownDraft),
    false
  );
});
