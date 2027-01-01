// ZUNARI Knowledge Hub — Unit tests for email delivery logging
//
// Tests sendToken() delivery logging in development and production using
// mocked Gmail network responses. No real emails are sent and no secrets
// are printed.

const test = require("node:test");
const assert = require("node:assert/strict");
const tokenService = require("../../src/services/token-service");

const ENV_KEYS = [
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

function makePool(queries = [], { failQueries = false } = {}) {
  return {
    query: async (sql, params = []) => {
      if (failQueries) throw new Error("log database unavailable");
      queries.push({ sql, params });
      return { rows: [], rowCount: 1 };
    },
  };
}

function saveEnv() {
  return Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
}

function restoreEnv(saved) {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function clearEmailEnv() {
  for (const key of ENV_KEYS) {
    if (key !== "NODE_ENV") delete process.env[key];
  }
}

function configureProduction(clientId = "test-client-id") {
  process.env.NODE_ENV = "production";
  process.env.EMAIL_TRANSPORT_READY = "true";
  process.env.GMAIL_API_ENABLED = "true";
  process.env.GMAIL_CLIENT_ID = clientId;
  process.env.GMAIL_CLIENT_SECRET = "test-client-secret";
  process.env.GMAIL_REFRESH_TOKEN = "test-refresh-token";
  process.env.GMAIL_SENDER_ADDRESS = "sender@example.com";
}

function mockFetchQueue(responses) {
  let index = 0;
  global.fetch = async () => {
    if (index >= responses.length) {
      throw new Error("unexpected extra fetch call");
    }
    return responses[index++];
  };
}

function mockResponse(status, body = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

async function withMockedFetch(responses, fn) {
  const originalFetch = global.fetch;
  try {
    mockFetchQueue(responses);
    return await fn();
  } finally {
    global.fetch = originalFetch;
  }
}

test("sendToken logs successful delivery in development without token", async () => {
  const saved = saveEnv();
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));
  try {
    clearEmailEnv();
    process.env.NODE_ENV = "development";
    const queries = [];
    const pool = makePool(queries);
    const plainToken = "dev-secret-reset-token";

    await tokenService.sendToken(
      "user@example.test",
      plainToken,
      "password-reset",
      pool,
      { userId: "user-1" }
    );

    assert.equal(queries.length, 1);
    assert.ok(queries[0].sql.includes("INSERT INTO email_delivery_logs"));
    assert.equal(queries[0].params[0], "user-1");
    assert.equal(queries[0].params[1], "user@example.test");
    assert.equal(queries[0].params[2], "password-reset");
    assert.equal(queries[0].params[3], "sent");
    assert.equal(queries[0].params[4], null);
    assert.equal(queries[0].params[5], null);
    assert.equal(queries[0].params[6], "development");
    assert.equal(logs.join(" ").includes(plainToken), false);
  } finally {
    console.log = originalLog;
    restoreEnv(saved);
  }
});

test("sendToken logs successful verify-email delivery in development", async () => {
  const saved = saveEnv();
  try {
    clearEmailEnv();
    process.env.NODE_ENV = "development";
    const queries = [];
    const pool = makePool(queries);

    await tokenService.sendToken("user@example.test", "tok456", "verify-email", pool);

    assert.equal(queries.length, 1);
    assert.equal(queries[0].params[2], "verify-email");
    assert.equal(queries[0].params[3], "sent");
  } finally {
    restoreEnv(saved);
  }
});

test("sendToken works without pool (no logging)", async () => {
  const saved = saveEnv();
  try {
    clearEmailEnv();
    process.env.NODE_ENV = "development";
    await tokenService.sendToken("user@example.test", "tok123", "password-reset");
  } finally {
    restoreEnv(saved);
  }
});

test("sendToken throws EMAIL_NOT_CONFIGURED in production when transport not ready", async () => {
  const saved = saveEnv();
  try {
    clearEmailEnv();
    process.env.NODE_ENV = "production";
    const queries = [];
    const pool = makePool(queries);
    await assert.rejects(
      tokenService.sendToken("user@example.test", "tok123", "password-reset", pool),
      (err) => err.code === "EMAIL_NOT_CONFIGURED" && err.status === 503
    );
    assert.equal(queries.length, 0);
  } finally {
    restoreEnv(saved);
  }
});

test("sendToken requires GMAIL_API_ENABLED and valid config in production", async () => {
  const saved = saveEnv();
  try {
    clearEmailEnv();
    configureProduction();
    process.env.GMAIL_API_ENABLED = "false";
    const queries = [];
    const pool = makePool(queries);
    await assert.rejects(
      tokenService.sendToken("user@example.test", "tok123", "password-reset", pool),
      (err) => err.code === "EMAIL_NOT_CONFIGURED" && err.status === 503
    );
    assert.equal(queries.length, 0);

    process.env.GMAIL_API_ENABLED = "true";
    delete process.env.GMAIL_SENDER_ADDRESS;
    await assert.rejects(
      tokenService.sendToken("user@example.test", "tok123", "verify-email", pool),
      (err) => err.code === "EMAIL_NOT_CONFIGURED" && err.status === 503
    );
    assert.equal(queries.length, 0);
  } finally {
    restoreEnv(saved);
  }
});

test("sendToken logs successful production Gmail delivery with provider gmail", async () => {
  const saved = saveEnv();
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));
  try {
    clearEmailEnv();
    configureProduction("success-client-id");
    const queries = [];
    const pool = makePool(queries);
    const plainToken = "production-reset-secret-token";

    const result = await withMockedFetch(
      [
        mockResponse(200, { access_token: "ya29.test-access", expires_in: 3600 }),
        mockResponse(200, { id: "gmail-message-1" }),
      ],
      () =>
        tokenService.sendToken(
          "user@example.test",
          plainToken,
          "password-reset",
          pool,
          { userId: "user-1" }
        )
    );

    assert.equal(result.accepted, true);
    assert.equal(queries.length, 1);
    assert.ok(queries[0].sql.includes("INSERT INTO email_delivery_logs"));
    assert.equal(queries[0].params[0], "user-1");
    assert.equal(queries[0].params[2], "password-reset");
    assert.equal(queries[0].params[3], "sent");
    assert.equal(queries[0].params[4], null);
    assert.equal(queries[0].params[5], null);
    assert.equal(queries[0].params[6], "gmail");
    assert.equal(logs.join(" ").includes(plainToken), false);
    assert.equal(logs.join(" ").includes("ya29.test-access"), false);
  } finally {
    console.log = originalLog;
    restoreEnv(saved);
  }
});

