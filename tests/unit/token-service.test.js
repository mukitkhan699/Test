const test = require("node:test");
const assert = require("node:assert/strict");
const { randomToken, hashToken } = require("../../src/utils/crypto");
const tokenService = require("../../src/services/token-service");

test("token service exports createToken, consumeToken, revokeToken", () => {
  assert.equal(typeof tokenService.createToken, "function");
  assert.equal(typeof tokenService.consumeToken, "function");
  assert.equal(typeof tokenService.revokeToken, "function");
  assert.equal(typeof tokenService.sendToken, "function");
  assert.equal(typeof tokenService.isEmailTransportReady, "function");
  assert.equal(typeof tokenService.cleanupExpiredTokens, "function");
});

test("randomToken produces unique base64url strings", () => {
  const a = randomToken(32);
  const b = randomToken(32);
  assert.equal(typeof a, "string");
  assert.equal(typeof b, "string");
  assert.notEqual(a, b);
  assert.equal(/^[A-Za-z0-9_-]+$/.test(a), true);
  assert.equal(/^[A-Za-z0-9_-]+$/.test(b), true);
});

test("hashToken produces deterministic SHA-256 hex output", () => {
  const token = "test-token-123";
  const hash = hashToken(token);
  assert.equal(hash.length, 64);
  assert.equal(/^[0-9a-f]+$/.test(hash), true);
  assert.equal(hashToken(token), hash);
});

test("isEmailTransportReady returns true in non-production", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalReady = process.env.EMAIL_TRANSPORT_READY;
  delete process.env.EMAIL_TRANSPORT_READY;
  process.env.NODE_ENV = "development";
  assert.equal(tokenService.isEmailTransportReady(), true);
  process.env.NODE_ENV = "test";
  assert.equal(tokenService.isEmailTransportReady(), true);
  process.env.NODE_ENV = originalNodeEnv;
  process.env.EMAIL_TRANSPORT_READY = originalReady;
});

test("isEmailTransportReady returns false in production without EMAIL_TRANSPORT_READY", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalReady = process.env.EMAIL_TRANSPORT_READY;
  delete process.env.EMAIL_TRANSPORT_READY;
  process.env.NODE_ENV = "production";
  assert.equal(tokenService.isEmailTransportReady(), false);
  process.env.NODE_ENV = originalNodeEnv;
  process.env.EMAIL_TRANSPORT_READY = originalReady;
});

test("isEmailTransportReady returns true in production with EMAIL_TRANSPORT_READY=true", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalReady = process.env.EMAIL_TRANSPORT_READY;
  process.env.NODE_ENV = "production";
  process.env.EMAIL_TRANSPORT_READY = "true";
  assert.equal(tokenService.isEmailTransportReady(), true);
  process.env.NODE_ENV = originalNodeEnv;
  process.env.EMAIL_TRANSPORT_READY = originalReady;
});

test("sendToken logs plaintext token in non-production", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const logs = [];
  const originalLog = console.log;
  console.log = (msg) => logs.push(msg);

  process.env.NODE_ENV = "development";
  tokenService.sendToken("user@example.test", "abc123token", "password-reset");

  assert.equal(logs.length, 1);
  assert.equal(logs[0], "[password-reset] token for user@example.test: abc123token");

  console.log = originalLog;
  process.env.NODE_ENV = originalNodeEnv;
});

test("sendToken throws EMAIL_NOT_CONFIGURED in production without transport", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalReady = process.env.EMAIL_TRANSPORT_READY;
  delete process.env.EMAIL_TRANSPORT_READY;
  process.env.NODE_ENV = "production";

  assert.rejects(
    tokenService.sendToken("user@example.test", "abc123token", "password-reset"),
    (error) => error.code === "EMAIL_NOT_CONFIGURED" && error.status === 503
  );

  process.env.NODE_ENV = originalNodeEnv;
  process.env.EMAIL_TRANSPORT_READY = originalReady;
});

test("createToken and consumeToken require valid table name", async () => {
  await assert.rejects(
    tokenService.createToken(null, { userId: "user-1", table: "invalid_table" }),
    (error) => error.code === "INVALID_TABLE"
  );
  await assert.rejects(
    tokenService.consumeToken(null, { token: "abc", table: "invalid_table" }),
    (error) => error.code === "INVALID_TABLE"
  );
});
