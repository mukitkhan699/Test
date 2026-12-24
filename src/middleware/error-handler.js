function errorHandler(error, _req, res, _next) {
  if (error && error.status) {
    return res.status(error.status).json({
      error: error.code === "INVALID_CREDENTIALS"
        ? "Email or password is incorrect"
        : error.message,
    });
  }
  console.error("Unhandled request error");
  return res.status(500).json({ error: "Internal server error" });
}

module.exports = { errorHandler };
