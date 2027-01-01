const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { Pool } = require("pg");
const { migrateUp } = require("../../src/database/migrate");
const authService = require("../../src/services/auth-service");
const sessionService = require("../../src/services/session-service");
const { hashToken } = require("../../src/utils/crypto");

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const pool = testDatabaseUrl ? new Pool({ connectionString: testDatabaseUrl }) : null;

process.env.AUTH_API_ENABLED = "true";

const createApp = testDatabaseUrl ? require("../../src/app") : null;
let server;
let baseUrl;

const PASSWORD = "Correct-Horse9-Battery";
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

function configureProductionGmail(clientId) {
  clearEmailEnv();
  process.env.NODE_ENV = "production";
  process.env.EMAIL_TRANSPORT_READY = "true";
  process.env.GMAIL_API_ENABLED = "true";
  process.env.GMAIL_CLIENT_ID = clientId;
  process.env.GMAIL_CLIENT_SECRET = "test-client-secret";
  process.env.GMAIL_REFRESH_TOKEN = "test-refresh-token";
  process.env.GMAIL_SENDER_ADDRESS = "sender@example.com";
}

async function resetRows() {
  await pool.query("DELETE FROM email_delivery_logs");
  await pool.query("DELETE FROM audit_logs");
  await pool.query("DELETE FROM email_verification_tokens");
  await pool.query("DELETE FROM password_reset_tokens");
  await pool.query("DELETE FROM rate_limits");
  await pool.query("DELETE FROM article_workflow_events");
  await pool.query("DELETE FROM article_revisions");
  await pool.query("DELETE FROM articles");
  await pool.query("DELETE FROM sessions");
  await pool.query("DELETE FROM user_roles");
  await pool.query("DELETE FROM users");
}

async function clearRateLimits() {
  await pool.query("DELETE FROM rate_limits");
}

async function createUser(email) {
  const user = await authService.register(pool, {
    email,
    displayName: email.split("@")[0],
    password: PASSWORD,
  });
  return user.id;
}

function cookieValue(res, name) {
  const setCookies = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : [];
  for (const header of setCookies) {
    if (header.startsWith(`${name}=`)) {
      return decodeURIComponent(header.slice(name.length + 1).split(";")[0]);
    }
  }
  return null;
}

function setCookies(res) {
  return typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : [];
}

async function request(method, path, {
  sessionId,
  csrfCookie,
  csrfToken,
  cookie,
  body,
  headers,
} = {}) {
  const h = { ...headers };
  let cookieHeader = cookie;
  if (!cookieHeader && (sessionId || csrfCookie)) {
    const parts = [];
    if (sessionId) parts.push(`zunari_session=${encodeURIComponent(sessionId)}`);
    if (csrfCookie) parts.push(`zunari_csrf=${encodeURIComponent(csrfCookie)}`);
    cookieHeader = parts.join("; ");
  }
  if (cookieHeader) h.cookie = cookieHeader;
  if (csrfToken !== undefined) h["x-csrf-token"] = csrfToken;
  if (body) h["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: h,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, headers: res.headers, body: json };
}

function mockResponse(status, body = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

async function withMockedExternalFetch(handler, fn) {
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    const href = typeof url === "string" ? url : String(url);
    if (href.startsWith(baseUrl)) return realFetch(url, init);
    return handler(href, init);
  };
  try {
    return await fn();
  } finally {
    global.fetch = realFetch;
  }
}

function makeGmailHandler({
  refreshStatus = 200,
  sendStatus = 200,
  sendBody = { id: "gmail-message-1" },
  slowSend = false,
  sendErrorSecret = null,
}) {
  const calls = { oauth: 0, send: 0 };
  const handler = async (url, init = {}) => {
    if (url === "https://oauth2.googleapis.com/token") {
      calls.oauth += 1;
      if (refreshStatus !== 200) {
        return mockResponse(refreshStatus, {
          error: "invalid_grant",
          error_description: "provider secret detail should not persist",
        });
      }
      return mockResponse(200, {
        access_token: "ya29.test-access-token",
        expires_in: 3600,
      });
    }
    if (url === "https://gmail.googleapis.com/gmail/v1/users/me/messages/send") {
      calls.send += 1;
      assert.ok(init.signal instanceof AbortSignal, "fetch must receive AbortSignal");
      if (slowSend) {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        });
      }
      if (sendStatus >= 400) {
        return mockResponse(sendStatus, {
          error: {
            code: "internalError",
            status: "INTERNAL",
            message:
              (sendErrorSecret ? `token=${sendErrorSecret}\r\n` : "") +
              "Provider failure " + "x".repeat(700),
          },
        });
      }
      return mockResponse(sendStatus, sendBody);
    }
    throw new Error(`unexpected external fetch: ${url}`);
  };
  return { handler, calls };
}

