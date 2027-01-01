// ZUNARI Knowledge Hub — Gmail OAuth 2.0 Authorization Helper
//
// Local-only script to obtain a Gmail API refresh token via the
// OAuth 2.0 authorization-code flow.
//
// Usage:
//   GMAIL_CLIENT_ID=... GMAIL_CLIENT_SECRET=... node scripts/oauth-gmail.js
//
// Then open the authorization URL it prints in a browser and complete the
// Google consent flow. The refresh token is written to a local credential
// file (default: .oauth-tokens/gmail-refresh-token, ignored by git) with
// file permission 0600. It is never printed to stdout/stderr.
//
// Security properties:
// - OAuth client credentials are read ONLY from environment variables.
// - Never logs client secret, authorization code, access token, or
//   refresh token.
// - Persists only the refresh token, using an exclusive-create local file
//   with restrictive permissions; refuses to overwrite an existing file.
// - Uses cryptographically secure, single-use state validation.
// - The temporary local callback listener binds only to 127.0.0.1.
// - Token-exchange requests have a bounded timeout.
// - Does not send any email or modify tracked source files.

import { createServer } from "node:http";
import {
  chmodSync,
  closeSync,
  existsSync,
  fchmodSync,
  mkdirSync,
  openSync,
  realpathSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";

export const CALLBACK_HOST = "127.0.0.1";
export const DEFAULT_CALLBACK_PORT = 34567;
const DEFAULT_TOKEN_TIMEOUT_MS = 10000;
export const DEFAULT_TOKEN_FILE = ".oauth-tokens/gmail-refresh-token";

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/gmail.send";

class OAuthHelperError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "OAuthHelperError";
    this.code = code;
  }
}

function parsePort(value) {
  if (value === undefined || value === null || value === "") {
    return DEFAULT_CALLBACK_PORT;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return DEFAULT_CALLBACK_PORT;
  }
  return parsed;
}

function parseTimeoutMs(value) {
  if (value === undefined || value === null || value === "") {
    return DEFAULT_TOKEN_TIMEOUT_MS;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_TOKEN_TIMEOUT_MS;
  }
  return Math.min(Math.floor(parsed), 120000);
}

export function readConfig(env = process.env) {
  const port = parsePort(env.OAUTH_CALLBACK_PORT);
  return {
    clientId: env.GMAIL_CLIENT_ID || "",
    clientSecret: env.GMAIL_CLIENT_SECRET || "",
    port,
    redirectUri: `http://${CALLBACK_HOST}:${port}/oauth2callback`,
    tokenFile: env.GMAIL_REFRESH_TOKEN_FILE || DEFAULT_TOKEN_FILE,
    timeoutMs: parseTimeoutMs(env.OAUTH_TOKEN_TIMEOUT_MS),
  };
}

// Generate a cryptographically random state value.
export function generateState() {
  return randomBytes(32).toString("hex");
}

// Build the Google authorization URL.
export function buildAuthorizationUrl(state, {
  clientId,
  redirectUri,
} = {}) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: SCOPE,
    access_type: "offline",
    prompt: "consent",
    state,
  });
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

export function validateAndConsumeState(pendingStates, suppliedState) {
  if (typeof suppliedState !== "string" || !suppliedState) return false;

  let matchedKey = null;
  for (const key of pendingStates.keys()) {
    const keyBuffer = Buffer.from(key, "utf8");
    const suppliedBuffer = Buffer.from(suppliedState, "utf8");
    if (
      keyBuffer.length === suppliedBuffer.length &&
      timingSafeEqual(keyBuffer, suppliedBuffer)
    ) {
      matchedKey = key;
      break;
    }
  }
  if (!matchedKey) return false;
  // Single-use: remove immediately on match.
  pendingStates.delete(matchedKey);
  return true;
}

// Exchange the authorization code for tokens. Never logs or embeds
// credentials/tokens in thrown errors.
export async function exchangeCodeForTokens({
  code,
  clientId,
  clientSecret,
  redirectUri,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TOKEN_TIMEOUT_MS,
}) {
  if (typeof fetchImpl !== "function") {
    throw new OAuthHelperError("FETCH_UNAVAILABLE", "Fetch is unavailable");
  }

  const body = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  if (typeof timer.unref === "function") timer.unref();

  let response;
  try {
    response = await fetchImpl(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: controller.signal,
    });
  } catch (error) {
    if (
      timedOut ||
      controller.signal.aborted ||
      error?.name === "AbortError" ||
      error?.name === "TimeoutError"
    ) {
      throw new OAuthHelperError("TOKEN_EXCHANGE_TIMEOUT", "Token exchange timed out");
    }
    throw new OAuthHelperError(
      "TOKEN_EXCHANGE_NETWORK_ERROR",
      "Token exchange request failed"
    );
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    // Do not include the response body: it may contain sensitive details.
    throw new OAuthHelperError(
      "TOKEN_EXCHANGE_FAILED",
      `Token exchange failed: HTTP ${response.status}`
    );
  }

  let data;
  try {
    data = await response.json();
  } catch (_error) {
    throw new OAuthHelperError(
      "TOKEN_EXCHANGE_INVALID_RESPONSE",
      "Token exchange returned an invalid response"
    );
  }
  return data;
}

