# Browser E2E Verification

Browser end-to-end coverage exercises the real static UI and the real Express
API with Playwright and Chromium against a disposable PostgreSQL test database.
Tests never use production configuration, real accounts, real email addresses,
or live Gmail/OAuth calls.

## Coverage

| Area | Spec | What is verified |
| --- | --- | --- |
| A. Public pages | `tests/e2e/public.spec.js` | Homepage and public pages load, internal links resolve, auth state appears in navigation, login/register entry points work. |
| B. Registration | `tests/e2e/registration.spec.js` | Valid registration, missing fields, invalid email, weak password, duplicate handling, ignored privileged role/status input, and the default `reader` role. |
| C. Login, sessions, CSRF | `tests/e2e/authentication.spec.js` | Valid/invalid login, HttpOnly/SameSite cookie behavior, reload persistence, `/me` CSRF restoration, stale-cookie recovery, cross-session token rejection, idle/absolute expiry. |
| D. Logout | `tests/e2e/logout.spec.js` | Valid logout, server session revocation, cleared cookies, post-logout denial, browser-back revalidation, visible failure without false logout, missing-CSRF rejection. |
| E. Password reset | `tests/e2e/password-reset.spec.js` | Reachable UI, validation, generic no-enumeration responses, synthetic hashed tokens, invalid/expired/single-use token behavior, password change, old-password rejection. |
| F. Email verification | `tests/e2e/email-verification.spec.js` | Reachable UI, validation, generic responses, invalid/expired/single-use tokens, successful verification, audit record, expected UI messages. |
| G. Authorization | `tests/e2e/authorization.spec.js` | Anonymous/reader denial for admin pages and APIs, client-side role/storage/header tampering ignored, server-side enforcement, controlled administrator fixture and role update audit. |
| H. Profile/navigation | `tests/e2e/profile.spec.js` | `{ status, user }` wrapper handling, rendered email/roles/account status, authenticated navigation and critical links. |
| I. Stability | `tests/e2e/stability.spec.js` | Console errors, failed local requests, HTTP errors, unhandled page errors, navigation failures, and desktop/mobile auth form layout. |

Every browser test runs automated diagnostics and fails on unexpected console
errors, unhandled page errors, failed local requests, or unexpected local HTTP
error responses. Expected negative-test responses are explicitly allow-listed
per test. Public-page Unsplash images are fulfilled with a local transparent
image via Playwright routing so tests remain deterministic. Service workers are
blocked in E2E contexts so request interception is deterministic; the existing
unit-level service-worker assertions remain in the regular test suite.

## Isolated test server and data

`tests/e2e/support/start-server.js` starts Express on `127.0.0.1` and applies
the current migrations before listening. It refuses to start unless:

- `TEST_DATABASE_URL` points to a PostgreSQL loopback host (`127.0.0.1`,
  `localhost`, or `::1`).
- The database name identifies it as a test/E2E database (contains `test` or
  `e2e`).
- `NODE_ENV` is not `production`.

The server forces test-only process environment values: `NODE_ENV=test`,
`AUTH_API_ENABLED=true`, `GMAIL_API_ENABLED=false`,
`EMAIL_TRANSPORT_READY=false`, `DATABASE_SSL=false`, and removes Gmail and
admin-provision credentials inherited from the environment. Production
defaults in `.env.example` and application code are not changed. In
`NODE_ENV=test`, token emails use the existing simulated development transport;
only synthetic `@example.test` recipient addresses are logged, never plaintext
tokens or passwords.

Fixtures in `tests/e2e/support/test-db.js` create synthetic users, controlled
role assignments, and hashed password-reset/email-verification tokens directly
in the disposable database. `tests/e2e/support/fixtures.js` clears
`rate_limits` before each test for deterministic rate-limit state. Tests use
unique synthetic emails and do not rely on seeded production data.

## Local NetHunter setup

The existing NetHunter Playwright installation was reused; no browser or
system package was downloaded for local verification.

