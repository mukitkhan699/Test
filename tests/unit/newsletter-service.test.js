const test = require("node:test");
const assert = require("node:assert/strict");
const { randomToken, hashToken } = require("../../src/utils/crypto");
const newsletterService = require("../../src/services/newsletter-service");

test("newsletter service exports subscribe, unsubscribe, verifyEmail", () => {
  assert.equal(typeof newsletterService.subscribe, "function");
  assert.equal(typeof newsletterService.unsubscribe, "function");
  assert.equal(typeof newsletterService.verifyEmail, "function");
  assert.equal(typeof newsletterService.listSubscribers, "function");
  assert.equal(typeof newsletterService.updateSubscriberStatus, "function");
  assert.equal(typeof newsletterService.getSubscriberCount, "function");
});

test("normalizeEmail rejects invalid emails", async () => {
  await assert.rejects(
    newsletterService.subscribe(null, { email: "not-an-email" }),
    (error) => error.code === "INVALID_EMAIL" && error.status === 400
  );
});

test("unsubscribe requires email or token", async () => {
  await assert.rejects(
    newsletterService.unsubscribe(null, {}),
    (error) => error.code === "MISSING_IDENTIFIER" && error.status === 400
  );
});

test("updateSubscriberStatus rejects invalid status", async () => {
  await assert.rejects(
    newsletterService.updateSubscriberStatus(null, {
      subscriberId: "some-id",
      status: "invalid",
      actorId: "actor-id",
    }),
    (error) => error.code === "INVALID_STATUS" && error.status === 400
  );
});

test("hashToken produces deterministic SHA-256 hex output", () => {
  const token = "test-token-123";
  const hash = hashToken(token);
  assert.equal(hash.length, 64);
  assert.equal(/^[0-9a-f]+$/.test(hash), true);
  assert.equal(hashToken(token), hash);
});

test("randomToken produces unique base64url strings", () => {
  const a = randomToken(32);
  const b = randomToken(32);
  assert.equal(typeof a, "string");
  assert.equal(typeof b, "string");
  assert.notEqual(a, b);
  assert.equal(/^[A-Za-z0-9_-]+$/.test(a), true);
});
