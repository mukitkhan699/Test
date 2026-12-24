#!/usr/bin/env node
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { createPool } = require("../config/database");
const { withTransaction } = require("./transaction");

const migrationsDir = path.join(__dirname, "migrations");

async function ensureMigrationTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
}

function migrationFiles() {
  return fs.readdirSync(migrationsDir)
    .filter((name) => /^\d{3}_.+\.sql$/.test(name))
    .filter((name) => !name.endsWith(".down.sql"))
    .sort();
}

async function status(pool) {
  await ensureMigrationTable(pool);
  const applied = await pool.query(
    "SELECT version, name, applied_at FROM schema_migrations ORDER BY version"
  );
  const appliedVersions = new Set(applied.rows.map((row) => row.version));

  for (const file of migrationFiles()) {
    const version = file.split("_", 1)[0];
    const row = applied.rows.find((item) => item.version === version);
    console.log(`${row ? "applied" : "pending"}  ${file}${row ? ` (${row.applied_at.toISOString()})` : ""}`);
  }
}

async function migrateUp(pool) {
  await ensureMigrationTable(pool);

  for (const file of migrationFiles()) {
    const version = file.split("_", 1)[0];
    const name = file.replace(/\.sql$/, "");
    await withTransaction(pool, async (client) => {
      const existing = await client.query(
        "SELECT 1 FROM schema_migrations WHERE version = $1",
        [version]
      );
      if (existing.rowCount > 0) {
        return;
      }

      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      console.log(`Applying ${file}`);
      await client.query(sql);
      await client.query(
        "INSERT INTO schema_migrations (version, name) VALUES ($1, $2)",
        [version, name]
      );
    });
  }
}

async function migrateDown(pool) {
  await ensureMigrationTable(pool);
  const result = await pool.query(
    "SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1"
  );
  if (result.rowCount === 0) {
    console.log("No migrations to roll back");
    return;
  }

  const migration = result.rows[0];
  const file = `${migration.version}_${migration.name.slice(migration.version.length + 1)}.down.sql`;
  const downPath = path.join(migrationsDir, file);
  if (!fs.existsSync(downPath)) {
    throw new Error(`Rollback file not found: ${file}`);
  }

  await withTransaction(pool, async (client) => {
    console.log(`Rolling back ${migration.name}`);
    await client.query(fs.readFileSync(downPath, "utf8"));
    await client.query(
      "DELETE FROM schema_migrations WHERE version = $1",
      [migration.version]
    );
  });
}

async function main() {
  const command = process.argv[2] || "up";
  if (!["up", "down", "status"].includes(command)) {
    throw new Error("Usage: migrate.js <up|down|status>");
  }

  const pool = createPool();
  try {
    await pool.query("SELECT 1");
    if (command === "up") await migrateUp(pool);
    if (command === "down") await migrateDown(pool);
    if (command === "status") await status(pool);
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Migration failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { migrationFiles, migrateUp, migrateDown, status };
