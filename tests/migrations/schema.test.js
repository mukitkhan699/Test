const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");
const { migrateUp, migrateDown } = require("../../src/database/migrate");

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const pool = testDatabaseUrl ? new Pool({ connectionString: testDatabaseUrl }) : null;
const migrationDir = path.join(__dirname, "../../src/database/migrations");

test("migration files are ordered and have SQL rollbacks", () => {
  const files = fs.readdirSync(migrationDir)
    .filter((file) => /^\d{3}_.+\.sql$/.test(file) && !file.endsWith(".down.sql"))
    .sort();
  assert.equal(files.length, 7);
  assert.equal(fs.existsSync(path.join(migrationDir, "001_initial_schema.down.sql")), true);
  assert.equal(fs.existsSync(path.join(migrationDir, "002_authentication_constraints.down.sql")), true);
  assert.equal(fs.existsSync(path.join(migrationDir, "003_session_hardening.down.sql")), true);
  assert.equal(fs.existsSync(path.join(migrationDir, "004_authorization_indexes.down.sql")), true);
  assert.equal(fs.existsSync(path.join(migrationDir, "005_article_workflow_states.down.sql")), true);
  assert.equal(fs.existsSync(path.join(migrationDir, "006_rate_limits.down.sql")), true);
  assert.equal(fs.existsSync(path.join(migrationDir, "007_email_delivery_logs.down.sql")), true);
});

test("initial migration creates the normalized schema", { skip: !testDatabaseUrl }, async () => {
  await migrateUp(pool);
  await migrateUp(pool);

  const tables = await pool.query(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
  `);
  const names = new Set(tables.rows.map((row) => row.table_name));
  for (const table of [
    "users", "roles", "user_roles", "sessions", "articles",
    "article_revisions", "article_workflow_events", "media",
    "pdf_documents", "newsletter_subscribers", "audit_logs",
    "password_reset_tokens", "email_verification_tokens"
  ]) {
    assert.equal(names.has(table), true, `missing table ${table}`);
  }

  const applied = await pool.query(
    "SELECT version FROM schema_migrations WHERE version = '001'"
  );
  assert.equal(applied.rowCount, 1);
});

test("schema enforces article revisions and workflow relationships", { skip: !testDatabaseUrl }, async () => {
  await pool.query("DELETE FROM article_revisions");
  await pool.query("DELETE FROM article_workflow_events");
  await pool.query("DELETE FROM articles");
  await pool.query("DELETE FROM users");

  const user = await pool.query(
    "INSERT INTO users (email, display_name, account_status) VALUES ($1, $2, 'active') RETURNING id",
    ["phase-b@example.test", "Phase B Test"]
  );
  const article = await pool.query(
    "INSERT INTO articles (title, slug, body, author_id) VALUES ($1, $2, $3, $4) RETURNING id",
    ["Test Article", "test-article", "Body", user.rows[0].id]
  );
  await pool.query(
    `INSERT INTO article_revisions
      (article_id, revision_number, revision_author_id, title, body)
     VALUES ($1, 1, $2, $3, $4)`,
    [article.rows[0].id, user.rows[0].id, "Test Article", "Body"]
  );
  await assert.rejects(
    pool.query(
      `INSERT INTO article_revisions
        (article_id, revision_number, revision_author_id, title, body)
       VALUES ($1, 1, $2, $3, $4)`,
      [article.rows[0].id, user.rows[0].id, "Duplicate", "Body"]
    )
  );
});

test("latest rollback removes only its migration and migration record", { skip: !testDatabaseUrl }, async () => {
  await migrateDown(pool);
  const rolledBack = await pool.query(
    "SELECT 1 FROM schema_migrations WHERE version = '007'"
  );
  assert.equal(rolledBack.rowCount, 0, "latest migration 007 should be removed");
  const previous = await pool.query(
    "SELECT 1 FROM schema_migrations WHERE version = '005'"
  );
  assert.equal(previous.rowCount, 1, "previous migration 005 should remain");
  const initial = await pool.query(
    "SELECT 1 FROM schema_migrations WHERE version = '001'"
  );
  assert.equal(initial.rowCount, 1, "initial migration 001 should remain");
  await migrateUp(pool);
});

test.after(async () => {
  if (pool) await pool.end();
});
