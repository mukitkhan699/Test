# ZUNARI Authorization

## Roles

Authorization is resolved from `user_roles` and `roles` in PostgreSQL. Browser-supplied
role values are never trusted.

| Permission | Administrator | Editor | Contributor | Reader |
|---|---|---|---|---|
| Manage users/accounts/roles | Yes | No | No | No |
| Audit and platform settings | Yes | No | No | No |
| Manage, approve, publish, archive articles | Yes | Limited editorial actions | No | No |
| Review submitted articles | Yes | Yes | No | No |
| Create and submit own articles | Yes | No | Yes | No |
| Manage own profile/newsletter | Yes | Yes | Yes | Yes |

Permissions are centralized in `src/services/authorization-service.js`.

## Administrative safeguards

- Role assignment and account status endpoints require an authenticated Administrator.
- Administrator assignment and role replacement require CSRF validation.
- Administrator role changes are denied when the actor is the target.
- The last active Administrator cannot be suspended or demoted.
- Security-sensitive role/status changes revoke target sessions.
- Role changes and account status changes create audit-log records.
- Passwords, session identifiers, and CSRF values are never written to audit metadata.

## Ownership

Contributor mutations require that `article.author_id` matches the authenticated user
and that the article is in `draft` or `changes_requested`. Published articles cannot be
edited by a Contributor. Editors may access submitted review states; Administrators may
manage all content.

## Initial administrator provisioning

Do not create a hardcoded production Administrator or expose public provisioning.

For a controlled initial setup:

1. Register or provision a real account through an approved administrative process.
2. Connect to PostgreSQL through a short-lived administrative job or maintenance shell.
3. Assign the `administrator` role transactionally and verify exactly one Administrator
   record exists.
4. Use the new session to complete administrative setup.
5. Revoke temporary maintenance access and review the audit trail.

## Rate limiting

Registration/login limiting remains process-local. It does not coordinate multiple
Render instances or restarts. A future distributed implementation should use a shared
store or Render/edge rate limiting, with PostgreSQL or provider infrastructure, but
Redis or another substantial store is not introduced in C3.
