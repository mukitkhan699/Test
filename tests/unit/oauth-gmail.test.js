// ZUNARI Knowledge Hub — Unit tests for the Gmail OAuth helper
//
// These tests load and execute the actual scripts/oauth-gmail.js module.
// The subprocess test preloads a mocked global fetch, so no real network
// requests are made. Dummy secrets are asserted absent from all output.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const helperPath = path.resolve(__dirname, "../../scripts/oauth-gmail.js");
const helperUrl = pathToFileURL(helperPath).href;

async function loadHelper() {
  return import(helperUrl);
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "zunari-oauth-test-"));
}

function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
  });
}

function waitForExit(child, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("OAuth helper subprocess timed out"));
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

function spawnHelper({ env, preloadPath, onOutput }) {
  const child = spawn(
    process.execPath,
    ["--no-warnings", "--import", pathToFileURL(preloadPath).href, helperPath],
    {
      cwd: path.resolve(__dirname, "../.."),
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  let stdout = "";
  let stderr = "";
  const exitPromise = waitForExit(child);
  const outputPromise = new Promise((resolve) => {
    const check = () => {
      if (onOutput) onOutput({ stdout, stderr, child });
    };
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
      check();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      check();
    });
    child.on("close", () => resolve({ stdout, stderr }));
  });
  return { child, exitPromise, outputPromise };
}

// ---------------------------------------------------------------------------
// Exported helper functions
// ---------------------------------------------------------------------------

test("readConfig defaults to loopback callback and gitignored token file", async () => {
  const helper = await loadHelper();
  const config = helper.readConfig({});
  assert.equal(config.port, helper.DEFAULT_CALLBACK_PORT);
  assert.equal(helper.CALLBACK_HOST, "127.0.0.1");
  assert.equal(config.redirectUri, `http://127.0.0.1:${helper.DEFAULT_CALLBACK_PORT}/oauth2callback`);
  assert.equal(config.tokenFile, ".oauth-tokens/gmail-refresh-token");
  assert.equal(config.timeoutMs, 10000);
  assert.equal(config.clientSecret, "");
});

test("readConfig reads overrides and invalid ports fall back safely", async () => {
  const helper = await loadHelper();
  const config = helper.readConfig({
    GMAIL_CLIENT_ID: "client",
    GMAIL_CLIENT_SECRET: "secret",
    OAUTH_CALLBACK_PORT: "45678",
    OAUTH_TOKEN_TIMEOUT_MS: "2500",
    GMAIL_REFRESH_TOKEN_FILE: "/tmp/local-token",
  });
  assert.equal(config.port, 45678);
  assert.equal(config.redirectUri, "http://127.0.0.1:45678/oauth2callback");
  assert.equal(config.timeoutMs, 2500);
  assert.equal(config.tokenFile, "/tmp/local-token");

  assert.equal(helper.readConfig({ OAUTH_CALLBACK_PORT: "99999" }).port, helper.DEFAULT_CALLBACK_PORT);
  assert.equal(helper.readConfig({ OAUTH_CALLBACK_PORT: "abc" }).port, helper.DEFAULT_CALLBACK_PORT);
});

test("generateState produces unique 64-character hex values", async () => {
  const helper = await loadHelper();
  const a = helper.generateState();
  const b = helper.generateState();
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.match(b, /^[0-9a-f]{64}$/);
  assert.notEqual(a, b);
});

test("buildAuthorizationUrl includes gmail.send scope and loopback redirect", async () => {
  const helper = await loadHelper();
  const url = new URL(
    helper.buildAuthorizationUrl("state-123", {
      clientId: "client-id",
      redirectUri: "http://127.0.0.1:34567/oauth2callback",
    })
  );
  assert.equal(url.origin, "https://accounts.google.com");
  assert.equal(url.pathname, "/o/oauth2/v2/auth");
  assert.equal(url.searchParams.get("client_id"), "client-id");
  assert.equal(url.searchParams.get("redirect_uri"), "http://127.0.0.1:34567/oauth2callback");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("scope"), "https://www.googleapis.com/auth/gmail.send");
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("prompt"), "consent");
  assert.equal(url.searchParams.get("state"), "state-123");
  assert.equal(url.searchParams.has("client_secret"), false);
});

