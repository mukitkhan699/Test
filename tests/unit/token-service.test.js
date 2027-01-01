const test = require("node:test");
const assert = require("node:assert/strict");
const { randomToken, hashToken } = require("../../src/utils/crypto");
const tokenService = require("../../src/services/token-service");

const EMAIL_ENV_KEYS = [
  "NODE_ENV",
  "EMAIL_TRANSPORT_READY",
  "GMAIL_API_ENABLED",
  "GMAIL_CLIENT_ID",
  "GMAIL_CLIENT_SECRET",
  "GMAIL_REFRESH_TOKEN",
  "GMAIL_SENDER_ADDRESS",
  "GMAIL_HTTP_TIMEOUT_MS",
  "GMAIL_OAUTH_TIMEOUT_MS",
  "GMAIL_SEND_TIMEOUT_MS",
];

function saveEnv() {
  return Object.fromEntries(
    EMAIL_ENV_KEYS.map((key) => [key, process.env[key]])
  );
}

function restoreEnv(saved) {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function clearEmailEnv() {
  for (const key of EMAIL_ENV_KEYS) {
    if (key !== "NODE_ENV") delete process.env[key];
  }
}

function configureProductionGmail() {
  process.env.NODE_ENV = "production";
  process.env.EMAIL_TRANSPORT_READY = "true";
  process.env.GMAIL_API_ENABLED = "true";
  process.env.GMAIL_CLIENT_ID = "test-client-id";
  process.env.GMAIL_CLIENT_SECRET = "test-client-secret";
  process.env.GMAIL_REFRESH_TOKEN = "test-refresh-token";
  process.env.GMAIL_SENDER_ADDRESS = "sender@example.com";
}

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
  const saved = saveEnv();
  try {
    clearEmailEnv();
    process.env.NODE_ENV = "development";
    assert.equal(tokenService.isEmailTransportReady(), true);
    process.env.NODE_ENV = "test";
    assert.equal(tokenService.isEmailTransportReady(), true);
  } finally {
    restoreEnv(saved);
  }
});

test("isEmailTransportReady returns false in production without EMAIL_TRANSPORT_READY", () => {
  const saved = saveEnv();
  try {
    clearEmailEnv();
    process.env.NODE_ENV = "production";
    assert.equal(tokenService.isEmailTransportReady(), false);
  } finally {
    restoreEnv(saved);
  }
});

test("isEmailTransportReady requires GMAIL_API_ENABLED and valid Gmail config", () => {
  const saved = saveEnv();
  try {
    clearEmailEnv();
    process.env.NODE_ENV = "production";
    process.env.EMAIL_TRANSPORT_READY = "true";
    process.env.GMAIL_API_ENABLED = "false";
    assert.equal(tokenService.isEmailTransportReady(), false);

    process.env.GMAIL_API_ENABLED = "true";
    assert.equal(tokenService.isEmailTransportReady(), false, "missing credentials must not be ready");

    process.env.GMAIL_CLIENT_ID = "test-client-id";
    process.env.GMAIL_CLIENT_SECRET = "test-client-secret";
    process.env.GMAIL_REFRESH_TOKEN = "test-refresh-token";
    assert.equal(tokenService.isEmailTransportReady(), false, "missing sender must not be ready");

    process.env.GMAIL_SENDER_ADDRESS = "not-an-email";
    assert.equal(tokenService.isEmailTransportReady(), false);

    process.env.GMAIL_SENDER_ADDRESS = "sender@example.com";
    assert.equal(tokenService.isEmailTransportReady(), true);
  } finally {
    restoreEnv(saved);
  }
});

test("isEmailTransportReady returns true in production with complete config", () => {
  const saved = saveEnv();
  try {
    clearEmailEnv();
    configureProductionGmail();
    assert.equal(tokenService.isEmailTransportReady(), true);
  } finally {
    restoreEnv(saved);
  }
});

test("sendToken never logs plaintext token in non-production", async () => {
  const saved = saveEnv();
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));
  try {
    clearEmailEnv();
    process.env.NODE_ENV = "development";
    const secretToken = "secret-reset-token-abc123";
    const result = await tokenService.sendToken(
      "user@example.test",
      secretToken,
      "password-reset"
    );

    assert.equal(result, undefined);
    assert.equal(logs.length, 1);
    assert.ok(logs[0].includes("user@example.test"));
    assert.ok(logs[0].includes("password-reset"));
    assert.equal(logs[0].includes(secretToken), false);
    assert.equal(logs.join(" ").includes(secretToken), false);
  } finally {
    console.log = originalLog;
    restoreEnv(saved);
  }
});

test("sendToken throws EMAIL_NOT_CONFIGURED in production without transport", async () => {
  const saved = saveEnv();
  try {
    clearEmailEnv();
    process.env.NODE_ENV = "production";
    await assert.rejects(
      tokenService.sendToken("user@example.test", "abc123token", "password-reset"),
      (error) => error.code === "EMAIL_NOT_CONFIGURED" && error.status === 503
    );
  } finally {
    restoreEnv(saved);
  }
});

test("sendToken throws EMAIL_NOT_CONFIGURED when Gmail is disabled despite readiness flag", async () => {
  const saved = saveEnv();
  try {
    clearEmailEnv();
    configureProductionGmail();
    process.env.GMAIL_API_ENABLED = "false";
    await assert.rejects(
      tokenService.sendToken("user@example.test", "abc123token", "verify-email"),
      (error) => error.code === "EMAIL_NOT_CONFIGURED" && error.status === 503
    );
  } finally {
    restoreEnv(saved);
  }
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
