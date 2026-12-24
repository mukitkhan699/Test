const test = require("node:test");
const assert = require("node:assert/strict");
const { readDatabaseConfig } = require("../../src/config/database");

test("database configuration requires DATABASE_URL", () => {
  assert.throws(
    () => readDatabaseConfig({}),
    /DATABASE_URL is required/
  );
});

test("database configuration reads pool and SSL settings", () => {
  const config = readDatabaseConfig({
    DATABASE_URL: "postgres://localhost/zunari",
    DATABASE_POOL_MAX: "17",
    DATABASE_IDLE_TIMEOUT_MS: "12000",
    DATABASE_CONNECTION_TIMEOUT_MS: "2500",
    DATABASE_SSL: "true",
  });

  assert.equal(config.max, 17);
  assert.equal(config.idleTimeoutMillis, 12000);
  assert.equal(config.connectionTimeoutMillis, 2500);
  assert.deepEqual(config.ssl, { rejectUnauthorized: true });
});