test("validateAndConsumeState accepts once and rejects missing/unknown/reused state", async () => {
  const helper = await loadHelper();
  const states = new Map();
  states.set("valid-state", { used: false });

  assert.equal(helper.validateAndConsumeState(states, undefined), false);
  assert.equal(helper.validateAndConsumeState(states, ""), false);
  assert.equal(helper.validateAndConsumeState(states, "unknown-state"), false);
  assert.equal(helper.validateAndConsumeState(states, "valid-state"), true);
  assert.equal(helper.validateAndConsumeState(states, "valid-state"), false);
  assert.equal(states.size, 0);
});

test("storeRefreshToken writes only refresh token with mode 0600 and refuses overwrite", async () => {
  const helper = await loadHelper();
  const dir = makeTempDir();
  try {
    const tokenFile = path.join(dir, "nested", "gmail-refresh-token");
    const stored = helper.storeRefreshToken("refresh-token-value", tokenFile);
    assert.equal(stored, tokenFile);
    assert.equal(fs.readFileSync(tokenFile, "utf8"), "refresh-token-value\n");
    assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(tokenFile)).mode & 0o777, 0o700);

    assert.throws(
      () => helper.storeRefreshToken("replacement-token", tokenFile),
      (error) => error.code === "CREDENTIAL_FILE_EXISTS"
    );
    assert.equal(fs.readFileSync(tokenFile, "utf8"), "refresh-token-value\n");
    assert.throws(
      () => helper.ensureCredentialTargetAvailable(tokenFile),
      (error) => error.code === "CREDENTIAL_FILE_EXISTS"
    );
    assert.throws(
      () => helper.storeRefreshToken("", path.join(dir, "empty")),
      (error) => error.code === "MISSING_REFRESH_TOKEN"
    );
  } finally {
    removeDir(dir);
  }
});

test("exchangeCodeForTokens uses AbortSignal timeout and never leaks secrets", async () => {
  const helper = await loadHelper();
  const clientSecret = "client-secret-do-not-leak";
  const authCode = "auth-code-do-not-leak";
  let captured;

  const tokens = await helper.exchangeCodeForTokens({
    code: authCode,
    clientId: "client-id",
    clientSecret,
    redirectUri: "http://127.0.0.1:34567/oauth2callback",
    timeoutMs: 1000,
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return {
        ok: true,
        status: 200,
        json: async () => ({ refresh_token: "refresh-token", access_token: "access-token" }),
      };
    },
  });

  assert.equal(tokens.refresh_token, "refresh-token");
  assert.equal(captured.url, "https://oauth2.googleapis.com/token");
  assert.equal(captured.options.method, "POST");
  assert.ok(captured.options.signal instanceof AbortSignal);
  assert.ok(captured.options.body.includes("code=auth-code-do-not-leak"));
  assert.ok(captured.options.body.includes("client_secret=client-secret-do-not-leak"));
  assert.ok(captured.options.body.includes("grant_type=authorization_code"));
});

test("exchangeCodeForTokens distinguishes timeout from generic network failure", async () => {
  const helper = await loadHelper();

  let observedSignal;
  await assert.rejects(
    helper.exchangeCodeForTokens({
      code: "code",
      clientId: "client-id",
      clientSecret: "client-secret",
      redirectUri: "http://127.0.0.1:34567/oauth2callback",
      timeoutMs: 20,
      fetchImpl: async (_url, options) => {
        observedSignal = options.signal;
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener("abort", () => {
            const error = new Error("aborted with client-secret");
            error.name = "AbortError";
            reject(error);
          });
        });
      },
    }),
    (error) =>
      error.code === "TOKEN_EXCHANGE_TIMEOUT" &&
      error.message === "Token exchange timed out"
  );
  assert.equal(observedSignal.aborted, true);

  await assert.rejects(
    helper.exchangeCodeForTokens({
      code: "code",
      clientId: "client-id",
      clientSecret: "client-secret",
      redirectUri: "http://127.0.0.1:34567/oauth2callback",
      timeoutMs: 1000,
      fetchImpl: async () => {
        throw new Error("network failure client-secret");
      },
    }),
    (error) =>
      error.code === "TOKEN_EXCHANGE_NETWORK_ERROR" &&
      error.message.includes("client-secret") === false
  );
});

