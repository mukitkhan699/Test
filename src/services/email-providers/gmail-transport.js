// ZUNARI Knowledge Hub — Gmail API email transport
//
// Implements the EmailTransport interface using the Gmail API
// (users.messages.send) with OAuth 2.0 refresh-token access.
//
// Security notes:
// - OAuth credentials and access tokens are never logged.
// - Plaintext password-reset/verification tokens are never logged.
// - Dynamic values in email HTML are escaped.
// - Header values are checked for CR/LF injection.
// - Recipient addresses are validated, but this class does not restrict
//   recipients to the sender address: it emails the account address
//   supplied by trusted server-side code (the token service). It is not
//   exposed as a public email-sending endpoint.
// - Network requests use a bounded timeout. A timed-out Gmail send is
//   ambiguous and is not retried automatically because Gmail may have
//   already accepted the message.
// - Gmail API HTTP 200 means "accepted", NOT "delivered".

const { EmailTransportError } = require("../email-transport");

const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1";
const GMAIL_SEND_ENDPOINT = `${GMAIL_API_BASE}/users/me/messages/send`;
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.send";

// Access tokens are cached in memory with a 60-second safety margin
// before the reported expiry so we never send an expired token.
const ACCESS_TOKEN_SAFETY_MARGIN_MS = 60 * 1000;

// Default timeout for OAuth and Gmail HTTP requests (milliseconds).
// Each request type has its own environment override:
// - GMAIL_OAUTH_TIMEOUT_MS: token refresh requests
// - GMAIL_SEND_TIMEOUT_MS: Gmail messages.send requests
// - GMAIL_HTTP_TIMEOUT_MS: shared fallback for both
const DEFAULT_HTTP_TIMEOUT_MS = 10000;

function parseTimeoutMs(value, fallback = DEFAULT_HTTP_TIMEOUT_MS) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.min(Math.floor(parsed), 120000);
}

// Email address validation (simple, rejects CR/LF for header safety).
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Characters that must never appear in an email header value.
const HEADER_INJECTION_REGEX = /[\r\n]/;

function isValidEmail(value) {
  return typeof value === "string" && EMAIL_REGEX.test(value);
}

function rejectHeaderInjection(value, fieldName) {
  if (typeof value !== "string") return;
  if (HEADER_INJECTION_REGEX.test(value)) {
    throw new EmailTransportError(
      "INVALID_HEADER",
      `${fieldName} contains invalid characters`,
      400,
      false
    );
  }
}

function escapeHtml(value) {
  if (typeof value !== "string") return value;
  return value.replace(/[&<>"']/g, (c) => {
    const map = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return map[c];
  });
}

