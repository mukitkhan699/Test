# ZUNARI Session Management

## Session values

Session identifiers and CSRF tokens are 32 random bytes encoded with base64url.
The database stores only SHA-256 hashes of these values. The browser receives the
session identifier and a CSRF token in HttpOnly cookies, and the CSRF token is also
returned in a successful login response. GET `/api/v1/auth/me` returns the active
session's CSRF token (validated against the session's stored hash) so the frontend can
restore it after a reload without putting tokens in local or session storage.

## Expiration

- Absolute lifetime: 24 hours by default.
- Inactivity lifetime: 2 hours by default.
- Both durations may be configured with environment variables.
- Successful session validation refreshes inactivity but not absolute expiry.

## Cookies

The session cookie is:

- `HttpOnly`
- `Secure` in `NODE_ENV=production`
- `SameSite=Lax`
- `Path=/`
- given an explicit `Expires` value
- omitted from the `Domain` attribute

The CSRF cookie uses the same attributes and lifetime as the session cookie. It is
never used as the sole proof of a request: the supplied token must hash to the value
stored in the active session row.

Logout clears both cookies with empty values, `Max-Age=0`, and a past expiry. The UI
reports a logout error unless the server confirms the session was revoked; it does not
clear local auth state on failure.

## Rotation and invalidation

Login creates a new session and revokes an existing session supplied by the session cookie.
Logout revokes the database session. Expired, idle, revoked, and disabled-account sessions
are rejected by middleware.

## CSRF

CSRF uses a session-bound 32-byte token hash stored in `sessions.csrf_token_hash`.
State-changing logout requests require `X-CSRF-Token` matching the active session's
hash, compared in constant time. Missing, invalid, cross-session, and expired sessions
are rejected. If `/me` is called without a valid CSRF cookie for the active session
(for example after a reload or a stale cross-session cookie), the server rotates the
stored hash to a fresh token bound to that session and sets the HttpOnly cookie again.
Other cookie-authenticated state-changing endpoints must use the same middleware.

Registration and login also reject browser `Origin` headers that do not match
the request host or an explicitly configured `CORS_ALLOWED_ORIGINS` value.

## Cleanup

The server runs an unreferenced periodic cleanup every 30 minutes. The cleanup deletes
idle, absolute-expired, and revoked sessions. It also keeps cleanup possible outside the
server process through `cleanupExpiredSessions()`.