// Persist only the refresh token. The file is created exclusively so an
// existing credential can never be overwritten, and permissions are 0600.
export function storeRefreshToken(refreshToken, filePath = DEFAULT_TOKEN_FILE) {
  if (typeof refreshToken !== "string" || !refreshToken) {
    throw new OAuthHelperError("MISSING_REFRESH_TOKEN", "Refresh token is missing");
  }

  const target = resolve(filePath);
  const directory = dirname(target);
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    try {
      chmodSync(directory, 0o700);
    } catch (_chmodError) {
      // Best-effort directory permission hardening.
    }
  } catch (_error) {
    throw new OAuthHelperError(
      "CREDENTIAL_DIRECTORY_FAILED",
      "Unable to prepare credential directory"
    );
  }

  let fd;
  try {
    fd = openSync(target, "wx", 0o600);
    try {
      fchmodSync(fd, 0o600);
    } catch (_chmodError) {
      // The open mode already requests 0600; continue if fchmod is unsupported.
    }
    writeSync(fd, `${refreshToken}\n`, null, "utf8");
  } catch (error) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch (_closeError) { /* ignore */ }
      fd = undefined;
      try { unlinkSync(target); } catch (_unlinkError) { /* ignore */ }
    }
    if (error && error.code === "EEXIST") {
      throw new OAuthHelperError(
        "CREDENTIAL_FILE_EXISTS",
        "Credential file already exists; refusing to overwrite"
      );
    }
    throw new OAuthHelperError(
      "CREDENTIAL_STORE_FAILED",
      "Unable to store credential file"
    );
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch (_closeError) { /* ignore */ }
    }
  }
  return target;
}

export function ensureCredentialTargetAvailable(filePath = DEFAULT_TOKEN_FILE) {
  const target = resolve(filePath);
  if (existsSync(target)) {
    throw new OAuthHelperError(
      "CREDENTIAL_FILE_EXISTS",
      "Credential file already exists; refusing to overwrite"
    );
  }
  return target;
}

// Start a temporary local HTTP listener to receive the OAuth callback.
// It binds only to 127.0.0.1 and closes after the first handled callback.
export function startCallbackListener({
  port = DEFAULT_CALLBACK_PORT,
  pendingStates,
  exchange,
  onListening,
}) {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;

    const server = createServer(async (req, res) => {
      const url = new URL(
        req.url || "/",
        `http://${req.headers.host || CALLBACK_HOST}`
      );

      if (url.pathname !== "/oauth2callback") {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }

      const state = url.searchParams.get("state");
      const code = url.searchParams.get("code");
      const error = url.searchParams.get("error");

      const finish = (result) => {
        if (settled) return;
        settled = true;
        server.close(() => resolvePromise(result));
      };

      if (error) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("OAuth authorization failed");
        finish({ error: "oauth_error" });
        return;
      }

      if (!validateAndConsumeState(pendingStates, state)) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Invalid or missing state parameter");
        finish({ error: "invalid_state" });
        return;
      }

      if (!code) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Missing authorization code");
        finish({ error: "missing_code" });
        return;
      }

      // Show a static waiting page; it never includes credentials.
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        "<html><body><h2>Authorizing...</h2>" +
          "<p>Please wait while we complete the OAuth flow. " +
          "You may close this window after the helper finishes.</p></body></html>"
      );

      try {
        const tokens = await exchange(code);
        finish({ tokens });
      } catch (exchangeError) {
        finish({
          error: exchangeError && exchangeError.code
            ? exchangeError.code
            : "token_exchange_failed",
        });
      }
    });

    server.on("error", (_error) => {
      if (!settled) {
        settled = true;
        rejectPromise(
          new OAuthHelperError(
            "CALLBACK_LISTENER_FAILED",
            "Failed to start local OAuth callback listener"
          )
        );
      }
    });

    server.listen(port, CALLBACK_HOST, () => {
      if (typeof onListening === "function") onListening();
    });
  });
}