- Playwright package: `/home/kali/vyora/node_modules/playwright` (1.66.1)
- Cached Chromium headless shell:
  `/root/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux-arm64/chrome-headless-shell`
- Node.js: 24.x

Do not run `playwright install` locally when the cached browser already exists.
Pass `NODE_PATH` so the tests resolve the existing `playwright/test` export, and
pass the explicit browser path through `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`
rather than hard-coding a machine path in repository files.

On this host a disposable PostgreSQL 18.6 cluster was started outside the
repository at `/tmp/opencode/m37-pg` on `127.0.0.1:55432` with database
`zunari_e2e_test`. Because the NetHunter kernel rejects SysV shared-memory calls
needed by the default PostgreSQL configuration, the local test cluster was run
with PostgreSQL's `shared_memory_type=mmap`/`dynamic_shared_memory_type=posix`
settings and a test-only `LD_PRELOAD` shim in `/tmp/opencode`. Neither the shim
nor the cluster data is part of this repository. On a normal local PostgreSQL
installation, create any disposable loopback database whose name contains
`test` or `e2e` and point `TEST_DATABASE_URL` at it.

Example local run:

```bash
NODE_PATH=/home/kali/vyora/node_modules \
PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/root/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux-arm64/chrome-headless-shell \
TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/zunari_e2e_test \
/home/kali/vyora/node_modules/.bin/playwright test \
  --config tests/e2e/playwright.config.js
```

### Environment variables

| Variable | Purpose |
| --- | --- |
| `TEST_DATABASE_URL` | Required. Loopback PostgreSQL URL for a disposable test/E2E database. |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` | Optional local browser executable override. Omit in CI to use Playwright's installed browser. |
| `E2E_PORT` | Optional test server port (default `4317`). |
| `E2E_BASE_URL` | Optional existing server URL; when set, Playwright does not start its own test server. |
| `CI` | Enables CI reporters (line, HTML report, JSON) when truthy. |

## GitHub Actions

`.github/workflows/browser-e2e.yml` runs on pull requests, pushes to `main`, and
manual dispatch. It uses Node.js 24 and a PostgreSQL 16 service container named
`zunari_e2e_test`. The workflow installs the repository's locked application
dependencies, then provisions Playwright 1.66.1 and Chromium in an isolated
temporary directory outside the repository dependencies (no duplicate entry in
`package.json`/`package-lock.json`). Browser tests run through the isolated CLI
with `NODE_PATH` pointing at that temporary install.

On failure or success, the workflow uploads the Playwright HTML report and
`test-results` directory as a short-lived artifact. These artifacts contain
only synthetic fixture data and browser diagnostics; no production secrets are
provided to the job. The existing `postgresql-integration.yml` unit, database,
migration, and frontend-preservation checks are unchanged.

## Chromium troubleshooting

- `Executable doesn't exist`: verify the cached path matches the installed
  Playwright version; on NetHunter use the cached headless shell path above
  with `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`. In CI, ensure the
  `PLAYWRIGHT_BROWSERS_PATH` env variable is present for both the install and
  test steps.
- Browser startup fails before tests run: inspect missing shared-library errors
  from Chromium. Do not install packages or run `playwright install` locally if
  an existing cached browser works; diagnose the executable first. CI may
  provision its own isolated Chromium with `--with-deps`.
- `TEST_DATABASE_URL` rejected: use a loopback host and a database name
  containing `test` or `e2e`. Never point these tests at production.
- Port already in use: set `E2E_PORT` to another loopback port.

## Known limitations

- There is no browser admin UI; authorization coverage verifies admin API
  enforcement and direct `/admin.html` access returns 404.
- Email delivery is intentionally not sent. Token flows use synthetic database
  fixtures and the simulated non-production transport; live Gmail/OAuth is out
  of scope and disabled.
- External decorative images are stubbed in Playwright to avoid depending on
  network access and third-party availability.
- Service workers are blocked in browser E2E contexts; their cache behavior is
  covered by existing unit/static assertions.
- Session expiration is tested by updating synthetic session rows in the test
  database rather than waiting for real wall-clock expiry.
