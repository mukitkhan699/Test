# ZUNARI Database Operations

## Local setup

Phase C1 requires Node.js 24 or newer because password hashing uses Node's built-in
`crypto.argon2Sync("argon2id", ...)` implementation. No additional Argon2 package is introduced.

Install PostgreSQL and create a development database and role:

```sql
CREATE USER zunari WITH PASSWORD 'replace-for-local-use';
CREATE DATABASE zunari OWNER zunari;
```

Copy `.env.example` to `.env` and set `DATABASE_URL`.

Install dependencies:

```bash
corepack enable
corepack npm install
```

## Migration commands

```bash
npm run db:migrate
npm run db:migrate:status
npm run db:rollback
```

`db:migrate` applies pending numbered migrations in lexicographic order inside transactions. `schema_migrations` prevents duplicate execution. `db:rollback` removes the latest migration only when a matching `.down.sql` file exists.

Rollbacks are not a substitute for backups and can fail if application data now depends on removed structures.

## Test database

Set `TEST_DATABASE_URL` only to a disposable PostgreSQL database:

```bash
TEST_DATABASE_URL=postgres://zunari:zunari@127.0.0.1:5432/zunari_test npm test
```

Tests never target `DATABASE_URL` for test database access. Integration tests require a real PostgreSQL instance.

## GitHub Actions database verification

PostgreSQL integration tests run in `.github/workflows/postgresql-integration.yml` using a temporary PostgreSQL 16 service container.

The workflow:

1. Starts PostgreSQL with a disposable database and test-only credentials.
2. Performs an HTTP-independent health check with `pg_isready`.
3. Installs Node.js and dependencies with `npm ci`.
4. Runs unit tests without `TEST_DATABASE_URL`.
5. Runs migration and PostgreSQL integration tests with `TEST_DATABASE_URL`.
6. Verifies migration status, duplicate prevention, rollback, schema relationships, and transactions.
7. Fails if PostgreSQL integration test output contains an unexpected skip.

The workflow does not connect to Render or any production database. Production credentials are never accepted or stored in the workflow.

Local `npm test` may skip integration tests when `TEST_DATABASE_URL` is unset. A green local unit run is not PostgreSQL integration evidence. Only the GitHub Actions integration job proves PostgreSQL compatibility.

## Environment

Required:

- `DATABASE_URL`

Optional:

- `DATABASE_SSL=true`
- `DATABASE_POOL_MAX`
- `DATABASE_IDLE_TIMEOUT_MS`
- `DATABASE_CONNECTION_TIMEOUT_MS`
- `PORT`
- `NODE_ENV=production`

For Render, set `DATABASE_SSL=true` when the managed PostgreSQL endpoint requires it. Never commit `.env` or credentials.

## B2 variables

Reserved for future storage implementation:

- `B2_ENDPOINT`
- `B2_REGION`
- `B2_BUCKET`
- `B2_KEY_ID`
- `B2_APPLICATION_KEY`

These are not used during Phase B.

## Production migrations

1. Take a verified database backup and record the migration version.
2. Run migrations only from a reviewed release artifact.
3. Confirm migration status before and after.
4. Use a Render release/pre-deploy command only after backup and rollback procedures are validated.
5. Monitor health, pool saturation, slow queries, and migration duration.
6. Never run rollback automatically during a failed deploy.

## Troubleshooting

- `DATABASE_URL is required`: set the environment variable.
- TLS errors: configure `DATABASE_SSL` and verify the provider certificate policy.
- Pool exhaustion: reduce concurrency or raise `DATABASE_POOL_MAX` within the PostgreSQL provider limit.
- Migration already exists: inspect `schema_migrations`; do not edit or delete records to bypass execution.
- Migration failure: PostgreSQL rolls back supported transactional migration SQL. Diagnose the server error and restore from backup if a migration altered data manually.
