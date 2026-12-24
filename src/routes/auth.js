const express = require("express");
const pool = require("../database/pool");
const authService = require("../services/auth-service");
const { createRateLimiter } = require("../middleware/rate-limit");

const router = express.Router();

const registrationLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many registration attempts",
});

const loginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: "Too many login attempts",
});

router.use((_req, _res, next) => {
  if (process.env.AUTH_API_ENABLED !== "true") {
    const error = new Error("Not found");
    error.status = 404;
    error.code = "NOT_FOUND";
    return next(error);
  }
  return next();
});

router.post("/register", registrationLimiter, async (req, res, next) => {
  try {
    const user = await authService.register(pool, req.body);
    res.status(201).json({
      status: "registered",
      user: {
        id: user.id,
        email: user.email,
        roles: user.roles,
      },
    });
  } catch (error) {
    next(error);
  }
});

router.post("/login", loginLimiter, async (req, res, next) => {
  try {
    await authService.verifyCredentials(pool, req.body);
    res.status(200).json({ status: "authenticated" });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
