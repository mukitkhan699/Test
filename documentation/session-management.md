# ZUNARI Session Management

## Session values

Session identifiers and CSRF tokens are 32 random bytes encoded with base64url.
The database stores only SHA-256 hashes of these values. The browser receives only
the session identifier in an HttpOnly cookie and the CSRF token in a successful
login response.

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

Logout sets the same cookie name with an empty value, `Max-Age=0`, and a past expiry.

## Rotation and invalidation

Login creates a new session and revokes an existing session supplied by the session cookie.
Logout revokes the database session. Expired, idle, revoked, and disabled-account sessions
are rejected by middleware.

## CSRF

CSRF uses a session-bound 32-byte token hash stored in `sessions.csrf_token_hash`.
State-changing logout requests require `X-CSRF-Token`. Other cookie-authenticated state
changing endpoints must use the same middleware.

Registration and login also reject browser `Origin` headers that do not match
the request host or an explicitly configured `CORS_ALLOWED_ORIGINS` value.

## Cleanup

The server runs an unreferenced periodic cleanup every 30 minutes. The cleanup deletes
idle, absolute-expired, and revoked sessions. It also keeps cleanup possible outside the
server process through `cleanupExpiredSessions()`.
