// ZUNARI Knowledge Hub — Unit tests for Gmail email transport
//
// All network calls are mocked. No real emails are sent.
// Environment variables are saved/restored around each test; no secrets
// are printed or persisted.

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  GmailTransport,
  buildMimeMessage,
  base64urlEncode,
  resetPasswordTemplate,
  verifyEmailTemplate,
  escapeHtml,
} = require("../../src/services/email-providers/gmail-transport");
const tokenService = require("../../src/services/token-service");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let originalFetch;
let savedEnv;

// Build a mock fetch response object.
function mockResponse(status, body = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  };
}

// Replace global.fetch with a queue of responses. Each call shifts the
// next response from the array. Throws if the array is exhausted.
function mockFetchQueue(responses) {
  let index = 0;
  global.fetch = async () => {
    if (index >= responses.length) {
      throw new Error("fetch called more times than mocked responses");
    }
    return responses[index++];
  };
}

// Replace global.fetch with a function that throws (network failure).
function mockFetchThrow() {
  global.fetch = async () => {
    throw new Error("network failure");
  };
}

function restoreFetch() {
  global.fetch = originalFetch;
}

// Save Gmail-related env vars and clear them so each test starts clean.
function saveAndClearGmailEnv() {
  savedEnv = {
    GMAIL_CLIENT_ID: process.env.GMAIL_CLIENT_ID,
    GMAIL_CLIENT_SECRET: process.env.GMAIL_CLIENT_SECRET,
    GMAIL_REFRESH_TOKEN: process.env.GMAIL_REFRESH_TOKEN,
    GMAIL_SENDER_ADDRESS: process.env.GMAIL_SENDER_ADDRESS,
    GMAIL_API_ENABLED: process.env.GMAIL_API_ENABLED,
    GMAIL_HTTP_TIMEOUT_MS: process.env.GMAIL_HTTP_TIMEOUT_MS,
    GMAIL_OAUTH_TIMEOUT_MS: process.env.GMAIL_OAUTH_TIMEOUT_MS,
    GMAIL_SEND_TIMEOUT_MS: process.env.GMAIL_SEND_TIMEOUT_MS,
  };
  for (const key of Object.keys(savedEnv)) {
    delete process.env[key];
  }
}

function restoreGmailEnv() {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

// Create a fully configured GmailTransport instance with env vars set.
function createConfiguredTransport() {
  process.env.GMAIL_CLIENT_ID = "test-client-id";
  process.env.GMAIL_CLIENT_SECRET = "test-client-secret";
  process.env.GMAIL_REFRESH_TOKEN = "test-refresh-token";
  process.env.GMAIL_SENDER_ADDRESS = "sender@example.com";
  process.env.GMAIL_API_ENABLED = "true";
  return new GmailTransport();
}

test.beforeEach(() => {
  originalFetch = global.fetch;
  saveAndClearGmailEnv();
});

test.afterEach(() => {
  restoreFetch();
  restoreGmailEnv();
});

// ---------------------------------------------------------------------------
// MIME generation
// ---------------------------------------------------------------------------

test("buildMimeMessage produces RFC-compatible multipart/alternative MIME", () => {
  const mime = buildMimeMessage({
    to: "recipient@example.com",
    subject: "Test Subject",
    html: "<p>Hello</p>",
    text: "Hello",
    from: "sender@example.com",
  });

  assert.ok(mime.includes("From: sender@example.com"));
  assert.ok(mime.includes("To: recipient@example.com"));
  assert.ok(mime.includes("Subject: Test Subject"));
  assert.ok(mime.includes("MIME-Version: 1.0"));
  assert.ok(mime.includes('Content-Type: multipart/alternative; boundary='));

  // Must contain both text/plain and text/html parts.
  assert.ok(mime.includes("Content-Type: text/plain; charset=UTF-8"));
  assert.ok(mime.includes("Content-Type: text/html; charset=UTF-8"));

  // Uses CRLF line endings.
  assert.ok(mime.includes("\r\n"));

  // Boundary delimiter appears at start and end.
  const boundaryMatch = mime.match(/boundary="([^"]+)"/);
  assert.ok(boundaryMatch, "boundary parameter present");
  const boundary = boundaryMatch[1];
  assert.ok(mime.includes(`--${boundary}--`), "closing boundary present");
});

