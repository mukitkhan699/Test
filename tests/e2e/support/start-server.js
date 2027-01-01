#!/usr/bin/env node
// Starts an isolated E2E test server only for disposable loopback databases.
// Production is refused explicitly; email/Gmail remain disabled.

const { assertSafeTestDatabaseUrl } = require("./safety");

function fail(message) {
  console.error(`[e2e] ${message}`);
  process.exit(1);
}

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
try {
  assertSafeTestDatabaseUrl(testDatabaseUrl);
} catch (error) {
  fail(error.message);
}

if (process.env.NODE_ENV === "production") {
  fail("Refusing to start browser E2E tests with NODE_ENV=production.");
}

const port = Number(process.env.E2E_PORT || 4317);

function applyTestEnvironment() {
  process.env.DATABASE_URL = testDatabaseUrl;
  process.env.DATABASE_SSL = "false";
  process.env.NODE_ENV = "test";
  process.env.PORT = String(port);
  process.env.AUTH_API_ENABLED = "true";
  process.env.GMAIL_API_ENABLED = "false";
  process.env.EMAIL_TRANSPORT_READY = "false";
  process.env.CORS_ALLOWED_ORIGINS = "";
  delete process.env.GMAIL_CLIENT_ID;
  delete process.env.GMAIL_CLIENT_SECRET;
  delete process.env.GMAIL_REFRESH_TOKEN;
  delete process.env.GMAIL_SENDER_ADDRESS;
  delete process.env.ADMIN_PROVISION_TOKEN;
}

applyTestEnvironment();

// Requiring migrate.js loads dotenv; reapply explicit test-only values before
// requiring the application modules.
const { migrateUp } = require("../../../src/database/migrate");
const pool = require("../../../src/database/pool");
applyTestEnvironment();
const createApp = require("../../../src/app");

async function main() {
  await migrateUp(pool);
  const app = createApp();
  const server = app.listen(port, "127.0.0.1", () => {
    console.log(`[e2e] test server listening on 127.0.0.1:${port}`);
  });

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close(async () => {
      try {
        await pool.end();
      } finally {
        process.exit(0);
      }
    });
    setTimeout(() => process.exit(0), 5000).unref();
  }

  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
  server.once("error", async (error) => {
    console.error(`[e2e] server failed: ${error.code || "UNKNOWN"}`);
    try {
      await pool.end();
    } finally {
      process.exit(1);
    }
  });
  process.on("SIGTERM", () => shuttingDown || shutdown("SIGTERM"));
}

main().catch(async (error) => {
  console.error(`[e2e] startup failed: ${error.code || error.name || "ERROR"}`);
  try {
    await pool.end();
  } catch (_error) {
    // Ignore cleanup failure.
  }
  process.exit(1);
});
