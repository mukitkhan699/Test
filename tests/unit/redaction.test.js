const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DEFAULT_MAX_LENGTH,
  redactSensitiveText,
  sanitizeErrorMessage,
  sanitizeErrorCode,
} = require("../../src/utils/redaction");

test("sanitizeErrorMessage truncates long provider messages", () => {
  const sanitized = sanitizeErrorMessage("x".repeat(2000));
  assert.equal(sanitized.length <= DEFAULT_MAX_LENGTH, true);
  assert.equal(sanitized.endsWith("..."), true);
});

test("sanitizeErrorMessage removes control characters and collapses whitespace", () => {
  assert.equal(
    sanitizeErrorMessage("line1\r\nline2\t\u0000line3   end"),
    "line1 line2 line3 end"
  );
  assert.equal(sanitizeErrorMessage(""), "Unknown error");
  assert.equal(sanitizeErrorMessage(null), "Unknown error");
});

test("sanitizeErrorMessage redacts credentials and provider token shapes", () => {
  const input = [
    "Authorization: Bearer ya29.secret-access-token",
    "refresh_token=1//04secret-refresh-token",
    "client_secret=GOCSPX-secret-client-secret",
    "password=Correct-Horse9-Battery",
    "token=plain-reset-token",
    "id_token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature",
    "api_key=AIzaSySecretApiKey123456",
  ].join(" ");
  const sanitized = sanitizeErrorMessage(input);

  for (const secret of [
    "ya29.secret-access-token",
    "1//04secret-refresh-token",
    "GOCSPX-secret-client-secret",
    "Correct-Horse9-Battery",
    "plain-reset-token",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature",
    "AIzaSySecretApiKey123456",
  ]) {
    assert.equal(sanitized.includes(secret), false, `leaked ${secret}`);
  }
  assert.ok(sanitized.includes("[REDACTED]") || sanitized.includes("REDACTED"));
});

test("redactSensitiveText redacts JSON credentials", () => {
  const sanitized = redactSensitiveText(
    '{"access_token":"ya29.body-token","refresh_token":"1//body-refresh"}'
  );
  assert.equal(sanitized.includes("ya29.body-token"), false);
  assert.equal(sanitized.includes("1//body-refresh"), false);
});

test("sanitizeErrorCode accepts bounded safe codes and rejects arbitrary text", () => {
  assert.equal(sanitizeErrorCode("GMAIL_TIMEOUT"), "GMAIL_TIMEOUT");
  assert.equal(sanitizeErrorCode("OAUTH_CREDENTIALS_INVALID"), "OAUTH_CREDENTIALS_INVALID");
  assert.equal(sanitizeErrorCode("secret token value"), "UNKNOWN");
  assert.equal(sanitizeErrorCode("x".repeat(200)), "UNKNOWN");
  assert.equal(sanitizeErrorCode(null), "UNKNOWN");
});
