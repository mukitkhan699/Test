const base = require("playwright/test");
const { trackPage } = require("./diagnostics");
const { createTestPool } = require("./test-db");

const TRANSPARENT_GIF = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
  "base64"
);

async function installExternalRequestPolicy(context, baseURL) {
  const localOrigin = new URL(baseURL).origin;
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = request.url();
    if (!/^https?:/i.test(url)) return route.continue();

    let requestOrigin;
    try {
      requestOrigin = new URL(url).origin;
    } catch (_error) {
      return route.abort();
    }
    if (requestOrigin === localOrigin) return route.continue();

    // Public pages reference decorative Unsplash images. Serve a tiny local
    // placeholder so browser tests stay deterministic without changing the app.
    if (request.resourceType() === "image") {
      return route.fulfill({
        status: 200,
        contentType: "image/gif",
        body: TRANSPARENT_GIF,
      });
    }
    return route.abort();
  });
}

const test = base.extend({
  context: async ({ context, baseURL }, use) => {
    await installExternalRequestPolicy(context, baseURL);
    await use(context);
  },

  db: [
    async ({}, use) => {
      const pool = createTestPool();
      try {
        await use(pool);
      } finally {
        await pool.end();
      }
    },
    { scope: "worker" },
  ],

  resetRateLimits: [
    async ({ db }, use) => {
      await db.query("DELETE FROM rate_limits");
      await use();
    },
    { auto: true },
  ],

  diagnostics: [
    async ({ page, baseURL }, use) => {
      const diagnostics = trackPage(page, baseURL);
      await use(diagnostics);
      diagnostics.assertClean();
    },
    { auto: true },
  ],
});

const { expect } = base;

module.exports = {
  test,
  expect,
  installExternalRequestPolicy,
  trackPage,
};