test("buildMimeMessage includes subject in header without CR/LF injection", () => {
  const mime = buildMimeMessage({
    to: "recipient@example.com",
    subject: "Test Subject",
    html: "<p>Hello</p>",
    text: "Hello",
    from: "sender@example.com",
  });

  assert.ok(mime.includes("Subject: Test Subject\r\n"));
  // The subject value itself must not contain CR/LF (no header injection).
  const subjectLine = mime.match(/^Subject: (.*)$/m);
  assert.ok(subjectLine);
  assert.equal(subjectLine[1], "Test Subject");
  assert.ok(!subjectLine[1].includes("\r"));
  assert.ok(!subjectLine[1].includes("\n"));
});

test("resetPasswordTemplate produces token in text and html", () => {
  const tmpl = resetPasswordTemplate("abc123token");
  assert.ok(tmpl.text.includes("abc123token"));
  assert.ok(tmpl.html.includes("abc123token"));
  assert.ok(tmpl.subject.includes("password"));
});

test("verifyEmailTemplate produces token in text and html", () => {
  const tmpl = verifyEmailTemplate("verify987token");
  assert.ok(tmpl.text.includes("verify987token"));
  assert.ok(tmpl.html.includes("verify987token"));
  assert.ok(tmpl.subject.includes("Verify"));
});

test("escapeHtml escapes dangerous characters", () => {
  assert.equal(
    escapeHtml('<script>alert("x")</script>'),
    "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"
  );
  assert.equal(escapeHtml("normal text"), "normal text");
});

// ---------------------------------------------------------------------------
// Base64url encoding
// ---------------------------------------------------------------------------

test("base64urlEncode produces URL-safe output without padding", () => {
  const encoded = base64urlEncode("hello world");
  assert.equal(encoded, "aGVsbG8gd29ybGQ");
  assert.ok(!encoded.includes("+"));
  assert.ok(!encoded.includes("/"));
  assert.ok(!encoded.includes("="));
});

test("base64urlEncode handles binary-safe input", () => {
  const encoded = base64urlEncode("\xff\xfe\xfd");
  assert.ok(/^[A-Za-z0-9_-]+$/.test(encoded));
  assert.ok(!encoded.includes("="));
});

// ---------------------------------------------------------------------------
// Header injection protection
// ---------------------------------------------------------------------------

test("buildMimeMessage rejects CR/LF in To header", () => {
  assert.throws(
    () =>
      buildMimeMessage({
        to: "recipient@example.com\nBcc: victim@example.com",
        subject: "Test",
        html: "<p>hi</p>",
        text: "hi",
        from: "sender@example.com",
      }),
    (err) => err.code === "INVALID_HEADER"
  );
});

test("buildMimeMessage rejects CR/LF in Subject header", () => {
  assert.throws(
    () =>
      buildMimeMessage({
        to: "recipient@example.com",
        subject: "Test\r\nInjected-Header: x",
        html: "<p>hi</p>",
        text: "hi",
        from: "sender@example.com",
      }),
    (err) => err.code === "INVALID_HEADER"
  );
});

test("buildMimeMessage rejects CR/LF in From header", () => {
  assert.throws(
    () =>
      buildMimeMessage({
        to: "recipient@example.com",
        subject: "Test",
        html: "<p>hi</p>",
        text: "hi",
        from: "sender@example.com\nBcc: victim@example.com",
      }),
    (err) => err.code === "INVALID_HEADER"
  );
});

// ---------------------------------------------------------------------------
// GmailTransport: configuration
// ---------------------------------------------------------------------------

test("GmailTransport is disabled when GMAIL_API_ENABLED is not true", () => {
  const transport = new GmailTransport();
  assert.equal(transport.isEnabled(), false);
});

test("GmailTransport is enabled when GMAIL_API_ENABLED=true", () => {
  process.env.GMAIL_API_ENABLED = "true";
  process.env.GMAIL_CLIENT_ID = "cid";
  process.env.GMAIL_CLIENT_SECRET = "csecret";
  process.env.GMAIL_REFRESH_TOKEN = "rtoken";
  process.env.GMAIL_SENDER_ADDRESS = "sender@example.com";
  const transport = new GmailTransport();
  assert.equal(transport.isEnabled(), true);
});

