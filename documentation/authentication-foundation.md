# ZUNARI Authentication Foundation

## Scope

Phase C1 implements registration, Argon2id password hashing, credential verification,
server-side validation, and Reader role assignment. It does not create sessions,
cookies, CSRF protection, logout, password reset, or public account forms.

## Password hashing

Password utilities use Node.js 24's built-in `crypto.argon2Sync()` implementation.
Argon2id parameters are:

- memory: 65536 KiB
- passes: 3
- parallelism: 4
- digest length: 32 bytes
- random salt: 16 bytes

Hashes use the PHC-like format:

```text
$argon2id$v=19$m=65536,t=3,p=4$<salt>$<digest>
```

Verification is timing-safe. Password values are never stored or written to logs.

## Password policy

Passwords must:

- contain 12 to 128 characters
- include at least three of: lowercase, uppercase, numeric, and special characters

## Registration

`POST /api/v1/auth/register` is disabled unless `AUTH_API_ENABLED=true`.

The request accepts `email`, `displayName`, and `password`. Role and privilege fields
are ignored. The registration transaction creates an active account and assigns the
existing `reader` role. It never assigns Administrator or Editor privileges.

Duplicate and database errors return generic registration responses where possible.

## Login

`POST /api/v1/auth/login` is disabled unless `AUTH_API_ENABLED=true`.

Login verifies email, account status, and Argon2id credentials. Wrong passwords,
unknown accounts, disabled accounts, and deleted accounts return the same generic
authentication failure response. A successful credential check updates
`last_login_at` but does not create a session.

## Rate limiting

C1 uses lightweight in-memory IP-based limiters:

- registration: 10 attempts per 15 minutes
- login: 5 attempts per 15 minutes

This is process-local and not durable. Distributed or multi-instance rate limiting
must be added before public exposure.

## Remaining for C2

- PostgreSQL-backed sessions
- HttpOnly, Secure, SameSite cookies
- Session rotation and revocation
- CSRF protection
- Logout
- Authentication middleware
