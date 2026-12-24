const path = require("path");
const express = require("express");
const helmet = require("helmet");
const pool = require("./database/pool");
const authRouter = require("./routes/auth");
const { errorHandler } = require("./middleware/error-handler");

function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet({
    contentSecurityPolicy: false,
  }));
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/v1/health", async (_req, res) => {
    try {
      await pool.query("SELECT 1");
      res.status(200).json({ status: "ok", database: "connected" });
    } catch (error) {
      res.status(503).json({ status: "degraded", database: "unavailable" });
    }
  });

  app.use("/api/v1/auth", authRouter);

  app.use(express.static(path.join(__dirname, ".."), {
    dotfiles: "deny",
    index: "index.html",
  }));

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  app.use(errorHandler);

  return app;
}

module.exports = createApp;