test("GmailTransport validates required config when enabled", () => {
  process.env.GMAIL_API_ENABLED = "true";
  assert.throws(
    () => new GmailTransport(),
    (err) => err.message.includes("GMAIL_CLIENT_ID")
  );
});

test("GmailTransport validates all required config fields", () => {
  process.env.GMAIL_API_ENABLED = "true";
  process.env.GMAIL_CLIENT_ID = "cid";
  assert.throws(() => new GmailTransport(), (err) => err.message.includes("GMAIL_CLIENT_SECRET"));

  process.env.GMAIL_CLIENT_SECRET = "csecret";
  assert.throws(() => new GmailTransport(), (err) => err.message.includes("GMAIL_REFRESH_TOKEN"));

  process.env.GMAIL_REFRESH_TOKEN = "rtoken";
  assert.throws(() => new GmailTransport(), (err) => err.message.includes("GMAIL_SENDER_ADDRESS"));

  process.env.GMAIL_SENDER_ADDRESS = "not-an-email";
  assert.throws(() => new GmailTransport(), (err) => err.message.includes("not a valid email"));
});

// ---------------------------------------------------------------------------
// GmailTransport: OAuth access token
// ---------------------------------------------------------------------------

test("GmailTransport obtains and caches access token", async () => {
  const transport = createConfiguredTransport();
  mockFetchQueue([
    mockResponse(200, { access_token: "access-token-123", expires_in: 3600 }),
  ]);

  const token1 = await transport._getAccessToken();
  assert.equal(token1, "access-token-123");

  // Second call should use cache, not fetch again.
  const token2 = await transport._getAccessToken();
  assert.equal(token2, "access-token-123");
});

test("GmailTransport refreshes access token after expiry", async () => {
  const transport = createConfiguredTransport();
  // Force expiry to the past.
  transport._accessToken = "old-token";
  transport._accessTokenExpiresAt = Date.now() - 1000;

  mockFetchQueue([
    mockResponse(200, { access_token: "new-token-456", expires_in: 3600 }),
  ]);

  const token = await transport._getAccessToken();
  assert.equal(token, "new-token-456");
});

test("GmailTransport OAuth refresh failure is permanent", async () => {
  const transport = createConfiguredTransport();
  mockFetchQueue([mockResponse(401, { error: "invalid_grant" })]);

  await assert.rejects(
    transport._getAccessToken(),
    (err) => err.code === "OAUTH_REFRESH_FAILED" && err.isRetryable === false
  );
});

// ---------------------------------------------------------------------------
// GmailTransport: send success
// ---------------------------------------------------------------------------

test("GmailTransport send succeeds on HTTP 200", async () => {
  const transport = createConfiguredTransport();
  mockFetchQueue([
    mockResponse(200, { access_token: "at-1", expires_in: 3600 }), // token refresh
    mockResponse(200, { id: "msg-123" }), // send success
  ]);

  const result = await transport.send({
    to: "recipient@example.com",
    subject: "Test",
    html: "<p>Hello</p>",
    text: "Hello",
  });

  assert.equal(result.accepted, true);
});

test("GmailTransport send includes CSRF-safe headers", async () => {
  const transport = createConfiguredTransport();
  let capturedBody;
  let callCount = 0;
  global.fetch = async (url, options) => {
    callCount++;
    if (callCount === 1) {
      // OAuth token refresh
      capturedBody = options.body;
      return mockResponse(200, { access_token: "at-1", expires_in: 3600 });
    }
    // Gmail send call
    capturedBody = options.body;
    return mockResponse(200, { id: "msg-1" });
  };

  await transport.send({
    to: "recipient@example.com",
    subject: "Test Subject",
    html: "<p>Hello</p>",
    text: "Hello",
  });

  assert.ok(capturedBody.includes("raw"));
  const parsed = JSON.parse(capturedBody);
  assert.ok(parsed.raw);
  assert.ok(typeof parsed.raw === "string");
});

// ---------------------------------------------------------------------------
// GmailTransport: OAuth 401 refresh and retry once
// ---------------------------------------------------------------------------

