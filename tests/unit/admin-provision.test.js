const test = require("node:test");
const assert = require("node:assert/strict");
const { hashToken } = require("../../src/utils/crypto");
const { validatePasswordPolicy } = require("../../src/utils/password");
const provisionService = require("../../src/services/admin-provision-service");

test("admin provision service exports provisionAdministrator", () => {
  assert.equal(typeof provisionService.provisionAdministrator, "function");
  assert.equal(typeof provisionService.isProvisioningEnabled, "function");
  assert.equal(typeof provisionService.isProvisionTokenValid, "function");
  assert.equal(typeof provisionService.isAdministratorExists, "function");
});

test("isProvisioningEnabled returns false when AUTH_API_ENABLED is not true", () => {
  const originalAuth = process.env.AUTH_API_ENABLED;
  const originalToken = process.env.ADMIN_PROVISION_TOKEN;
  delete process.env.ADMIN_PROVISION_TOKEN;
  process.env.AUTH_API_ENABLED = "false";
  assert.equal(provisionService.isProvisioningEnabled(), false);
  process.env.AUTH_API_ENABLED = originalAuth;
  process.env.ADMIN_PROVISION_TOKEN = originalToken;
});

test("isProvisionTokenValid returns false for invalid token", () => {
  const originalToken = process.env.ADMIN_PROVISION_TOKEN;
  delete process.env.ADMIN_PROVISION_TOKEN;
  assert.equal(provisionService.isProvisionTokenValid("anytoken"), false);
  process.env.ADMIN_PROVISION_TOKEN = originalToken;
});

test("isProvisionTokenValid returns true for valid token", () => {
  const originalToken = process.env.ADMIN_PROVISION_TOKEN;
  const token = "test-provision-token-123";
  process.env.ADMIN_PROVISION_TOKEN = token;
  const hash = hashToken(token);
  process.env.ADMIN_PROVISION_TOKEN = hash;
  assert.equal(provisionService.isProvisionTokenValid(token), true);
  process.env.ADMIN_PROVISION_TOKEN = originalToken;
});

test("isProvisionTokenValid returns false for wrong token", () => {
  const originalToken = process.env.ADMIN_PROVISION_TOKEN;
  const token = "test-provision-token-123";
  process.env.ADMIN_PROVISION_TOKEN = hashToken(token);
  assert.equal(provisionService.isProvisionTokenValid("wrong-token"), false);
  process.env.ADMIN_PROVISION_TOKEN = originalToken;
});

test("provisionAdministrator rejects when AUTH_API_ENABLED is false", async () => {
  const originalAuth = process.env.AUTH_API_ENABLED;
  const originalToken = process.env.ADMIN_PROVISION_TOKEN;
  delete process.env.ADMIN_PROVISION_TOKEN;
  process.env.AUTH_API_ENABLED = "false";

  let caughtError = null;
  try {
    await provisionService.provisionAdministrator(null, {
      provisionToken: "token",
      email: "test@example.test",
      displayName: "Admin",
      password: "Correct-Horse9-Battery",
    });
  } catch (error) {
    caughtError = error;
  } finally {
    process.env.AUTH_API_ENABLED = originalAuth;
    process.env.ADMIN_PROVISION_TOKEN = originalToken;
  }

  assert.ok(caughtError, "Expected an error to be thrown");
  assert.equal(caughtError.code, "AUTH_DISABLED");
  assert.equal(caughtError.status, 403);
});

test("provisionAdministrator rejects invalid token", async () => {
  const originalToken = process.env.ADMIN_PROVISION_TOKEN;
  const originalAuth = process.env.AUTH_API_ENABLED;
  process.env.ADMIN_PROVISION_TOKEN = hashToken("real-token");
  process.env.AUTH_API_ENABLED = "true";

  let caughtError = null;
  try {
    await provisionService.provisionAdministrator(null, {
      provisionToken: "wrong-token",
      email: "test@example.test",
      displayName: "Admin",
      password: "Correct-Horse9-Battery",
    });
  } catch (error) {
    caughtError = error;
  } finally {
    process.env.ADMIN_PROVISION_TOKEN = originalToken;
    process.env.AUTH_API_ENABLED = originalAuth;
  }

  assert.ok(caughtError, "Expected an error to be thrown");
  assert.equal(caughtError.code, "INVALID_PROVISION_TOKEN");
  assert.equal(caughtError.status, 403);
});

test("validatePasswordPolicy rejects weak passwords", () => {
  const passwordError = validatePasswordPolicy("weak");
  assert.ok(passwordError, "Expected a validation error for weak password");
});
