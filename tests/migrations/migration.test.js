const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { migrationFiles } = require("../../src/database/migrate");

test("migration filenames are ordered and versioned", () => {
  const files = migrationFiles();
  assert.ok(files.length >= 4);
  assert.equal(files[0], "001_initial_schema.sql");
  assert.equal(files[1], "002_authentication_constraints.sql");
  assert.equal(files[2], "003_session_hardening.sql");
  assert.equal(files[3], "004_authorization_indexes.sql");
});

test("initial migration contains constraints and indexes", () => {
  const sql = fs.readFileSync(
    path.join(__dirname, "../../src/database/migrations/001_initial_schema.sql"),
    "utf8"
  );
  assert.match(sql, /PRIMARY KEY/);
  assert.match(sql, /FOREIGN KEY|REFERENCES/);
  assert.match(sql, /UNIQUE/);
  assert.match(sql, /CREATE INDEX/);
  assert.match(sql, /CONSTRAINT articles_status_check/);
});
