const test = require("node:test");
const assert = require("node:assert/strict");
const { hashPassword, verifyPassword, validatePasswordPolicy } = require("../../src/utils/password");
const { normalizeEmail, validateDisplayName } = require("../../src/utils/validation");

test("password policy rejects weak passwords", () => {
  assert.ok(validatePasswordPolicy("short"));
  assert.ok(validatePasswordPolicy("passwordpassword"));
});

test("password policy accepts a strong password", () => {
  assert.equal(validatePasswordPolicy("Correct-Horse9-Battery"), null);
});

test("Argon2id hash is verifiable and is never equal to plaintext", () => {
  const password = "Correct-Horse9-Battery";
  const hash = hashPassword(password);
  assert.match(hash, /^\$argon2id\$v=19\$/);
  assert.notEqual(hash, password);
  assert.equal(verifyPassword(password, hash), true);
  assert.equal(verifyPassword("Wrong-Password9!", hash), false);
});

test("email normalization and validation", () => {
  assert.equal(normalizeEmail("  Reader@Example.COM "), "reader@example.com");
  assert.equal(normalizeEmail("not-an-email"), null);
  assert.equal(normalizeEmail("reader@example.com' OR 1=1 --"), null);
});

test("display name validation rejects control characters", () => {
  assert.equal(validateDisplayName("Reader One"), null);
  assert.ok(validateDisplayName("A\nB"));
});
