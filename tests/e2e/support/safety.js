function assertSafeTestDatabaseUrl(value) {
  if (!value) {
    throw new Error("TEST_DATABASE_URL is required for browser E2E tests.");
  }

  let parsed;
  try {
    parsed = new URL(value);
  } catch (_error) {
    throw new Error("TEST_DATABASE_URL is not a valid database URL.");
  }

  if (!["postgres:", "postgresql:"].includes(parsed.protocol)) {
    throw new Error("TEST_DATABASE_URL must be a PostgreSQL URL.");
  }

  const host = parsed.hostname.toLowerCase();
  const loopback =
    host === "127.0.0.1" ||
    host === "localhost" ||
    host === "::1" ||
    host === "[::1]";
  if (!loopback) {
    throw new Error(
      "Refusing to run browser E2E tests against a non-loopback database."
    );
  }

  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!/(^|[-_])(test|e2e)([-_]|$)/i.test(databaseName)) {
    throw new Error(
      "Refusing to run browser E2E tests against a database whose name does not identify it as a test database."
    );
  }

  return value;
}

module.exports = { assertSafeTestDatabaseUrl };
