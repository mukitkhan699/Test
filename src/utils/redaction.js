// ZUNARI Knowledge Hub — Error message sanitization and secret redaction
//
// Delivery-log error messages may originate from providers or network
// libraries. Before persisting or displaying them, strip control characters,
// redact common credential shapes, and cap the stored length.

const DEFAULT_MAX_LENGTH = 500;

const REDACTION_PATTERNS = [
  // Authorization headers and bearer/basic credentials.
  [/\bAuthorization\s*[:=]\s*(?:Bearer|Basic)\s+[^\s,;]+/gi, "Authorization: [REDACTED]"],
  [/\b(?:Bearer|Basic)\s+[^\s,;]+/gi, "Bearer [REDACTED]"],
  [/\bAuthorization\s*[:=]\s*[^\s,;]+/gi, "Authorization: [REDACTED]"],

  // Key/value credentials in JSON, query strings, form bodies, or logs.
  [
    /\b(access_token|refresh_token|id_token|client_secret|authorization_code|code_verifier|password|secret|token)\b(\s*["']?\s*[:=]\s*["']?)[^"'\s,&;}]+/gi,
    "$1$2[REDACTED]",
  ],

  // Provider-specific token and secret prefixes.
  [/\bya29\.[A-Za-z0-9._-]+/g, "[REDACTED_GOOGLE_ACCESS_TOKEN]"],
  [/\b1\/\/[A-Za-z0-9._-]+/g, "[REDACTED_GOOGLE_REFRESH_TOKEN]"],
  [/\bGOCSPX-[A-Za-z0-9_-]+/g, "[REDACTED_GOOGLE_CLIENT_SECRET]"],
  [/\bAIza[0-9A-Za-z_-]{10,}/g, "[REDACTED_API_KEY]"],
  [/\bgh[pousr]_[A-Za-z0-9]{10,}/g, "[REDACTED_GITHUB_TOKEN]"],

  // JSON Web Tokens.
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED_JWT]"],
];

function redactSensitiveText(value) {
  let text = typeof value === "string" ? value : String(value ?? "");
  for (const [pattern, replacement] of REDACTION_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

function sanitizeErrorMessage(input, maxLength = DEFAULT_MAX_LENGTH) {
  const limit = Number.isFinite(maxLength) && maxLength > 0
    ? Math.floor(maxLength)
    : DEFAULT_MAX_LENGTH;

  let text;
  if (input instanceof Error) {
    text = input.message || String(input);
  } else if (typeof input === "string") {
    text = input;
  } else if (input === null || input === undefined) {
    text = "Unknown error";
  } else {
    text = String(input);
  }

  text = redactSensitiveText(text);
  // Collapse control characters (including CR/LF/tab) and repeated whitespace.
  text = text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!text) text = "Unknown error";

  if (text.length > limit) {
    text = limit > 3 ? `${text.slice(0, limit - 3)}...` : text.slice(0, limit);
  }
  return text;
}

function sanitizeErrorCode(input) {
  if (typeof input === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(input)) {
    return input;
  }
  return "UNKNOWN";
}

module.exports = {
  DEFAULT_MAX_LENGTH,
  redactSensitiveText,
  sanitizeErrorMessage,
  sanitizeErrorCode,
};
