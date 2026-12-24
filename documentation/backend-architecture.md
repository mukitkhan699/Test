# ZUNARI Backend Architecture

## System boundaries

ZUNARI remains a multi-page vanilla HTML, CSS, and JavaScript publication. The existing files stay at the repository root so their URLs, asset paths, PWA scope, RSS, and sitemap remain unchanged.

The Node.js/Express backend is additive. It serves the existing static website and exposes REST endpoints under `/api/v1`. Phase B does not migrate static articles or implement authentication.

## Technology

- Node.js 20 or newer
- Express
- PostgreSQL with `pg`
- SQL migration files
- Server-side session storage in PostgreSQL for a later phase
- Backblaze B2 S3-compatible object storage for a later phase
- AWS SDK for JavaScript v3 when storage is implemented
- Render Web Service and managed PostgreSQL

## Database integration

`src/config/database.js` validates environment configuration and creates a PostgreSQL pool. `src/database/pool.js` provides the shared pool. `src/database/transaction.js` supplies commit/rollback helpers.

The application validates database connectivity during startup and exposes `GET /api/v1/health`. Database failures return an unavailable state without starting as a healthy process.

The application does not synchronize or alter the schema on startup.

## Static integration

Express uses the repository root as its static directory. Existing paths such as `/Blogs/...html`, `/pdfs/...pdf`, `/authors/...html`, and `/images/...` remain valid. API paths are handled before or separately from static fallback.

No static articles are copied or migrated into PostgreSQL during this phase.

## Storage architecture

Database records for media and PDFs store ownership and object metadata only. A future provider-independent storage interface will translate to Backblaze B2 through the S3-compatible API. Credentials remain server-side environment variables. Buckets remain private by default.

## Deployment

Render supplies `DATABASE_URL`, `PORT`, `NODE_ENV`, and optional TLS settings. Render's filesystem is not durable media storage. The health endpoint supports Render health checks.

SIGTERM and SIGINT handlers close the HTTP listener and PostgreSQL pool before process exit.