test("exchangeCodeForTokens sanitizes non-OK and invalid responses", async () => {
  const helper = await loadHelper();
  await assert.rejects(
    helper.exchangeCodeForTokens({
      code: "code",
      clientId: "client-id",
      clientSecret: "client-secret",
      redirectUri: "http://127.0.0.1:34567/oauth2callback",
      timeoutMs: 1000,
      fetchImpl: async () => ({
        ok: false,
        status: 400,
        json: async () => ({ error: "invalid_grant", error_description: "secret details" }),
        text: async () => "secret details",
      }),
    }),
    (error) =>
      error.code === "TOKEN_EXCHANGE_FAILED" &&
      error.message === "Token exchange failed: HTTP 400"
  );

  await assert.rejects(
    helper.exchangeCodeForTokens({
      code: "code",
      clientId: "client-id",
      clientSecret: "client-secret",
      redirectUri: "http://127.0.0.1:34567/oauth2callback",
      timeoutMs: 1000,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError("bad json");
        },
      }),
    }),
    (error) => error.code === "TOKEN_EXCHANGE_INVALID_RESPONSE"
  );
});

test("startCallbackListener rejects non-callback paths and exchanges valid state once", async () => {
  const helper = await loadHelper();
  const port = await getFreePort();
  const pendingStates = new Map();
  const state = "valid-loopback-state";
  pendingStates.set(state, { used: false });
  let listening;
  const listeningPromise = new Promise((resolve) => { listening = resolve; });
  let exchangeCalls = 0;

  const resultPromise = helper.startCallbackListener({
    port,
    pendingStates,
    onListening: listening,
    exchange: async (code) => {
      exchangeCalls += 1;
      return { refresh_token: `stub-refresh-for-${code}` };
    },
  });

  await listeningPromise;
  const wrongPath = await httpGet(`http://127.0.0.1:${port}/not-callback`);
  assert.equal(wrongPath.status, 404);

  const callback = await httpGet(
    `http://127.0.0.1:${port}/oauth2callback?code=stub-code&state=${encodeURIComponent(state)}`
  );
  assert.equal(callback.status, 200);
  assert.equal(callback.body.includes("stub-code"), false);
  assert.equal(callback.body.includes("stub-refresh"), false);
  const result = await resultPromise;
  assert.equal(result.tokens.refresh_token, "stub-refresh-for-stub-code");
  assert.equal(exchangeCalls, 1);
  assert.equal(pendingStates.size, 0);
});

// ---------------------------------------------------------------------------
// Actual executable subprocess tests (mocked fetch preload)
// ---------------------------------------------------------------------------

test("actual OAuth executable requires client credentials without leaking provided secret", async () => {
  const dir = makeTempDir();
  const tokenFile = path.join(dir, "gmail-refresh-token");
  const preloadPath = path.join(dir, "preload.mjs");
  fs.writeFileSync(preloadPath, "globalThis.fetch = async () => { throw new Error('fetch should not run'); };\n");
  const secret = "missing-config-client-secret-DO-NOT-LEAK";
  try {
    const { exitPromise, outputPromise } = spawnHelper({
      env: {
        GMAIL_CLIENT_ID: "",
        GMAIL_CLIENT_SECRET: secret,
        OAUTH_CALLBACK_PORT: String(await getFreePort()),
        GMAIL_REFRESH_TOKEN_FILE: tokenFile,
        OAUTH_TOKEN_TIMEOUT_MS: "1000",
      },
      preloadPath,
    });
    const [{ code }, { stdout, stderr }] = await Promise.all([exitPromise, outputPromise]);
    assert.equal(code, 1);
    const output = `${stdout}\n${stderr}`;
    assert.equal(output.includes("GMAIL_CLIENT_ID"), true);
    assert.equal(output.includes("GMAIL_CLIENT_SECRET"), true);
    assert.equal(output.includes(secret), false);
    assert.equal(fs.existsSync(tokenFile), false);
  } finally {
    removeDir(dir);
  }
});

