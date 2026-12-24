const { Pool } = require("pg");

function readDatabaseConfig(env = process.env) {
  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required");
  }

  const ssl = String(env.DATABASE_SSL || "").toLowerCase() === "true"
    || env.NODE_ENV === "production";

  return {
    connectionString: env.DATABASE_URL,
    max: Number(env.DATABASE_POOL_MAX || 10),
    idleTimeoutMillis: Number(env.DATABASE_IDLE_TIMEOUT_MS || 30000),
    connectionTimeoutMillis: Number(env.DATABASE_CONNECTION_TIMEOUT_MS || 5000),
    ssl: ssl ? { rejectUnauthorized: true } : false,
  };
}

function createPool(env = process.env) {
  return new Pool(readDatabaseConfig(env));
}

module.exports = { readDatabaseConfig, createPool };
