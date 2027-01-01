# ZUNARI Email Delivery and OAuth Helper

## Delivery logging

Production Gmail delivery attempts are recorded in `email_delivery_logs`
(`status = sent` when Gmail accepts the message, `status = failed` otherwise,
with `provider = gmail`). Logging is best-effort: a failed log insert never
changes the result of an already-accepted send and never hides the original
delivery error. Error codes and messages are truncated and sanitized/redacted
before persistence, and provider error details are not returned to API clients.
Plaintext password-reset and email-verification tokens are never logged.

## Readiness

Production email routes require `NODE_ENV=production`, explicit
`EMAIL_TRANSPORT_READY=true`, `GMAIL_API_ENABLED=true`, and complete valid Gmail
credentials/sender configuration. Readiness is checked before issuing a
password-reset or verification token, and the default configuration keeps
delivery disabled. Generic anti-enumeration responses are preserved when
delivery is available; delivery failures do not revoke valid tokens except
for an explicitly permanent recipient-specific rejection.

## Timeouts

Gmail API requests use `AbortController`-based timeouts:

- `GMAIL_OAUTH_TIMEOUT_MS` (fallback `GMAIL_HTTP_TIMEOUT_MS`, default 10000 ms)
  bounds OAuth refresh requests.
- `GMAIL_SEND_TIMEOUT_MS` (fallback `GMAIL_HTTP_TIMEOUT_MS`, default 10000 ms)
  bounds `messages.send` requests.

Timeouts are reported as distinct `OAUTH_TIMEOUT` / `GMAIL_TIMEOUT` errors and
distinguished from generic network failures. A timed-out Gmail send is
ambiguous (the message may already have been accepted) and is never retried
automatically. Timers are cleared after each request.

## Local OAuth helper

`scripts/oauth-gmail.js` reads the client ID/secret only from environment
variables, binds its temporary callback listener to `127.0.0.1`, validates a
single-use random `state` value, and bounds token exchange with an
`AbortController` timeout (`OAUTH_TOKEN_TIMEOUT_MS`, default 10000 ms).

It never prints the client secret, authorization code, access token, or
refresh token. Only the refresh token is persisted, to the gitignored local
path `.oauth-tokens/gmail-refresh-token` (override with
`GMAIL_REFRESH_TOKEN_FILE` only for a local path), created exclusively with
mode `0600`. An existing credential file is never overwritten.