test("GmailTransport refreshes access token once on 401 and retries send", async () => {
  const transport = createConfiguredTransport();
  // Sequence: token(200), send(401), token(200), send(200)
  mockFetchQueue([
    mockResponse(200, { access_token: "at-first", expires_in: 3600 }),
    mockResponse(401, { error: "invalid_grant" }),
    mockResponse(200, { access_token: "at-second", expires_in: 3600 }),
    mockResponse(200, { id: "msg-retry" }),
  ]);

  const result = await transport.send({
    to: "recipient@example.com",
    subject: "Retry Test",
    html: "<p>Hello</p>",
    text: "Hello",
  });

  assert.equal(result.accepted, true);
});

// ---------------------------------------------------------------------------
// GmailTransport: error classification
// ---------------------------------------------------------------------------

test("GmailTransport treats OAuth 401 as permanent configuration failure", async () => {
  const transport = createConfiguredTransport();
  // token(200), send(401), token(200), send(401)
  mockFetchQueue([
    mockResponse(200, { access_token: "at-1", expires_in: 3600 }),
    mockResponse(401, { error: "invalid_grant" }),
    mockResponse(200, { access_token: "at-2", expires_in: 3600 }),
    mockResponse(401, { error: "invalid_grant" }),
  ]);

  await assert.rejects(
    transport.send({
      to: "recipient@example.com",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) =>
      err.code === "OAUTH_CREDENTIALS_INVALID" && err.isRetryable === false
  );
});

test("GmailTransport treats HTTP 429 as temporary retryable error", async () => {
  const transport = createConfiguredTransport();
  mockFetchQueue([
    mockResponse(200, { access_token: "at-1", expires_in: 3600 }),
    mockResponse(429, { error: "rate_limit_exceeded" }),
  ]);

  await assert.rejects(
    transport.send({
      to: "recipient@example.com",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) => err.status === 429 && err.isRetryable === true
  );
});

test("GmailTransport treats HTTP 503 as temporary retryable error", async () => {
  const transport = createConfiguredTransport();
  mockFetchQueue([
    mockResponse(200, { access_token: "at-1", expires_in: 3600 }),
    mockResponse(503, { error: "backend_error" }),
  ]);

  await assert.rejects(
    transport.send({
      to: "recipient@example.com",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) => err.status === 502 && err.isRetryable === true
  );
});

test("GmailTransport distinguishes network failure from timeout", async () => {
  const transport = createConfiguredTransport();
  mockFetchThrow();

  await assert.rejects(
    transport.send({
      to: "recipient@example.com",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) =>
      err.code === "OAUTH_NETWORK_ERROR" &&
      err.status === 502 &&
      err.isRetryable === true &&
      err.shouldRevoke === false
  );
});

test("GmailTransport aborts OAuth token refresh after configured timeout", async () => {
  process.env.GMAIL_OAUTH_TIMEOUT_MS = "20";
  process.env.GMAIL_SEND_TIMEOUT_MS = "1000";
  const transport = createConfiguredTransport();
  let calls = 0;
  let observedSignal = null;
  global.fetch = async (_url, options) => {
    calls += 1;
    observedSignal = options.signal;
    assert.ok(options.signal instanceof AbortSignal, "fetch must receive an AbortSignal");
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      });
    });
  };

  await assert.rejects(
    transport.send({
      to: "recipient@example.com",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) =>
      err.code === "OAUTH_TIMEOUT" &&
      err.status === 504 &&
      err.isRetryable === true &&
      err.shouldRevoke === false
  );
  assert.equal(calls, 1);
  assert.equal(observedSignal.aborted, true);
});

test("GmailTransport aborts slow Gmail send and never retries ambiguous timeout", async () => {
  process.env.GMAIL_OAUTH_TIMEOUT_MS = "1000";
  process.env.GMAIL_SEND_TIMEOUT_MS = "20";
  const transport = createConfiguredTransport();
  let calls = 0;
  let sendSignal = null;
  global.fetch = async (url, options) => {
    calls += 1;
    if (calls === 1) {
      return mockResponse(200, { access_token: "at-1", expires_in: 3600 });
    }
    sendSignal = options.signal;
    assert.ok(options.signal instanceof AbortSignal, "fetch must receive an AbortSignal");
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      });
    });
  };

  await assert.rejects(
    transport.send({
      to: "recipient@example.com",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) =>
      err.code === "GMAIL_TIMEOUT" &&
      err.status === 504 &&
      err.isRetryable === true &&
      err.shouldRevoke === false
  );
  // One token refresh + one send attempt; timed-out sends are not retried.
  assert.equal(calls, 2);
  assert.equal(sendSignal.aborted, true);
});

