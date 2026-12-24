const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");
const { withTransaction } = require("../../src/database/transaction");

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const pool = testDatabaseUrl ? new Pool({ connectionString: testDatabaseUrl }) : null;

test("PostgreSQL connectivity", { skip: !testDatabaseUrl }, async () => {
  const result = await pool.query("SELECT 1 AS value");
  assert.equal(result.rows[0].value, 1);
});

test("successful transaction commits", { skip: !testDatabaseUrl }, async () => {
  const table = `txn_commit_${process.pid}`;
  await pool.query(`CREATE TEMP TABLE ${table} (id integer)`);
  await withTransaction(pool, (client) =>
    client.query(`INSERT INTO ${table} (id) VALUES (42)`)
  );
  const result = await pool.query(`SELECT id FROM ${table}`);
  assert.equal(result.rows[0].id, 42);
});

test("failed transaction rolls back", { skip: !testDatabaseUrl }, async () => {
  const table = `txn_rollback_${process.pid}`;
  await pool.query(`CREATE TEMP TABLE ${table} (id integer)`);
  await assert.rejects(
    withTransaction(pool, async (client) => {
      await client.query(`INSERT INTO ${table} (id) VALUES (7)`);
      throw new Error("deliberate failure");
    }),
    /deliberate failure/
  );
  const result = await pool.query(`SELECT id FROM ${table}`);
  assert.equal(result.rowCount, 0);
});

test("failed migration-style transaction leaves no partial records", { skip: !testDatabaseUrl }, async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await assert.rejects(
    withTransaction(pool, async (client) => {
      await client.query(
        "INSERT INTO schema_migrations (version, name) VALUES ($1, $2)",
        ["999", "intentional_failure_test"]
      );
      await client.query("SELECT * FROM table_that_does_not_exist");
    })
  );
  const result = await pool.query(
    "SELECT 1 FROM schema_migrations WHERE version = '999'"
  );
  assert.equal(result.rowCount, 0);
});

test.after(async () => {
  if (pool) await pool.end();
});
