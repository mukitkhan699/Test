const path = require("path");
const { defineConfig } = require("playwright/test");

const port = Number(process.env.E2E_PORT || 4317);
const baseURL = process.env.E2E_BASE_URL || `http://127.0.0.1:${port}`;
const useExternalServer = Boolean(process.env.E2E_BASE_URL);
const chromiumExecutable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
const isCI = Boolean(process.env.CI);

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: /.*\.spec\.js/,
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  retries: 0,
  reporter: isCI
    ? [
        ["line"],
        [
          "html",
          {
            outputFolder: path.join(__dirname, "playwright-report"),
            open: "never",
          },
        ],
        [
          "json",
          { outputFile: path.join(__dirname, "test-results", "results.json") },
        ],
      ]
    : [["list"]],
  outputDir: path.join(__dirname, "test-results"),
  use: {
    baseURL,
    headless: true,
    viewport: { width: 1280, height: 900 },
    actionTimeout: 10_000,
    navigationTimeout: 20_000,
    screenshot: "only-on-failure",
    trace: "off",
    video: "off",
    serviceWorkers: "block",
    launchOptions: chromiumExecutable
      ? { executablePath: chromiumExecutable }
      : {},
  },
  webServer: useExternalServer
    ? undefined
    : {
        command: `node "${path.join(__dirname, "support/start-server.js")}"`,
        url: `${baseURL}/api/v1/health`,
        reuseExistingServer: false,
        timeout: 120_000,
        env: {
          TEST_DATABASE_URL: process.env.TEST_DATABASE_URL || "",
          E2E_PORT: String(port),
          NODE_ENV: "test",
          AUTH_API_ENABLED: "true",
          GMAIL_API_ENABLED: "false",
          EMAIL_TRANSPORT_READY: "false",
        },
        stdout: "pipe",
        stderr: "pipe",
      },
});
