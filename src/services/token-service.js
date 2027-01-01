const { withTransaction } = require("../database/transaction");
const { randomToken, hashToken } = require("../utils/crypto");
const { sanitizeErrorMessage, sanitizeErrorCode } = require("../utils/redaction");
const {
  GmailTransport,
  resetPasswordTemplate,
  verifyEmailTemplate,
  escapeHtml,
} = require("./email-providers/gmail-transport");

const TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const VALID_TABLES = new Set(["password_reset_tokens", "email_verification_tokens"]);

// Lazily created Gmail transport instance. It is recreated when its
// configuration environment changes so tests and configuration reloads
// cannot accidentally reuse stale credentials.
let gmailTransport = null;
let gmailTransportConfigKey = null;

function gmailConfigKey() {
  return [
    process.env.GMAIL_CLIENT_ID || "",
    process.env.GMAIL_CLIENT_SECRET || "",
    process.env.GMAIL_REFRESH_TOKEN || "",
    process.env.GMAIL_SENDER_ADDRESS || "",
    process.env.GMAIL_API_ENABLED || "",
    process.env.GMAIL_HTTP_TIMEOUT_MS || "",
    process.env.GMAIL_OAUTH_TIMEOUT_MS || "",
    process.env.GMAIL_SEND_TIMEOUT_MS || "",
  ].join("\u0000");
}

function getGmailTransport() {
  const key = gmailConfigKey();
  if (!gmailTransport || gmailTransportConfigKey !== key) {
    gmailTransport = new GmailTransport();
    gmailTransportConfigKey = key;
  }
  return gmailTransport;
}

class TokenError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function validateTable(table) {
  if (!VALID_TABLES.has(table)) {
    const error = new Error("Invalid token table");
    error.code = "INVALID_TABLE";
    error.status = 500;
    throw error;
  }
}

async function createToken(pool, { userId, table }) {
  validateTable(table);
  return withTransaction(pool, async (client) => {
    // Supersede all existing outstanding tokens of this type for this user
    await client.query(
      `UPDATE ${table} SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`,
      [userId]
    );

    const plainToken = randomToken(32);
    const tokenHash = hashToken(plainToken);
    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS);

    const result = await client.query(
      `INSERT INTO ${table} (user_id, token_hash, expires_at)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [userId, tokenHash, expiresAt]
    );

    return { plainToken, tokenId: result.rows[0].id };
  });
}

async function consumeToken(pool, { token, table }) {
  validateTable(table);
  const tokenHash = hashToken(token);

  return withTransaction(pool, async (client) => {
    // Lock and validate the token in one step
    const result = await client.query(
      `SELECT * FROM ${table}
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
       FOR UPDATE`,
      [tokenHash]
    );

    if (result.rowCount === 0) {
      const error = new Error("Invalid or expired token");
      error.code = "TOKEN_INVALID";
      error.status = 404;
      throw error;
    }

    const tokenRow = result.rows[0];

    // Verify the owning user exists and is active
    const user = await client.query(
      `SELECT account_status FROM users WHERE id = $1`,
      [tokenRow.user_id]
    );

    if (user.rowCount === 0 || user.rows[0].account_status !== "active") {
      const error = new Error("Invalid or expired token");
      error.code = "TOKEN_INVALID";
      error.status = 404;
      throw error;
    }

    // Mark the token as consumed (single-use)
    await client.query(
      `UPDATE ${table} SET used_at = now() WHERE id = $1`,
      [tokenRow.id]
    );

    return { userId: tokenRow.user_id };
  });
}

async function revokeToken(pool, { tokenId, table }) {
  validateTable(table);
  await pool.query(
    `UPDATE ${table} SET used_at = now() WHERE id = $1`,
    [tokenId]
  );
}

function notConfiguredError() {
  const error = new Error("Email delivery unavailable");
  error.code = "EMAIL_NOT_CONFIGURED";
  error.status = 503;
  return error;
}

// The selected transport is only ready when production explicitly enables
// it, Gmail is enabled, and the required Gmail configuration is valid.
// Non-production uses the simulated development transport.
function isEmailTransportReady() {
  if (process.env.NODE_ENV !== "production") return true;
  if (process.env.EMAIL_TRANSPORT_READY !== "true") return false;
  if (process.env.GMAIL_API_ENABLED !== "true") return false;
  try {
    return new GmailTransport().isEnabled();
  } catch (_error) {
    return false;
  }
}

async function recordDelivery(pool, {
  userId = null,
  email,
  type,
  status,
  errorCode = null,
  errorMessage = null,
  provider,
}) {
  if (!pool || typeof pool.query !== "function") return;
  try {
    await pool.query(
      `INSERT INTO email_delivery_logs
        (user_id, email, type, status, error_code, error_message, provider)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [userId, email, type, status, errorCode, errorMessage, provider]
    );
  } catch (_logError) {
    // Delivery logging is best-effort. A logging failure must never change
    // the outcome reported for an email that was already accepted.
  }
}

async function sendToken(email, token, type, pool, options = {}) {
  const userId = options && typeof options === "object"
    ? (options.userId ?? null)
    : null;

  if (process.env.NODE_ENV === "production") {
    if (!isEmailTransportReady()) {
      throw notConfiguredError();
    }

    const templates = {
      "password-reset": resetPasswordTemplate(token),
      "verify-email": verifyEmailTemplate(token),
    };
    const template = templates[type] || {
      subject: "ZUNARI Knowledge Hub",
      text: token,
      html: "<p>" + escapeHtml(token) + "</p>",
    };

    try {
      const result = await getGmailTransport().send({
        to: email,
        subject: template.subject,
        html: template.html,
        text: template.text,
      });
      await recordDelivery(pool, {
        userId,
        email,
        type,
        status: "sent",
        provider: "gmail",
      });
      return result;
    } catch (error) {
      await recordDelivery(pool, {
        userId,
        email,
        type,
        status: "failed",
        errorCode: sanitizeErrorCode(error && error.code),
        errorMessage: sanitizeErrorMessage(error),
        provider: "gmail",
      });
      throw error;
    }
  }

  // Development-only simulated transport. Plaintext reset/verification
  // tokens are intentionally never written to console logs.
  console.log(
    `[${type}] simulated email delivery to ${email} (development transport; token not logged)`
  );

  await recordDelivery(pool, {
    userId,
    email,
    type,
    status: "sent",
    provider: "development",
  });
}

async function cleanupExpiredTokens(pool) {
  // Delete used tokens older than 30 days
  await pool.query(
    `DELETE FROM password_reset_tokens
     WHERE used_at IS NOT NULL
       AND used_at < now() - interval '30 days'`
  );
  await pool.query(
    `DELETE FROM email_verification_tokens
     WHERE used_at IS NOT NULL
       AND used_at < now() - interval '30 days'`
  );

  // Delete expired unused tokens older than 7 days after expiry
  await pool.query(
    `DELETE FROM password_reset_tokens
     WHERE used_at IS NULL
       AND expires_at < now() - interval '7 days'`
  );
  await pool.query(
    `DELETE FROM email_verification_tokens
     WHERE used_at IS NULL
       AND expires_at < now() - interval '7 days'`
  );
}

module.exports = {
  TokenError,
  TOKEN_TTL_MS,
  createToken,
  consumeToken,
  revokeToken,
  isEmailTransportReady,
  sendToken,
  cleanupExpiredTokens,
};
