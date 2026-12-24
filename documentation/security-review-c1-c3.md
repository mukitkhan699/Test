# ZUNARI C1-C3 Security Review

## Verified controls

- Passwords use Node.js 24 built-in Argon2id with random salts.
- Credential failures use generic authentication responses.
- Sessions use random identifiers and database-side SHA-256 hashes.
- Session absolute and inactivity expiry are enforced.
- Session identifiers rotate after login and role/security changes.
- Cookies are HttpOnly, SameSite=Lax, and Secure in production.
- State-changing logout requires CSRF.
- Authorization roles and permissions come from PostgreSQL.
- Administrative role/status operations require an authenticated Administrator.
- Article ownership is checked against the database author ID.
- Administrative role/status operations revoke relevant sessions.
- Audit logs record role changes and account status changes.

## Current limitations

- Authentication API remains disabled unless `AUTH_API_ENABLED=true`.
- Registration/login rate limiting is process-local and not distributed.
- Password reset and account verification token operations are not implemented.
- CSRF tokens are returned after login and must be sent by future authenticated clients.
- Login and registration origin checks depend on configured host/origin values.
- No role-based public article editor or admin dashboard exists.
- Session cleanup is periodic and can be run by a scheduled/manual process too.
- Audit retention, export, and tamper-evident storage require operational policy.