test.before(async () => {
  if (!pool) return;
  await migrateUp(pool);
  const app = createApp();
  server = http.createServer(app);
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === "string" ? address.split(":").pop() : address.port}`;
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (pool) await pool.end();
});

// ---------------------------------------------------------------------------
// Login, /me CSRF restoration, and logout CSRF binding
// ---------------------------------------------------------------------------

test("login sets session and CSRF cookies, and /me restores CSRF after reload", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("session-login@example.test");
  await clearRateLimits();

  const loginRes = await request("POST", "/api/v1/auth/login", {
    body: { email: "session-login@example.test", password: PASSWORD },
  });
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.body.status, "authenticated");
  assert.equal(loginRes.body.user.email, "session-login@example.test");
  assert.deepEqual(loginRes.body.user.roles, ["reader"]);
  assert.equal(typeof loginRes.body.csrfToken, "string");
  assert.ok(loginRes.body.csrfToken.length >= 32);

  const headers = setCookies(loginRes);
  assert.equal(headers.length, 2);
  for (const header of headers) {
    assert.match(header, /HttpOnly/);
    assert.match(header, /SameSite=Lax/);
    assert.match(header, /Path=\//);
  }
  const sessionId = cookieValue(loginRes, "zunari_session");
  const csrfToken = cookieValue(loginRes, "zunari_csrf");
  assert.ok(sessionId);
  assert.equal(csrfToken, loginRes.body.csrfToken);

  const sessionRow = await pool.query(
    `SELECT session_token_hash, csrf_token_hash, csrf_token_hash = $2 AS raw_hash
     FROM sessions WHERE user_id = $1`,
    [userId, csrfToken]
  );
  assert.equal(sessionRow.rowCount, 1);
  assert.equal(sessionRow.rows[0].session_token_hash, hashToken(sessionId));
  assert.equal(sessionRow.rows[0].csrf_token_hash, hashToken(csrfToken));
  assert.equal(sessionRow.rows[0].raw_hash, false);

  // Simulate a browser reload: cookies are sent, memory CSRF is empty.
  const meRes = await request("GET", "/api/v1/auth/me", {
    sessionId,
    csrfCookie: csrfToken,
  });
  assert.equal(meRes.status, 200);
  assert.equal(meRes.body.status, "authenticated");
  assert.equal(meRes.body.csrfToken, csrfToken);
  assert.equal(meRes.body.user.email, "session-login@example.test");
  assert.deepEqual(meRes.body.user.roles, ["reader"]);
  assert.equal(meRes.body.user.account_status, "active");
  assert.equal(setCookies(meRes).length, 0, "valid CSRF cookie should not rotate");

  // A missing CSRF cookie on an active session is restored and rotated.
  const restoreRes = await request("GET", "/api/v1/auth/me", {
    sessionId,
  });
  assert.equal(restoreRes.status, 200);
  assert.notEqual(restoreRes.body.csrfToken, csrfToken);
  const newToken = restoreRes.body.csrfToken;
  const restoredCookie = cookieValue(restoreRes, "zunari_csrf");
  assert.equal(restoredCookie, newToken);
  assert.match(setCookies(restoreRes)[0], /HttpOnly/);

  const updated = await pool.query(
    "SELECT csrf_token_hash FROM sessions WHERE user_id = $1",
    [userId]
  );
  assert.equal(updated.rows[0].csrf_token_hash, hashToken(newToken));

  // Old token is no longer accepted; restored token revokes the session.
  const staleLogout = await request("POST", "/api/v1/auth/logout", {
    sessionId,
    csrfToken,
  });
  assert.equal(staleLogout.status, 403);
  const logoutRes = await request("POST", "/api/v1/auth/logout", {
    sessionId,
    csrfToken: newToken,
  });
  assert.equal(logoutRes.status, 200);
  assert.equal(logoutRes.body.status, "logged_out");
});

test("/me rotates CSRF for invalid or cross-session cookies and binds to the session", { skip: !pool }, async () => {
  await resetRows();
  const userA = await createUser("me-a@example.test");
  const userB = await createUser("me-b@example.test");
  const sessionA = await sessionService.createSession(pool, { userId: userA });
  const sessionB = await sessionService.createSession(pool, { userId: userB });

  const invalidRes = await request("GET", "/api/v1/auth/me", {
    sessionId: sessionA.id,
    csrfCookie: "invalid-csrf-value",
  });
  assert.equal(invalidRes.status, 200);
  assert.notEqual(invalidRes.body.csrfToken, "invalid-csrf-value");
  assert.notEqual(invalidRes.body.csrfToken, sessionA.csrfToken);
  const tokenAfterInvalid = invalidRes.body.csrfToken;
  assert.equal(cookieValue(invalidRes, "zunari_csrf"), tokenAfterInvalid);

  // Cookie from another session must not be accepted or leaked back.
  const crossRes = await request("GET", "/api/v1/auth/me", {
    sessionId: sessionA.id,
    csrfCookie: sessionB.csrfToken,
  });
  assert.equal(crossRes.status, 200);
  assert.notEqual(crossRes.body.csrfToken, sessionB.csrfToken);
  assert.notEqual(crossRes.body.csrfToken, tokenAfterInvalid);
  const freshA = crossRes.body.csrfToken;
  assert.equal(cookieValue(crossRes, "zunari_csrf"), freshA);

  const rowA = await pool.query(
    "SELECT csrf_token_hash FROM sessions WHERE id = $1",
    [await pool.query("SELECT id FROM sessions WHERE session_token_hash = $1", [hashToken(sessionA.id)]).then((r) => r.rows[0].id)]
  );
  assert.equal(rowA.rows[0].csrf_token_hash, hashToken(freshA));

  // Cross-session API token is rejected for logout; fresh session-bound token works.
  const crossLogout = await request("POST", "/api/v1/auth/logout", {
    sessionId: sessionA.id,
    csrfToken: sessionB.csrfToken,
  });
  assert.equal(crossLogout.status, 403);
  assert.ok(await sessionService.validateSession(pool, sessionA.id));

  const goodLogout = await request("POST", "/api/v1/auth/logout", {
    sessionId: sessionA.id,
    csrfToken: freshA,
  });
  assert.equal(goodLogout.status, 200);
  assert.equal(await sessionService.validateSession(pool, sessionA.id), null);
  assert.ok(await sessionService.validateSession(pool, sessionB.id));

  // Expired session is rejected by /me even with its CSRF token.
  await pool.query(
    `UPDATE sessions
     SET created_at = now() - interval '2 hours',
         expires_at = now() - interval '1 hour',
         idle_expires_at = now() - interval '1 hour'
     WHERE session_token_hash = $1`,
    [hashToken(sessionB.id)]
  );
  const expiredMe = await request("GET", "/api/v1/auth/me", {
    sessionId: sessionB.id,
    csrfCookie: sessionB.csrfToken,
  });
  assert.equal(expiredMe.status, 401);
  assert.equal(expiredMe.body.error, "Authentication required");
});

test("login re-authentication rotates session and binds a fresh CSRF token", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("relogin@example.test");
  const oldSession = await sessionService.createSession(pool, { userId });
  await clearRateLimits();

  const res = await request("POST", "/api/v1/auth/login", {
    body: { email: "relogin@example.test", password: PASSWORD },
    cookie: `zunari_session=${oldSession.id}; zunari_csrf=${oldSession.csrfToken}`,
  });
  assert.equal(res.status, 200);
  const newSessionId = cookieValue(res, "zunari_session");
  const newCsrfToken = cookieValue(res, "zunari_csrf");
  assert.ok(newSessionId);
  assert.notEqual(newSessionId, oldSession.id);
  assert.notEqual(newCsrfToken, oldSession.csrfToken);
  assert.equal(res.body.csrfToken, newCsrfToken);

  assert.equal(await sessionService.validateSession(pool, oldSession.id), null);
  assert.ok(await sessionService.validateSession(pool, newSessionId));

  const oldTokenForNewSession = await request("POST", "/api/v1/auth/logout", {
    sessionId: newSessionId,
    csrfToken: oldSession.csrfToken,
  });
  assert.equal(oldTokenForNewSession.status, 403);
  assert.equal((await pool.query(
    "SELECT revoked_at FROM sessions WHERE session_token_hash = $1",
    [hashToken(newSessionId)]
  )).rows[0].revoked_at, null);

  const logout = await request("POST", "/api/v1/auth/logout", {
    sessionId: newSessionId,
    csrfToken: newCsrfToken,
  });
  assert.equal(logout.status, 200);
  const revoked = await pool.query(
    "SELECT revoked_at FROM sessions WHERE session_token_hash = $1",
    [hashToken(newSessionId)]
  );
  assert.ok(revoked.rows[0].revoked_at);
});

test("logout rejects missing, invalid, cross-session, and expired CSRF/session and revokes valid sessions", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("logout@example.test");
  const sessionA = await sessionService.createSession(pool, { userId });
  const sessionB = await sessionService.createSession(pool, { userId });
  const expiredSession = await sessionService.createSession(pool, { userId });

  const missing = await request("POST", "/api/v1/auth/logout", {
    sessionId: sessionA.id,
  });
  assert.equal(missing.status, 403);
  assert.equal(missing.body.error, "CSRF token required");

  const invalid = await request("POST", "/api/v1/auth/logout", {
    sessionId: sessionA.id,
    csrfToken: "wrong-token",
  });
  assert.equal(invalid.status, 403);
  assert.equal(invalid.body.error, "Invalid CSRF token");

  const cross = await request("POST", "/api/v1/auth/logout", {
    sessionId: sessionA.id,
    csrfToken: sessionB.csrfToken,
  });
  assert.equal(cross.status, 403);
  assert.equal(cross.body.error, "Invalid CSRF token");

  assert.ok(await sessionService.validateSession(pool, sessionA.id));
  assert.equal((await pool.query(
    "SELECT revoked_at FROM sessions WHERE session_token_hash = $1",
    [hashToken(sessionA.id)]
  )).rows[0].revoked_at, null);

  await pool.query(
    `UPDATE sessions
     SET created_at = now() - interval '2 hours',
         expires_at = now() - interval '1 hour',
         idle_expires_at = now() - interval '1 hour'
     WHERE session_token_hash = $1`,
    [hashToken(expiredSession.id)]
  );
  const expired = await request("POST", "/api/v1/auth/logout", {
    sessionId: expiredSession.id,
    csrfToken: expiredSession.csrfToken,
  });
  assert.equal(expired.status, 401);

  const valid = await request("POST", "/api/v1/auth/logout", {
    sessionId: sessionA.id,
    csrfToken: sessionA.csrfToken,
  });
  assert.equal(valid.status, 200);
  assert.equal(valid.body.status, "logged_out");
  const cleared = setCookies(valid);
  assert.equal(cleared.length, 2);
  assert.ok(cleared.some((header) => header.startsWith("zunari_session=;") && /Max-Age=0/.test(header)));
  assert.ok(cleared.some((header) => header.startsWith("zunari_csrf=;") && /Max-Age=0/.test(header)));

  const revokedRow = await pool.query(
    "SELECT revoked_at FROM sessions WHERE session_token_hash = $1",
    [hashToken(sessionA.id)]
  );
  assert.ok(revokedRow.rows[0].revoked_at);
  assert.equal(await sessionService.validateSession(pool, sessionA.id), null);
  assert.ok(await sessionService.validateSession(pool, sessionB.id));

  const replay = await request("POST", "/api/v1/auth/logout", {
    sessionId: sessionA.id,
    csrfToken: sessionA.csrfToken,
  });
  assert.equal(replay.status, 401);
});

// ---------------------------------------------------------------------------
// Email readiness, delivery logging, and token preservation
// ---------------------------------------------------------------------------

test("email readiness failures return generic 503 without tokens or delivery logs", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("readiness@example.test");
  const saved = saveEnv();
  try {
    clearEmailEnv();
    process.env.NODE_ENV = "production";

    await clearRateLimits();
    const resetUnavailable = await request("POST", "/api/v1/auth/password-reset/request", {
      body: { email: "readiness@example.test" },
    });
    assert.equal(resetUnavailable.status, 503);
    assert.deepEqual(resetUnavailable.body, { error: "Email delivery unavailable" });

    await clearRateLimits();
    const verifyUnavailable = await request("POST", "/api/v1/auth/verify-email/request", {
      body: { email: "readiness@example.test" },
    });
    assert.equal(verifyUnavailable.status, 503);
    assert.deepEqual(verifyUnavailable.body, { error: "Email delivery unavailable" });

    // Partial Gmail configuration is still not ready.
    process.env.EMAIL_TRANSPORT_READY = "true";
    process.env.GMAIL_API_ENABLED = "true";
    process.env.GMAIL_CLIENT_ID = "configured-client";
    await clearRateLimits();
    const partial = await request("POST", "/api/v1/auth/password-reset/request", {
      body: { email: "readiness@example.test" },
    });
    assert.equal(partial.status, 503);
    assert.deepEqual(partial.body, { error: "Email delivery unavailable" });
  } finally {
    restoreEnv(saved);
  }

  const resetTokens = await pool.query(
    "SELECT id FROM password_reset_tokens WHERE user_id = $1",
    [userId]
  );
  const verifyTokens = await pool.query(
    "SELECT id FROM email_verification_tokens WHERE user_id = $1",
    [userId]
  );
  const logs = await pool.query("SELECT id FROM email_delivery_logs");
  assert.equal(resetTokens.rowCount, 0);
  assert.equal(verifyTokens.rowCount, 0);
  assert.equal(logs.rowCount, 0);
});

test("production Gmail success records sent logs with provider gmail", { skip: !pool }, async () => {
  await resetRows();
  const resetUserId = await createUser("prod-success-reset@example.test");
  const verifyUserId = await createUser("prod-success-verify@example.test");
  const saved = saveEnv();
  const { handler, calls } = makeGmailHandler({ sendStatus: 200 });
  try {
    configureProductionGmail("prod-success-client");
    await withMockedExternalFetch(handler, async () => {
      await clearRateLimits();
      const resetRes = await request("POST", "/api/v1/auth/password-reset/request", {
        body: { email: "prod-success-reset@example.test" },
      });
      assert.equal(resetRes.status, 200);

      await clearRateLimits();
      const verifyRes = await request("POST", "/api/v1/auth/verify-email/request", {
        body: { email: "prod-success-verify@example.test" },
      });
      assert.equal(verifyRes.status, 200);
    });

    const resetToken = await pool.query(
      "SELECT id, used_at FROM password_reset_tokens WHERE user_id = $1",
      [resetUserId]
    );
    assert.equal(resetToken.rowCount, 1);
    assert.equal(resetToken.rows[0].used_at, null);
    const verifyToken = await pool.query(
      "SELECT id, used_at FROM email_verification_tokens WHERE user_id = $1",
      [verifyUserId]
    );
    assert.equal(verifyToken.rowCount, 1);
    assert.equal(verifyToken.rows[0].used_at, null);

    const logs = await pool.query(
      `SELECT user_id, email, type, status, error_code, error_message, provider
       FROM email_delivery_logs ORDER BY created_at, type`
    );
    assert.equal(logs.rowCount, 2);
    for (const row of logs.rows) {
      assert.equal(row.status, "sent");
      assert.equal(row.provider, "gmail");
      assert.equal(row.error_code, null);
      assert.equal(row.error_message, null);
    }
    const resetLog = logs.rows.find((row) => row.type === "password-reset");
    const verifyLog = logs.rows.find((row) => row.type === "verify-email");
    assert.equal(resetLog.user_id, resetUserId);
    assert.equal(resetLog.email, "prod-success-reset@example.test");
    assert.equal(verifyLog.user_id, verifyUserId);
    assert.equal(verifyLog.email, "prod-success-verify@example.test");
    // One OAuth refresh (cached) and two Gmail sends.
    assert.equal(calls.oauth, 1);
    assert.equal(calls.send, 2);
  } finally {
    restoreEnv(saved);
  }
});

test("production Gmail transient failure logs sanitized error and preserves token", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("prod-transient@example.test");
  const saved = saveEnv();
  const secret = "leak-secret-provider-token";
  const { handler } = makeGmailHandler({
    sendStatus: 500,
    sendErrorSecret: secret,
  });
  try {
    configureProductionGmail("prod-transient-client");
    const response = await withMockedExternalFetch(handler, () =>
      request("POST", "/api/v1/auth/password-reset/request", {
        body: { email: "prod-transient@example.test" },
      })
    );
    assert.equal(response.status, 503);
    assert.deepEqual(response.body, { error: "Email delivery unavailable" });
    assert.equal(JSON.stringify(response.body).includes(secret), false);
    assert.equal(JSON.stringify(response.body).includes("Provider failure"), false);

    const tokens = await pool.query(
      "SELECT id, used_at FROM password_reset_tokens WHERE user_id = $1",
      [userId]
    );
    assert.equal(tokens.rowCount, 1);
    assert.equal(tokens.rows[0].used_at, null, "delivery failure must not revoke token");

    const logs = await pool.query(
      `SELECT user_id, email, type, status, error_code, error_message, provider
       FROM email_delivery_logs`
    );
    assert.equal(logs.rowCount, 1);
    const row = logs.rows[0];
    assert.equal(row.user_id, userId);
    assert.equal(row.email, "prod-transient@example.test");
    assert.equal(row.type, "password-reset");
    assert.equal(row.status, "failed");
    assert.equal(row.provider, "gmail");
    assert.equal(row.error_code, "GMAIL_SERVER_ERROR");
    assert.equal(typeof row.error_message, "string");
    assert.ok(row.error_message.length <= 500);
    assert.equal(row.error_message.includes(secret), false);
    assert.equal(row.error_message.includes("\n"), false);
    assert.equal(row.error_message.includes("\r"), false);
  } finally {
    restoreEnv(saved);
  }
});

test("production Gmail timeout logs GMAIL_TIMEOUT, does not retry send, and preserves token", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("prod-timeout@example.test");
  const saved = saveEnv();
  const { handler, calls } = makeGmailHandler({ slowSend: true });
  try {
    configureProductionGmail("prod-timeout-client");
    process.env.GMAIL_OAUTH_TIMEOUT_MS = "1000";
    process.env.GMAIL_SEND_TIMEOUT_MS = "20";

    const response = await withMockedExternalFetch(handler, () =>
      request("POST", "/api/v1/auth/verify-email/request", {
        body: { email: "prod-timeout@example.test" },
      })
    );
    assert.equal(response.status, 503);
    assert.deepEqual(response.body, { error: "Email delivery unavailable" });

    const tokens = await pool.query(
      "SELECT id, used_at FROM email_verification_tokens WHERE user_id = $1",
      [userId]
    );
    assert.equal(tokens.rowCount, 1);
    assert.equal(tokens.rows[0].used_at, null);

    const logs = await pool.query(
      "SELECT status, provider, error_code, error_message FROM email_delivery_logs"
    );
    assert.equal(logs.rowCount, 1);
    assert.equal(logs.rows[0].status, "failed");
    assert.equal(logs.rows[0].provider, "gmail");
    assert.equal(logs.rows[0].error_code, "GMAIL_TIMEOUT");
    assert.equal(logs.rows[0].error_message, "Gmail API request timed out; delivery outcome unknown");
    assert.equal(calls.oauth, 1);
    assert.equal(calls.send, 1, "ambiguous timed-out send must not be retried");
  } finally {
    restoreEnv(saved);
  }
});

test("production Gmail OAuth credential failure preserves token and logs sanitized failure", { skip: !pool }, async () => {
  await resetRows();
  const userId = await createUser("prod-oauth-fail@example.test");
  const saved = saveEnv();
  const { handler, calls } = makeGmailHandler({ refreshStatus: 401 });
  try {
    configureProductionGmail("prod-oauth-fail-client");
    const response = await withMockedExternalFetch(handler, () =>
      request("POST", "/api/v1/auth/password-reset/request", {
        body: { email: "prod-oauth-fail@example.test" },
      })
    );
    assert.equal(response.status, 503);
    assert.deepEqual(response.body, { error: "Email delivery unavailable" });
    assert.equal(calls.send, 0);

    const tokens = await pool.query(
      "SELECT id, used_at FROM password_reset_tokens WHERE user_id = $1",
      [userId]
    );
    assert.equal(tokens.rowCount, 1);
    assert.equal(tokens.rows[0].used_at, null);

    const logs = await pool.query(
      "SELECT status, provider, error_code, error_message FROM email_delivery_logs"
    );
    assert.equal(logs.rowCount, 1);
    assert.equal(logs.rows[0].status, "failed");
    assert.equal(logs.rows[0].provider, "gmail");
    assert.equal(logs.rows[0].error_code, "OAUTH_CREDENTIALS_INVALID");
    assert.equal(logs.rows[0].error_message.includes("provider secret detail"), false);
  } finally {
    restoreEnv(saved);
  }
});
