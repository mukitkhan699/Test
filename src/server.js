require("dotenv").config();
const createApp = require("./app");
const pool = require("./database/pool");

const port = Number(process.env.PORT || 3000);
const app = createApp();

async function validateDatabase() {
  await pool.query("SELECT 1");
  console.log("Database connection established");
}

async function start() {
  await validateDatabase();
  const sessionService = require("./services/session-service");
  const cleanupTimer = setInterval(() => {
    sessionService.cleanupExpiredSessions(pool).catch((error) => {
      console.error("Session cleanup failed:", error.message);
    });
  }, 30 * 60 * 1000);
  cleanupTimer.unref();

  const server = app.listen(port, () => {
    console.log(`ZUNARI backend listening on port ${port}`);
  });

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down`);
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  }

  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
}

start().catch((error) => {
  console.error("Failed to start server:", error.message);
  pool.end().finally(() => process.exit(1));
});