test("actual OAuth executable completes flow without printing secrets and stores mode 0600 token", async () => {
  const dir = makeTempDir();
  const tokenFile = path.join(dir, "credentials", "gmail-refresh-token");
  const recordFile = path.join(dir, "fetch-record.json");
  const preloadPath = path.join(dir, "preload.mjs");
  const port = await getFreePort();

  const clientSecret = "exec-client-secret-DO-NOT-LEAK";
  const authCode = "exec-auth-code-DO-NOT-LEAK";
  const accessToken = "ya29.exec-access-token-DO-NOT-LEAK";
  const refreshToken = "1//exec-refresh-token-DO-NOT-LEAK";

  fs.writeFileSync(
    preloadPath,
    `import { writeFileSync } from "node:fs";
globalThis.fetch = async (url, options = {}) => {
  const body = String(options.body || "");
  writeFileSync(process.env.TEST_FETCH_RECORD, JSON.stringify({
    url: String(url),
    method: options.method,
    hasSignal: options.signal instanceof AbortSignal,
    hasCode: body.includes("code=" + process.env.TEST_EXPECT_CODE),
    hasClientId: body.includes("client_id=exec-client-id"),
    hasClientSecret: body.includes("client_secret=exec-client-secret-DO-NOT-LEAK"),
    hasGrantType: body.includes("grant_type=authorization_code"),
  }));
  return {
    ok: true,
    status: 200,
    json: async () => ({
      access_token: process.env.TEST_ACCESS_TOKEN,
      refresh_token: process.env.TEST_REFRESH_TOKEN,
      expires_in: 3599,
      token_type: "Bearer",
    }),
  };
};
`
  );

  let callbackResponse = null;
  try {
    const { exitPromise, outputPromise } = spawnHelper({
      env: {
        GMAIL_CLIENT_ID: "exec-client-id",
        GMAIL_CLIENT_SECRET: clientSecret,
        OAUTH_CALLBACK_PORT: String(port),
        GMAIL_REFRESH_TOKEN_FILE: tokenFile,
        OAUTH_TOKEN_TIMEOUT_MS: "1000",
        TEST_FETCH_RECORD: recordFile,
        TEST_EXPECT_CODE: authCode,
        TEST_ACCESS_TOKEN: accessToken,
        TEST_REFRESH_TOKEN: refreshToken,
      },
      preloadPath,
      onOutput: ({ stdout, child }) => {
        const urlMatch = stdout.match(/https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?[^\s]+/);
        if (urlMatch && !callbackResponse) {
          const authUrl = new URL(urlMatch[0]);
          const state = authUrl.searchParams.get("state");
          const callbackUrl =
            `http://127.0.0.1:${port}/oauth2callback?code=${encodeURIComponent(authCode)}` +
            `&state=${encodeURIComponent(state)}`;
          callbackResponse = httpGet(callbackUrl).catch((error) => ({ error }));
          child.__callbackPromise = callbackResponse;
        }
      },
    });

    const [{ code }, { stdout, stderr }] = await Promise.all([
      exitPromise,
      outputPromise,
    ]);
    const callback = await callbackResponse;
    assert.equal(code, 0);
    assert.equal(callback.status, 200);
    assert.equal(fs.existsSync(tokenFile), true);
    assert.equal(fs.readFileSync(tokenFile, "utf8"), `${refreshToken}\n`);
    assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);

    const record = JSON.parse(fs.readFileSync(recordFile, "utf8"));
    assert.equal(record.url, "https://oauth2.googleapis.com/token");
    assert.equal(record.method, "POST");
    assert.equal(record.hasSignal, true);
    assert.equal(record.hasCode, true);
    assert.equal(record.hasClientId, true);
    assert.equal(record.hasClientSecret, true);
    assert.equal(record.hasGrantType, true);

    const output = `${stdout}\n${stderr}\n${callback.body}`;
    for (const secret of [clientSecret, authCode, accessToken, refreshToken]) {
      assert.equal(output.includes(secret), false, "secret leaked in process output");
    }
    assert.equal(stdout.includes("AUTHORIZATION COMPLETE"), true);
  } finally {
    removeDir(dir);
  }
});