function safeErrorCode(error) {
  if (
    error &&
    typeof error.code === "string" &&
    /^[A-Z0-9_]{1,64}$/.test(error.code)
  ) {
    return error.code;
  }
  return "OAUTH_HELPER_ERROR";
}

export async function runOAuthHelper({
  env = process.env,
  fetchImpl = globalThis.fetch,
  stdout = process.stdout,
  stderr = process.stderr,
  pendingStates = new Map(),
} = {}) {
  const log = (line = "") => stdout.write(`${line}\n`);
  const logError = (line) => stderr.write(`${line}\n`);
  const config = readConfig(env);

  if (!config.clientId || !config.clientSecret) {
    logError(
      "ERROR: GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET must be set in the environment."
    );
    logError(
      "Example: GMAIL_CLIENT_ID=... GMAIL_CLIENT_SECRET=... node scripts/oauth-gmail.js"
    );
    return { exitCode: 1, error: "missing_configuration" };
  }

  let target;
  try {
    target = ensureCredentialTargetAvailable(config.tokenFile);
  } catch (error) {
    logError(`ERROR: ${safeErrorCode(error)}: ${error.message}`);
    return { exitCode: 1, error: safeErrorCode(error) };
  }

  const state = generateState();
  pendingStates.set(state, { used: false });
  const authUrl = buildAuthorizationUrl(state, {
    clientId: config.clientId,
    redirectUri: config.redirectUri,
  });

  const printInstructions = () => {
    log("========================================================================");
    log(" ZUNARI Knowledge Hub — Gmail OAuth Authorization");
    log("========================================================================");
    log("");
    log("1. Open the following URL in a browser:");
    log("");
    log("   " + authUrl);
    log("");
    log("2. Sign in with the Gmail account that will send email.");
    log("3. Review and accept the consent screen.");
    log("4. You will be redirected to the local callback page.");
    log("5. The refresh token will be stored securely in a local file with");
    log("   owner-only permissions. It will not be printed in this terminal.");
    log("");
    log("-----------------------------------------------------------------------");
    log("Target credential file (must not already exist):");
    log("   " + target);
    log("-----------------------------------------------------------------------");
    log("");
  };

  let result;
  try {
    result = await startCallbackListener({
      port: config.port,
      pendingStates,
      onListening: printInstructions,
      exchange: (code) =>
        exchangeCodeForTokens({
          code,
          clientId: config.clientId,
          clientSecret: config.clientSecret,
          redirectUri: config.redirectUri,
          fetchImpl,
          timeoutMs: config.timeoutMs,
        }),
    });
  } catch (error) {
    logError(`ERROR: Authorization failed (${safeErrorCode(error)})`);
    return { exitCode: 1, error: safeErrorCode(error) };
  }

  if (result.error) {
    logError(`ERROR: Authorization failed (${safeErrorCode({ code: result.error })})`);
    return { exitCode: 1, error: result.error };
  }

  const tokens = result.tokens;
  if (!tokens || !tokens.refresh_token) {
    logError("ERROR: No refresh token was returned.");
    logError(
      "Revoke the existing consent in your Google Account and re-run this helper."
    );
    return { exitCode: 1, error: "missing_refresh_token" };
  }

  let storedPath;
  try {
    storedPath = storeRefreshToken(tokens.refresh_token, target);
  } catch (error) {
    logError(`ERROR: Unable to store refresh token (${safeErrorCode(error)})`);
    return { exitCode: 1, error: safeErrorCode(error) };
  }

  log("");
  log("========================================================================");
  log(" AUTHORIZATION COMPLETE");
  log("========================================================================");
  log("");
  log("Refresh token stored securely (mode 0600) at:");
  log("   " + storedPath);
  log("");
  log("Configure these environment variables on the server (never commit them):");
  log("   GMAIL_REFRESH_TOKEN=<read from the credential file above>");
  log("   GMAIL_SENDER_ADDRESS=<your verified sender address>");
  log("   GMAIL_API_ENABLED=false   # keep disabled until ready for production");
  log("   EMAIL_TRANSPORT_READY=false # keep disabled until ready for production");
  log("");
  log("WARNING: Treat the refresh token like a password. Never log, commit, or");
  log("         share it.");
  log("========================================================================");

  return { exitCode: 0, tokenFile: storedPath };
}

export async function main(options = {}) {
  return runOAuthHelper(options);
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
  } catch (_error) {
    return false;
  }
}

export { OAuthHelperError };

if (isMainModule()) {
  main()
    .then((result) => {
      process.exitCode = result.exitCode;
    })
    .catch(() => {
      process.stderr.write("ERROR: OAuth helper failed unexpectedly.\n");
      process.exitCode = 1;
    });
}
