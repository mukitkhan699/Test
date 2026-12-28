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

test("reactivation UPDATE uses correctly numbered parameters ($1, $2)", async () => {
  const captured = [];
  const client = {
    query: async (sql, params = []) => {
      captured.push({ sql, params });
      if (sql.trim().startsWith("BEGIN")) return {};
      if (sql.trim().startsWith("COMMIT")) return {};
      if (sql.trim().startsWith("SELECT")) {
        return {
          rows: [
            {
              id: "sub-id-1",
              email: "old@example.test",
              subscription_status: "unsubscribed",
              verification_status: "unverified",
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 1 };
    },
    release: () => {},
  };
  const pool = { connect: async () => client };

  await newsletterService.subscribe(pool, { email: "old@example.test" });

  // Find the token UPDATE query (verification_token_hash = $1)
  const tokenUpdate = captured.find((c) =>
    c.sql.includes("verification_token_hash = $1")
  );
  assert.ok(tokenUpdate, "token UPDATE query was not executed");

  // $1 = tokenHash, $2 = subscriber.id. There must be no $3 reference.
  assert.equal(
    tokenUpdate.sql.includes("$3"),
    false,
    "UPDATE query must not reference unbound $3 parameter"
  );
  assert.equal(tokenUpdate.params.length, 2);
  assert.equal(tokenUpdate.params[1], "sub-id-1");
});
