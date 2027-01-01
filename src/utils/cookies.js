const SESSION_COOKIE_NAME = "zunari_session";
const CSRF_COOKIE_NAME = "zunari_csrf";

function parseCookies(header) {
  if (typeof header !== "string" || !header) return {};
  const cookies = {};
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 1) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

function getSessionCookieOptions(req, expiresAt) {
  const production = process.env.NODE_ENV === "production";
  return {
    httpOnly: true,
    secure: production,
    sameSite: "Lax",
    path: "/",
    expires: expiresAt,
  };
}

function serializeCookie(name, value, options) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path || "/"}`];
  if (options.httpOnly) parts.push("HttpOnly");
  if (options.secure) parts.push("Secure");
  if (options.sameSite) parts.push(`SameSite=${options.sameSite}`);
  if (options.expires) parts.push(`Expires=${options.expires.toUTCString()}`);
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  return parts.join("; ");
}

function clearSessionCookie(req) {
  return serializeCookie(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "Lax",
    path: "/",
    expires: new Date(0),
    maxAge: 0,
  });
}

// CSRF token cookie used to restore the per-session CSRF token after a
// browser reload. It is HttpOnly because only the server needs to read it
// (via /me); the frontend keeps its in-memory copy synchronized from the
// response body. It never contains the session identifier.
function serializeCsrfCookie(csrfToken, expiresAt) {
  return serializeCookie(CSRF_COOKIE_NAME, csrfToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "Lax",
    path: "/",
    expires: expiresAt,
  });
}

function clearCsrfCookie() {
  return serializeCookie(CSRF_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "Lax",
    path: "/",
    expires: new Date(0),
    maxAge: 0,
  });
}

module.exports = {
  SESSION_COOKIE_NAME,
  CSRF_COOKIE_NAME,
  parseCookies,
  getSessionCookieOptions,
  serializeCookie,
  clearSessionCookie,
  serializeCsrfCookie,
  clearCsrfCookie,
};