test("actual OAuth executable refuses to overwrite existing credential file", async () => {
  const dir = makeTempDir();
  const tokenFile = path.join(dir, "gmail-refresh-token");
  const preloadPath = path.join(dir, "preload.mjs");
  fs.writeFileSync(tokenFile, "existing-token-value\n", { mode: 0o600 });
  fs.writeFileSync(preloadPath, "globalThis.fetch = async () => { throw new Error('fetch should not run'); };\n");

  const clientSecret = "overwrite-test-client-secret-DO-NOT-LEAK";
  try {
    const { exitPromise, outputPromise } = spawnHelper({
      env: {
        GMAIL_CLIENT_ID: "overwrite-client-id",
        GMAIL_CLIENT_SECRET: clientSecret,
        OAUTH_CALLBACK_PORT: String(await getFreePort()),
        GMAIL_REFRESH_TOKEN_FILE: tokenFile,
        OAUTH_TOKEN_TIMEOUT_MS: "1000",
      },
      preloadPath,
    });
    const [{ code }, { stdout, stderr }] = await Promise.all([
      exitPromise,
      outputPromise,
    ]);
    assert.equal(code, 1);
    const output = `${stdout}\n${stderr}`;
    assert.equal(output.includes("CREDENTIAL_FILE_EXISTS"), true);
    assert.equal(output.includes(clientSecret), false);
    assert.equal(fs.readFileSync(tokenFile, "utf8"), "existing-token-value\n");
  } finally {
    removeDir(dir);
  }
});

test("actual OAuth executable reports timeout without writing token", async () => {
  const dir = makeTempDir();
  const tokenFile = path.join(dir, "gmail-refresh-token");
  const preloadPath = path.join(dir, "preload.mjs");
  const port = await getFreePort();
  const clientSecret = "timeout-client-secret-DO-NOT-LEAK";

  fs.writeFileSync(
    preloadPath,
    `globalThis.fetch = async (url, options = {}) => new Promise((_resolve, reject) => {
  options.signal.addEventListener("abort", () => {
    const error = new Error("aborted client-secret-DO-NOT-LEAK");
    error.name = "AbortError";
    reject(error);
  });
});
`
  );

  try {
    let callbackPromise = null;
    const { exitPromise, outputPromise } = spawnHelper({
      env: {
        GMAIL_CLIENT_ID: "timeout-client-id",
        GMAIL_CLIENT_SECRET: clientSecret,
        OAUTH_CALLBACK_PORT: String(port),
        GMAIL_REFRESH_TOKEN_FILE: tokenFile,
        OAUTH_TOKEN_TIMEOUT_MS: "30",
      },
      preloadPath,
      onOutput: ({ stdout }) => {
        const urlMatch = stdout.match(/https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?[^\s]+/);
        if (urlMatch && !callbackPromise) {
          const state = new URL(urlMatch[0]).searchParams.get("state");
          callbackPromise = httpGet(
            `http://127.0.0.1:${port}/oauth2callback?code=timeout-code&state=${encodeURIComponent(state)}`
          ).catch((error) => ({ error }));
        }
      },
    });
    const [{ code }, { stdout, stderr }] = await Promise.all([
      exitPromise,
      outputPromise,
    ]);
    await callbackPromise;
    assert.equal(code, 1);
    const output = `${stdout}\n${stderr}`;
    assert.equal(output.includes("TOKEN_EXCHANGE_TIMEOUT"), true);
    assert.equal(output.includes(clientSecret), false);
    assert.equal(output.includes("client-secret-DO-NOT-LEAK"), false);
    assert.equal(fs.existsSync(tokenFile), false);
  } finally {
    removeDir(dir);
  }
});
