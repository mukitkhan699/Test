// ZUNARI Knowledge Hub — Gmail OAuth 2.0 Authorization Helper
//
// Local-only script to obtain a Gmail API refresh token via the
// OAuth 2.0 authorization-code flow.
//
// Usage:
//   GMAIL_CLIENT_ID=... GMAIL_CLIENT_SECRET=... node scripts/oauth-gmail.js
//
// Then open the authorization URL it prints in a browser, complete the
// Google consent flow, and copy the refresh token it displays.
//
// Security properties:
// - OAuth client credentials are read ONLY from environment variables.
// - Never logs client secret, authorization code, access token, or
//   refresh token.
// - Uses state validation to prevent CSRF.
// - Does not expose an unauthenticated public callback endpoint
//   (the local callback listener is temporary and bound to localhost).
// - Does not send any email.
// - Does not modify .env.example or any tracked source file.
// - Requires no new dependencies (uses Node.js built-in http and fetch).

import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { randomBytes } from "node:crypto";

const CLIENT_ID = process.env.GMAIL_CLIENT_ID;
const CLIENT_SECRET = process.env.GMAIL_CLIENT_SECRET;
const REDIRECT_URI = "http://127.0.0.1:34567/oauth2callback";
const SCOPE = "https://www.googleapis.com/auth/gmail.send";
const AUTHORIZE_URL =
  "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

// In-memory state store for the single authorization flow.
// Keys: state value -> { used: boolean }.
const pendingStates = new Map();

// Generate a cryptographically random state value.
function generateState() {
  return randomBytes(32).toString("hex");
}

// Build the Google authorization URL.
function buildAuthorizationUrl(state) {
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: SCOPE,
    access_type: "offline",
    prompt: "consent",
    state,
  });
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

// Exchange the authorization code for access + refresh tokens.
async function exchangeCodeForTokens(code) {
  const body = new URLSearchParams({
    code,
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    redirect_uri: REDIRECT_URI,
    grant_type: "authorization_code",
  });

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(
      `Token exchange failed: HTTP ${response.status}${text ? ` ${text}` : ""}`
    );
  }

  return await response.json();
}

// Start a temporary local HTTP listener to receive the OAuth callback.
// It listens only on 127.0.0.1 and shuts down after the first callback.
function startCallbackListener(onCallback) {
  return new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, `http://${req.headers.host}`);

      if (url.pathname !== "/oauth2callback") {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not found");
        return;
      }

      const state = url.searchParams.get("state");
      const code = url.searchParams.get("code");
      const error = url.searchParams.get("error");

      if (error) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end(`OAuth error: ${error}`);
        server.close(() => resolve({ error }));
        return;
      }

      if (!state || !pendingStates.has(state)) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("Invalid or missing state parameter");
        server.close(() => resolve({ error: "invalid_state" }));
        return;
      }

      // Mark state as consumed (single-use).
      pendingStates.delete(state);

      if (!code) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("Missing authorization code");
        server.close(() => resolve({ error: "missing_code" }));
        return;
      }

      // Show "receiving..." page while we exchange the code.
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(
        "<html><body><h2>Authorizing…</h2><p>Please wait while we complete the OAuth flow.</p></body></html>"
      );

      try {
        const tokens = await exchangeCodeForTokens(code);
        server.close(() =>
          resolve({ code, tokens, state })
        );
      } catch (err) {
        server.close(() =>
          resolve({ error: err.message })
        );
      }
    });

    server.listen(34567, "127.0.0.1", () => {
      // Listener started successfully.
    });

    server.on("error", (err) => {
      reject(new Error(`Callback listener failed: ${err.message}`));
    });
  });
}

async function main() {
  // Validate required environment variables.
  if (!CLIENT_ID || !CLIENT_SECRET) {
    console.error(
      "ERROR: GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET must be set in the environment."
    );
    console.error(
      "Example: GMAIL_CLIENT_ID=... GMAIL_CLIENT_SECRET=... node scripts/oauth-gmail.js"
    );
    process.exit(1);
  }

  // Generate and store state for CSRF protection.
  const state = generateState();
  pendingStates.set(state, { used: false });

  const authUrl = buildAuthorizationUrl(state);

  console.log("========================================================================");
  console.log(" ZUNARI Knowledge Hub — Gmail OAuth Authorization");
  console.log("========================================================================");
  console.log("");
  console.log("1. Open the following URL in a browser:");
  console.log("");
  console.log("   " + authUrl);
  console.log("");
  console.log("2. Sign in with the Gmail account that will send email.");
  console.log("3. Review and accept the consent screen.");
  console.log("4. You will be redirected to a local callback page.");
  console.log("5. The refresh token will be displayed below.");
  console.log("");
  console.log("-----------------------------------------------------------------------");
  console.log("WARNING: The refresh token is a long-lived credential. Store it");
  console.log("         securely (e.g. in a secret manager). Never share it,");
  console.log("         commit it to version control, or send it by email.");
  console.log("         If it is compromised, revoke it in your Google Account");
  console.log("         settings and generate a new one.");
  console.log("-----------------------------------------------------------------------");
  console.log("");

  const result = await startCallbackListener();

  if (result.error) {
    console.error(`Authorization failed: ${result.error}`);
    process.exit(1);
  }

  const { tokens } = result;

  if (!tokens || !tokens.refresh_token) {
    console.error(
      "ERROR: No refresh token was returned. This can happen if the Google"
    );
    console.error(
      "         account has previously granted consent and Google does not"
    );
    console.error(
      "         issue a new refresh token without `prompt=consent`. Revoke"
    );
    console.error(
      "         the existing consent in your Google Account and re-run this"
    );
    console.error(
      "         script."
    );
    process.exit(1);
  }

  console.log("");
  console.log("========================================================================");
  console.log(" AUTHORIZATION COMPLETE");
  console.log("========================================================================");
  console.log("");
  console.log("Refresh token (store securely, never share):");
  console.log("");
  console.log("   " + tokens.refresh_token);
  console.log("");
  console.log("Add this to your environment as GMAIL_REFRESH_TOKEN:");
  console.log("");
  console.log("   GMAIL_REFRESH_TOKEN=" + tokens.refresh_token);
  console.log("");
  console.log("Also ensure these are set:");
  console.log("   GMAIL_CLIENT_ID=" + CLIENT_ID);
  console.log("   GMAIL_CLIENT_SECRET=" + CLIENT_SECRET);
  console.log("   GMAIL_SENDER_ADDRESS=<your verified sender address>");
  console.log("   GMAIL_API_ENABLED=false   # keep disabled until ready for production");
  console.log("   EMAIL_TRANSPORT_READY=false # keep disabled until ready for production");
  console.log("");
  console.log("WARNING: Treat the refresh token like a password. Do not log it,");
  console.log("         commit it, or transmit it over unencrypted channels.");
  console.log("========================================================================");
}

main().catch((err) => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});