test("sendToken logs failed production Gmail delivery with sanitized error", async () => {
  const saved = saveEnv();
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));
  try {
    clearEmailEnv();
    configureProduction("failure-client-id");
    const queries = [];
    const pool = makePool(queries);
    const plainToken = "production-verify-secret-token";

    await withMockedFetch(
      [
        mockResponse(200, { access_token: "ya29.test-access", expires_in: 3600 }),
        mockResponse(500, {
          error: {
            code: "internalError",
            message:
              "Provider failure token=leak-secret-password-token\r\n" + "x".repeat(700),
            status: "INTERNAL",
          },
        }),
      ],
      async () => {
        await assert.rejects(
          tokenService.sendToken(
            "user@example.test",
            plainToken,
            "verify-email",
            pool,
            { userId: "user-2" }
          ),
          (err) => err.code === "GMAIL_SERVER_ERROR" && err.isRetryable === true
        );
      }
    );

    assert.equal(queries.length, 1);
    const params = queries[0].params;
    assert.equal(params[0], "user-2");
    assert.equal(params[2], "verify-email");
    assert.equal(params[3], "failed");
    assert.equal(params[4], "GMAIL_SERVER_ERROR");
    assert.equal(typeof params[5], "string");
    assert.equal(params[5].length <= 500, true);
    assert.equal(params[5].includes("leak-secret-password-token"), false);
    assert.equal(params[5].includes("\n"), false);
    assert.equal(params[5].includes("\r"), false);
    assert.equal(params[6], "gmail");
    assert.equal(logs.join(" ").includes(plainToken), false);
    assert.equal(logs.join(" ").includes("leak-secret-password-token"), false);
  } finally {
    console.log = originalLog;
    restoreEnv(saved);
  }
});

test("sendToken logging failure does not turn accepted Gmail send into failure", async () => {
  const saved = saveEnv();
  try {
    clearEmailEnv();
    configureProduction("log-failure-client-id");
    const failingPool = makePool([], { failQueries: true });

    const result = await withMockedFetch(
      [
        mockResponse(200, { access_token: "ya29.test-access", expires_in: 3600 }),
        mockResponse(200, { id: "gmail-message-1" }),
      ],
      () =>
        tokenService.sendToken(
          "user@example.test",
          "token-value",
          "password-reset",
          failingPool,
          { userId: "user-1" }
        )
    );

    assert.equal(result.accepted, true);
  } finally {
    restoreEnv(saved);
  }
});

test("sendToken logging failure does not hide original delivery failure", async () => {
  const saved = saveEnv();
  try {
    clearEmailEnv();
    configureProduction("timeout-log-failure-client-id");
    process.env.GMAIL_OAUTH_TIMEOUT_MS = "15";
    const failingPool = makePool([], { failQueries: true });
    const originalFetch = global.fetch;
    let calls = 0;
    try {
      global.fetch = async (_url, options) => {
        calls += 1;
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        });
      };

      await assert.rejects(
        tokenService.sendToken(
          "user@example.test",
          "token-value",
          "verify-email",
          failingPool,
          { userId: "user-2" }
        ),
        (err) => err.code === "OAUTH_TIMEOUT" && err.isRetryable === true
      );
      assert.equal(calls, 1);
    } finally {
      global.fetch = originalFetch;
    }
  } finally {
    restoreEnv(saved);
  }
});

test("sendToken returns undefined in development mode (no return value)", async () => {
  const saved = saveEnv();
  try {
    clearEmailEnv();
    process.env.NODE_ENV = "development";
    const queries = [];
    const pool = makePool(queries);

    const result = await tokenService.sendToken(
      "user@example.test",
      "tok123",
      "password-reset",
      pool
    );

    assert.equal(result, undefined);
    assert.equal(queries.length, 1);
    assert.equal(queries[0].params[3], "sent");
  } finally {
    restoreEnv(saved);
  }
});