function base64urlEncode(str) {
  return Buffer.from(str, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function buildMimeMessage({ to, subject, html, text, from }) {
  rejectHeaderInjection(to, "To");
  rejectHeaderInjection(subject, "Subject");
  rejectHeaderInjection(from, "From");

  const boundary = `----ZUNARI_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2)}`;

  const textPart = text || "";
  const htmlPart = html || "";

  const lines = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 7bit",
    "",
    textPart,
    "",
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: 7bit",
    "",
    htmlPart,
    "",
    `--${boundary}--`,
  ];

  return lines.join("\r\n");
}

function resetPasswordTemplate(token) {
  const safeToken = escapeHtml(token);
  return {
    subject: "Reset your ZUNARI Knowledge Hub password",
    text:
      "You requested a password reset for your ZUNARI Knowledge Hub account.\n" +
      "Your reset token is: " +
      token +
      "\n" +
      "This token expires in 1 hour. If you did not request this, please ignore this email.\n",
    html:
      "<h2>Reset your ZUNARI Knowledge Hub password</h2>" +
      '<p>Your reset token is: <code>' +
      safeToken +
      "</code></p>" +
      "<p>This token expires in 1 hour. If you did not request this, please ignore this email.</p>",
  };
}

function verifyEmailTemplate(token) {
  const safeToken = escapeHtml(token);
  return {
    subject: "Verify your ZUNARI Knowledge Hub email",
    text:
      "Your verification token for ZUNARI Knowledge Hub is: " +
      token +
      "\n" +
      "This token expires in 1 hour.\n",
    html:
      "<h2>Verify your ZUNARI Knowledge Hub email</h2>" +
      '<p>Your verification token is: <code>' +
      safeToken +
      "</code></p>" +
      "<p>This token expires in 1 hour.</p>",
  };
}

function templateForType(type, token) {
  if (type === "password-reset") return resetPasswordTemplate(token);
  if (type === "verify-email") return verifyEmailTemplate(token);
  return {
    subject: "ZUNARI Knowledge Hub",
    text: token,
    html: "<p>" + escapeHtml(token) + "</p>",
  };
}

class GmailTransport {
  constructor() {
    this.clientId = process.env.GMAIL_CLIENT_ID;
    this.clientSecret = process.env.GMAIL_CLIENT_SECRET;
    this.refreshToken = process.env.GMAIL_REFRESH_TOKEN;
    this.senderAddress = process.env.GMAIL_SENDER_ADDRESS;
    this.enabled = process.env.GMAIL_API_ENABLED === "true";
    const sharedTimeoutMs = parseTimeoutMs(process.env.GMAIL_HTTP_TIMEOUT_MS);
    this.httpTimeoutMs = sharedTimeoutMs;
    this.oauthTimeoutMs = parseTimeoutMs(
      process.env.GMAIL_OAUTH_TIMEOUT_MS,
      sharedTimeoutMs
    );
    this.sendTimeoutMs = parseTimeoutMs(
      process.env.GMAIL_SEND_TIMEOUT_MS,
      sharedTimeoutMs
    );

    // In-memory access token cache (never persisted, never logged).
    this._accessToken = null;
    this._accessTokenExpiresAt = 0;

    if (this.enabled) {
      this._validateConfig();
    }
  }

  isEnabled() {
    return this.enabled;
  }

  _validateConfig() {
    if (!this.clientId) {
      throw new Error("GMAIL_CLIENT_ID is required when GMAIL_API_ENABLED=true");
    }
    if (!this.clientSecret) {
      throw new Error("GMAIL_CLIENT_SECRET is required when GMAIL_API_ENABLED=true");
    }
    if (!this.refreshToken) {
      throw new Error("GMAIL_REFRESH_TOKEN is required when GMAIL_API_ENABLED=true");
    }
    if (!this.senderAddress) {
      throw new Error("GMAIL_SENDER_ADDRESS is required when GMAIL_API_ENABLED=true");
    }
    if (!isValidEmail(this.senderAddress)) {
      throw new Error("GMAIL_SENDER_ADDRESS is not a valid email address");
    }
  }

  async _fetchWithTimeout(url, options, timeoutMs = this.httpTimeoutMs) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } catch (error) {
      if (
        timedOut ||
        controller.signal.aborted ||
        error?.name === "AbortError" ||
        error?.name === "TimeoutError"
      ) {
        const timeoutError = new Error("Request timed out");
        timeoutError.code = "TIMEOUT";
        throw timeoutError;
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  // Obtain a Google OAuth 2.0 access token using the refresh token.
  // Results are cached in memory with a safety margin before expiry.
  async _getAccessToken() {
    const now = Date.now();
    if (this._accessToken && now < this._accessTokenExpiresAt) {
      return this._accessToken;
    }

    let res;
    try {
      res = await this._fetchWithTimeout(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: this.clientId,
          client_secret: this.clientSecret,
          refresh_token: this.refreshToken,
          grant_type: "refresh_token",
        }).toString(),
      }, this.oauthTimeoutMs);
    } catch (error) {
      if (error?.code === "TIMEOUT") {
        throw new EmailTransportError(
          "OAUTH_TIMEOUT",
          "OAuth token request timed out",
          504,
          true,
          false
        );
      }
      // Network failure contacting Google OAuth: ambiguous, retryable.
      throw new EmailTransportError(
        "OAUTH_NETWORK_ERROR",
        "Unable to reach OAuth token endpoint",
        502,
        true
      );
    }

    if (!res.ok) {
      // 401/403: credentials are invalid or revoked (permanent).
      // Other errors: temporary configuration/transient issue.
      const isPermanent = res.status === 401 || res.status === 403;
      throw new EmailTransportError(
        "OAUTH_REFRESH_FAILED",
        `OAuth token refresh failed: HTTP ${res.status}`,
        isPermanent ? 503 : 502,
        !isPermanent
      );
    }

    const data = await res.json();
    if (!data || !data.access_token) {
      throw new EmailTransportError(
        "OAUTH_REFRESH_FAILED",
        "OAuth refresh response missing access token",
        502,
        true
      );
    }

    const expiresIn = Number(data.expires_in) || 3600;
    this._accessToken = data.access_token;
    // Cache with a safety margin so we never use a token near expiry.
    this._accessTokenExpiresAt =
      now + Math.max(expiresIn, 60) * 1000 - ACCESS_TOKEN_SAFETY_MARGIN_MS;

    return this._accessToken;
  }

  async _invalidateAccessToken() {
    this._accessToken = null;
    this._accessTokenExpiresAt = 0;
  }

  async send({ to, subject, html, text }) {
    if (!this.enabled) {
      throw new EmailTransportError(
        "EMAIL_NOT_CONFIGURED",
        "Gmail transport not enabled",
        503,
        false
      );
    }

    // Validate recipient.
    if (!isValidEmail(to)) {
      throw new EmailTransportError(
        "INVALID_RECIPIENT",
        "Recipient email address is invalid",
        400,
        false
      );
    }
    rejectHeaderInjection(to, "To");
    rejectHeaderInjection(subject, "Subject");

    const raw = buildMimeMessage({
      to,
      subject,
      html,
      text,
      from: this.senderAddress,
    });
    const encodedRaw = base64urlEncode(raw);

    const sendMail = async (accessToken) => {
      let res;
      try {
        res = await this._fetchWithTimeout(GMAIL_SEND_ENDPOINT, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ raw: encodedRaw }),
        }, this.sendTimeoutMs);
      } catch (error) {
        if (error?.code === "TIMEOUT") {
          // A timed-out send is ambiguous: Gmail may have accepted the
          // message even though no response was received. Never retry
          // automatically and never revoke the token.
          throw new EmailTransportError(
            "GMAIL_TIMEOUT",
            "Gmail API request timed out; delivery outcome unknown",
            504,
            true,
            false
          );
        }
        // Network failure: ambiguous — the message MAY have been
        // accepted by Gmail. Treat as retryable, do not revoke.
        throw new EmailTransportError(
          "GMAIL_NETWORK_ERROR",
          "Unable to reach Gmail API",
          502,
          true,
          false
        );
      }

      if (res.ok) {
        // HTTP 200 = accepted by Gmail, NOT confirmed delivered.
        return { accepted: true };
      }

      // Try to parse structured error details from Gmail API response.
      let errorDetail = null;
      try {
        const body = await res.json();
        errorDetail = body.error || body;
      } catch (_parseError) {
        // Non-JSON error body — treat as generic.
      }

      const errorCode =
        errorDetail && errorDetail.code ? String(errorDetail.code) : null;
      const errorStatus = errorDetail && errorDetail.status
        ? String(errorDetail.status)
        : null;

      // 429: rate limit — temporary, retryable.
      if (res.status === 429) {
        throw new EmailTransportError(
          "RATE_LIMITED",
          "Gmail API rate limit exceeded",
          429,
          true,
          false
        );
      }

      // 5xx: provider outage — temporary, retryable.
      if (res.status >= 500) {
        throw new EmailTransportError(
          "GMAIL_SERVER_ERROR",
          `Gmail API server error: HTTP ${res.status}`,
          502,
          true,
          false
        );
      }

      // 401: authentication failure — permanent configuration issue.
      if (res.status === 401) {
        throw new EmailTransportError(
          "OAUTH_CREDENTIALS_INVALID",
          "Gmail API credentials invalid or revoked",
          503,
          false,
          false
        );
      }

      // 403: distinguish quota vs permissions vs other.
      if (res.status === 403) {
        if (errorCode === "quotaExceeded" || errorStatus === "QUOTA_EXCEEDED") {
          throw new EmailTransportError(
            "QUOTA_EXCEEDED",
            "Gmail API quota exceeded",
            429,
            true,
            false
          );
        }
        if (
          errorCode === "insufficientPermissions" ||
          errorStatus === "INSUFFICIENT_PERMISSIONS"
        ) {
          throw new EmailTransportError(
            "INSUFFICIENT_PERMISSIONS",
            "Gmail API insufficient permissions",
            503,
            false,
            false
          );
        }
        throw new EmailTransportError(
          "OAUTH_CREDENTIALS_INVALID",
          "Gmail API authorization failed",
          503,
          false,
          false
        );
      }

      // 400: invalid request — permanent, but NOT a recipient-specific
      // rejection (could be malformed MIME, bad headers, etc.).
      if (res.status === 400) {
        throw new EmailTransportError(
          "INVALID_REQUEST",
          "Gmail API rejected the message request",
          400,
          false,
          false
        );
      }

      // Any other status: ambiguous — treat as temporary. Do not
      // propagate arbitrary provider response text into errors/logs.
      throw new EmailTransportError(
        "GMAIL_API_ERROR",
        `Gmail API request failed: HTTP ${res.status}`,
        502,
        true,
        false
      );
    };

    let result;
    try {
      const accessToken = await this._getAccessToken();
      result = await sendMail(accessToken);
    } catch (error) {
      if (!(error instanceof EmailTransportError)) throw error;

      // On 401 from sendMail, refresh access token once and retry.
      if (
        error.code === "OAUTH_CREDENTIALS_INVALID" ||
        error.code === "OAUTH_REFRESH_FAILED"
      ) {
        this._invalidateAccessToken();
        try {
          const accessToken = await this._getAccessToken();
          result = await sendMail(accessToken);
        } catch (retryError) {
          if (!(retryError instanceof EmailTransportError)) throw retryError;
          // If retry also fails with credential errors, permanent.
          if (
            retryError.code === "OAUTH_CREDENTIALS_INVALID" ||
            retryError.code === "OAUTH_REFRESH_FAILED" ||
            retryError.status === 401 ||
            retryError.status === 403
          ) {
            throw new EmailTransportError(
              "OAUTH_CREDENTIALS_INVALID",
              "Gmail API credentials invalid or revoked",
              503,
              false,
              false
            );
          }
          throw retryError;
        }
      } else {
        throw error;
      }
    }

    return result;
  }
}

module.exports = {
  GmailTransport,
  buildMimeMessage,
  base64urlEncode,
  resetPasswordTemplate,
  verifyEmailTemplate,
  escapeHtml,
};
