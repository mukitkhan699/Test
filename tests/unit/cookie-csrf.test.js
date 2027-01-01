const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parseCookies,
  clearSessionCookie,
  serializeCookie,
  serializeCsrfCookie,
  clearCsrfCookie,
  CSRF_COOKIE_NAME,
} = require("../../src/utils/cookies");
const { randomToken, hashToken } = require("../../src/utils/crypto");
const { requireCsrf } = require("../../src/middleware/csrf");
const sessionService = require("../../src/services/session-service");

test("cookie parser handles session cookies", () => {
  assert.deepEqual(
    parseCookies("zunari_session=abc%2F123; other=value"),
    { zunari_session: "abc/123", other: "value" }
  );
});

test("session cookie serialization includes secure browser attributes", () => {
  process.env.NODE_ENV = "production";
  const cookie = serializeCookie("zunari_session", "secret", {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    expires: new Date("2030-01-01T00:00:00Z"),
  });
  assert.match(cookie, /zunari_session=secret/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /Expires=/);
});

test("session cookie clearing uses empty value and past expiry", () => {
  process.env.NODE_ENV = "test";
  const cookie = clearSessionCookie();
  assert.match(cookie, /^zunari_session=;/);
  assert.match(cookie, /Expires=Thu, 01 Jan 1970/);
  assert.match(cookie, /Max-Age=0/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
});

test("CSRF cookie serialization is HttpOnly, SameSite=Lax, and session-scoped", () => {
  process.env.NODE_ENV = "production";
  const expiresAt = new Date("2030-01-01T00:00:00Z");
  const cookie = serializeCsrfCookie("csrf-token-value", expiresAt);
  assert.equal(CSRF_COOKIE_NAME, "zunari_csrf");
  assert.match(cookie, /^zunari_csrf=csrf-token-value;/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /Expires=/);
  assert.equal(cookie.includes("zunari_session"), false);

  process.env.NODE_ENV = "test";
  const cleared = clearCsrfCookie();
  assert.match(cleared, /^zunari_csrf=;/);
  assert.match(cleared, /Expires=Thu, 01 Jan 1970/);
  assert.match(cleared, /Max-Age=0/);
  assert.match(cleared, /HttpOnly/);
});

test("session CSRF validation compares hashes in timing-safe way", () => {
  const token = randomToken();
  const storedHash = hashToken(token);
  assert.equal(sessionService.isValidCsrfToken(token, storedHash), true);
  assert.equal(sessionService.isValidCsrfToken("wrong-token", storedHash), false);
  assert.equal(sessionService.isValidCsrfToken("", storedHash), false);
  assert.equal(sessionService.isValidCsrfToken(null, storedHash), false);
  assert.equal(sessionService.isValidCsrfToken(token, null), false);
  assert.equal(sessionService.isValidCsrfToken(token, token), false);
});

test("CSRF rejects missing, invalid, and cross-session tokens", () => {
  const invoke = (headers, auth) => {
    let status;
    let body;
    const req = {
      auth,
      get(name) { return headers[name.toLowerCase()] || null; },
    };
    const res = {
      status(code) { status = code; return this; },
      json(value) { body = value; return this; },
    };
    let nextCalled = false;
    requireCsrf(req, res, () => { nextCalled = true; });
    return { status, body, nextCalled };
  };

  const token = randomToken();
  const auth = { csrfTokenHash: hashToken(token) };
  assert.equal(invoke({}, auth).status, 403);
  assert.equal(invoke({ "x-csrf-token": "wrong" }, auth).status, 403);
  assert.equal(invoke({ "x-csrf-token": randomToken() }, auth).status, 403);
  assert.equal(invoke({ "x-csrf-token": token }, { csrfTokenHash: null }).status, 403);
  assert.equal(invoke({ "x-csrf-token": token }, { csrfTokenHash: "not-a-hash" }).status, 403);
  assert.equal(invoke({ "x-csrf-token": token }, auth).nextCalled, true);
});
