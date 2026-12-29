// ZUNARI Knowledge Hub — Unit tests for email delivery logging
//
// Tests that sendToken() logs delivery attempts to the
// email_delivery_logs table, both for successful and failed
// deliveries, in both development and production modes.

const test = require("node:test");
const assert = require("node:assert/strict");
const tokenService = require("../../src/services/token-service");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makePool(queries = []) {
  return {
    query: async (sql, params = []) => {
      queries.push({ sql, params });
      return { rows: [], rowCount: 1 };
    },
  };
}

function restoreEnv(env) {
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

// ---------------------------------------------------------------------------
// Successful delivery logging (development mode)
// ---------------------------------------------------------------------------

test("sendToken logs successful delivery in development", async () => {
  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    GMAIL_API_ENABLED: process.env.GMAIL_API_ENABLED,
  };
  process.env.NODE_ENV = "development";
  delete process.env.GMAIL_API_ENABLED;

  try {
    const queries = [];
    const pool = makePool(queries);

    await tokenService.sendToken("user@example.test", "tok123", "password-reset", pool);

    assert.equal(queries.length, 1);
    assert.ok(queries[0].sql.includes("INSERT INTO email_delivery_logs"));
    assert.equal(queries[0].params[1], "user@example.test");
    assert.equal(queries[0].params[2], "password-reset");
    assert.equal(queries[0].params[3], "sent");
    assert.equal(queries[0].params[4], null);
    assert.equal(queries[0].params[5], null);
    assert.equal(queries[0].params[6], "development");
  } finally {
    restoreEnv(savedEnv);
  }
});

test("sendToken logs successful verify-email delivery in development", async () => {
  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    GMAIL_API_ENABLED: process.env.GMAIL_API_ENABLED,
  };
  process.env.NODE_ENV = "development";
  delete process.env.GMAIL_API_ENABLED;

  try {
    const queries = [];
    const pool = makePool(queries);

    await tokenService.sendToken("user@example.test", "tok456", "verify-email", pool);

    assert.equal(queries.length, 1);
    assert.equal(queries[0].params[2], "verify-email");
    assert.equal(queries[0].params[3], "sent");
  } finally {
    restoreEnv(savedEnv);
  }
});

// ---------------------------------------------------------------------------
// sendToken without pool (no logging, no error)
// ---------------------------------------------------------------------------

test("sendToken works without pool (no logging)", async () => {
  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
  };
  process.env.NODE_ENV = "development";

  try {
    // Should not throw even without a pool.
    await tokenService.sendToken("user@example.test", "tok123", "password-reset");
  } finally {
    restoreEnv(savedEnv);
  }
});

// ---------------------------------------------------------------------------
// Production mode: EMAIL_NOT_CONFIGURED (transport not ready)
// ---------------------------------------------------------------------------

test("sendToken throws EMAIL_NOT_CONFIGURED in production when transport not ready", async () => {
  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    EMAIL_TRANSPORT_READY: process.env.EMAIL_TRANSPORT_READY,
    GMAIL_API_ENABLED: process.env.GMAIL_API_ENABLED,
  };
  process.env.NODE_ENV = "production";
  delete process.env.EMAIL_TRANSPORT_READY;
  delete process.env.GMAIL_API_ENABLED;

  try {
    const queries = [];
    const pool = makePool(queries);

    await assert.rejects(
      tokenService.sendToken("user@example.test", "tok123", "password-reset", pool),
      (err) => err.code === "EMAIL_NOT_CONFIGURED" && err.status === 503
    );

    // No delivery was attempted, so nothing is logged.
    assert.equal(queries.length, 0);
  } finally {
    restoreEnv(savedEnv);
  }
});

// ---------------------------------------------------------------------------
// getCsrfToken helper
// ---------------------------------------------------------------------------

test("sendToken returns undefined in development mode (no return value)", async () => {
  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    GMAIL_API_ENABLED: process.env.GMAIL_API_ENABLED,
  };
  process.env.NODE_ENV = "development";
  delete process.env.GMAIL_API_ENABLED;

  try {
    const queries = [];
    const pool = makePool(queries);

    const result = await tokenService.sendToken("user@example.test", "tok123", "password-reset", pool);

    assert.equal(result, undefined);
    assert.equal(queries.length, 1);
    assert.equal(queries[0].params[3], "sent");
  } finally {
    restoreEnv(savedEnv);
  }
});