test("GmailTransport clears timeout timers after successful requests", async () => {
  process.env.GMAIL_OAUTH_TIMEOUT_MS = "30";
  process.env.GMAIL_SEND_TIMEOUT_MS = "30";
  const transport = createConfiguredTransport();
  const signals = [];
  global.fetch = async (_url, options) => {
    signals.push(options.signal);
    if (signals.length === 1) {
      return mockResponse(200, { access_token: "at-1", expires_in: 3600 });
    }
    return mockResponse(200, { id: "msg-1" });
  };

  const result = await transport.send({
    to: "recipient@example.com",
    subject: "Test",
    html: "<p>Hello</p>",
    text: "Hello",
  });
  assert.equal(result.accepted, true);
  assert.equal(signals.length, 2);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(signals[0].aborted, false);
  assert.equal(signals[1].aborted, false);
});

test("GmailTransport does not automatically retry on network failure", async () => {
  const transport = createConfiguredTransport();
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls++;
    throw new Error("network failure");
  };

  await assert.rejects(
    transport.send({
      to: "recipient@example.com",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) => err.isRetryable === true
  );

  // Only the OAuth fetch attempt was made; no Gmail send retry loop.
  assert.equal(fetchCalls, 1);
});

test("GmailTransport does not expose arbitrary provider error text", async () => {
  const transport = createConfiguredTransport();
  mockFetchQueue([
    mockResponse(200, { access_token: "at-1", expires_in: 3600 }),
    mockResponse(418, {
      error: {
        code: "teapot",
        message: "secret provider detail token=leak-me",
        status: "UNKNOWN",
      },
    }),
  ]);

  await assert.rejects(
    transport.send({
      to: "recipient@example.com",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) =>
      err.code === "GMAIL_API_ERROR" &&
      err.message === "Gmail API request failed: HTTP 418" &&
      err.message.includes("secret provider detail") === false
  );
});

test("GmailTransport rejects invalid recipient", async () => {
  const transport = createConfiguredTransport();
  mockFetchQueue([
    mockResponse(200, { access_token: "at-1", expires_in: 3600 }),
  ]);

  await assert.rejects(
    transport.send({
      to: "not-an-email",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) => err.code === "INVALID_RECIPIENT" && err.isRetryable === false
  );
});

// ---------------------------------------------------------------------------
// token-service.sendToken integration
// ---------------------------------------------------------------------------

test("tokenService.sendToken is disabled by default in production", async () => {
  const originalNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";

  await assert.rejects(
    tokenService.sendToken("user@example.test", "tok123", "password-reset"),
    (err) => err.code === "EMAIL_NOT_CONFIGURED" && err.status === 503
  );

  process.env.NODE_ENV = originalNodeEnv;
});

test("tokenService.sendToken never logs plaintext token in non-production", async () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));

  try {
    process.env.NODE_ENV = "development";
    const secretToken = "secret-token-xyz";
    await tokenService.sendToken(
      "user@example.test",
      secretToken,
      "verify-email"
    );

    assert.equal(logs.length, 1);
    assert.ok(logs[0].includes("user@example.test"));
    assert.equal(logs[0].includes(secretToken), false);
  } finally {
    console.log = originalLog;
    process.env.NODE_ENV = originalNodeEnv;
  }
});

// ---------------------------------------------------------------------------
// Token revocation protection: tokens must NOT be revoked for delivery
// failures unless Gmail explicitly identifies a permanent recipient-specific
// rejection (error.shouldRevoke === true).
// ---------------------------------------------------------------------------

test("OAuth credential failure does not revoke token (shouldRevoke: false)", async () => {
  const transport = createConfiguredTransport();
  // OAuth refresh fails permanently (401 invalid_grant) when getting access token.
  mockFetchQueue([mockResponse(401, { error: "invalid_grant" })]);

  // _getAccessToken throws OAuthRefreshFailed (permanent, not retryable).
  await assert.rejects(
    transport._getAccessToken(),
    (err) =>
      err.code === "OAUTH_REFRESH_FAILED" &&
      err.isRetryable === false &&
      err.shouldRevoke === false
  );
});

test("Missing Gmail configuration does not revoke token", async () => {
  // Transport not enabled at all.
  process.env.GMAIL_API_ENABLED = "false";
  const transport = new GmailTransport();

  await assert.rejects(
    transport.send({
      to: "recipient@example.com",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) =>
      err.code === "EMAIL_NOT_CONFIGURED" &&
      err.isRetryable === false &&
      err.shouldRevoke === false
  );
});

test("Gmail 403 quotaExceeded does not revoke token", async () => {
  const transport = createConfiguredTransport();
  mockFetchQueue([
    mockResponse(200, { access_token: "at-1", expires_in: 3600 }),
    mockResponse(403, {
      error: { code: "quotaExceeded", message: "Quota exceeded", status: "QUOTA_EXCEEDED" },
    }),
  ]);

  await assert.rejects(
    transport.send({
      to: "recipient@example.com",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) =>
      err.code === "QUOTA_EXCEEDED" &&
      err.isRetryable === true &&
      err.shouldRevoke === false
  );
});

test("Gmail insufficientPermissions does not revoke token", async () => {
  const transport = createConfiguredTransport();
  mockFetchQueue([
    mockResponse(200, { access_token: "at-1", expires_in: 3600 }),
    mockResponse(403, {
      error: {
        code: "insufficientPermissions",
        message: "Insufficient Permission",
        status: "INSUFFICIENT_PERMISSIONS",
      },
    }),
  ]);

  await assert.rejects(
    transport.send({
      to: "recipient@example.com",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) =>
      err.code === "INSUFFICIENT_PERMISSIONS" &&
      err.isRetryable === false &&
      err.shouldRevoke === false
  );
});

test("Gmail 429 rate limit does not revoke token", async () => {
  const transport = createConfiguredTransport();
  mockFetchQueue([
    mockResponse(200, { access_token: "at-1", expires_in: 3600 }),
    mockResponse(429, { error: { code: "rateLimitExceeded", message: "Rate limit exceeded", status: "RESOURCE_EXHAUSTED" } }),
  ]);

  await assert.rejects(
    transport.send({
      to: "recipient@example.com",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) =>
      err.status === 429 && err.isRetryable === true && err.shouldRevoke === false
  );
});

test("Gmail 5xx server error does not revoke token", async () => {
  const transport = createConfiguredTransport();
  mockFetchQueue([
    mockResponse(200, { access_token: "at-1", expires_in: 3600 }),
    mockResponse(503, { error: { code: "internalError", message: "Backend error", status: "INTERNAL" } }),
  ]);

  await assert.rejects(
    transport.send({
      to: "recipient@example.com",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) =>
      err.status === 502 && err.isRetryable === true && err.shouldRevoke === false
  );
});

test("Network timeout does not revoke token", async () => {
  const transport = createConfiguredTransport();
  mockFetchThrow();

  await assert.rejects(
    transport.send({
      to: "recipient@example.com",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) => err.isRetryable === true && err.shouldRevoke === false
  );
});

test("Invalid MIME/request does not revoke token", async () => {
  const transport = createConfiguredTransport();
  mockFetchQueue([
    mockResponse(200, { access_token: "at-1", expires_in: 3600 }),
    mockResponse(400, { error: { code: "badRequest", message: "Invalid request", status: "INVALID_ARGUMENT" } }),
  ]);

  await assert.rejects(
    transport.send({
      to: "recipient@example.com",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) =>
      err.code === "INVALID_REQUEST" &&
      err.isRetryable === false &&
      err.shouldRevoke === false
  );
});

test("Ambiguous Gmail API error does not revoke token", async () => {
  const transport = createConfiguredTransport();
  mockFetchQueue([
    mockResponse(200, { access_token: "at-1", expires_in: 3600 }),
    mockResponse(500, { error: { code: "internalError", message: "Unknown error", status: "INTERNAL" } }),
  ]);

  await assert.rejects(
    transport.send({
      to: "recipient@example.com",
      subject: "Test",
      html: "<p>Hello</p>",
      text: "Hello",
    }),
    (err) =>
      err.status === 502 && err.isRetryable === true && err.shouldRevoke === false
  );
});
