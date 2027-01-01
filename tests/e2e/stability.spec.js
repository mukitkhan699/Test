const {
  test,
  expect,
  installExternalRequestPolicy,
  trackPage,
} = require("./support/fixtures");
const {
  uniqueEmail,
  createUserFixture,
  FIXTURE_PASSWORD,
} = require("./support/test-db");

const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 390, height: 844 },
];

test.describe("I. Stability and responsive forms", () => {
  test("public pages and auth forms work at desktop and mobile viewports without console or network errors", async ({
    browser,
    db,
    baseURL,
  }) => {
    const email = uniqueEmail("responsive");
    await createUserFixture(db, { email });

    for (const viewport of VIEWPORTS) {
      const context = await browser.newContext({
        baseURL,
        viewport: { width: viewport.width, height: viewport.height },
        serviceWorkers: "block",
      });
      await installExternalRequestPolicy(context, baseURL);
      const page = await context.newPage();
      const diagnostics = trackPage(page, baseURL);

      try {
        const home = await page.goto("/");
        expect(home.status(), `${viewport.name} home status`).toBe(200);
        await expect(page.locator(".brand").first()).toBeVisible();

        if (viewport.name === "mobile") {
          await expect(page.locator(".menu-toggle")).toBeVisible();
          await expect(page.locator(".header-register")).toBeHidden();
          await page.locator(".menu-toggle").click();
          await expect(page.locator("#primary-nav")).toBeVisible();
          await expect(page.locator('.primary-nav a[href="blog.html"]')).toBeVisible();
          await page.locator(".menu-toggle").click();
          await expect(page.locator("#primary-nav")).toBeHidden();
        } else {
          await expect(page.locator("#primary-nav")).toBeVisible();
          await expect(page.locator(".header-account")).toBeVisible();
          await expect(page.locator(".header-register")).toBeVisible();
        }

        await page.goto("/account.html");
        await expect(page.locator("#panel-login")).toBeVisible();
        await expect(page.locator("#form-login")).toBeVisible();
        await expect(page.locator("#login-email")).toBeVisible();
        await expect(page.locator("#login-password")).toBeVisible();
        await expect(page.locator('#form-login button[type="submit"]')).toBeVisible();

        for (const selector of [
          "#login-email",
          "#login-password",
          '#form-login button[type="submit"]',
        ]) {
          const box = await page.locator(selector).boundingBox();
          expect(box, `${viewport.name} ${selector} has layout`).not.toBeNull();
          expect(box.width).toBeGreaterThan(0);
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
        }

        await page.locator(".auth-tab[data-tab='register']").click();
        await expect(page.locator("#form-register")).toBeVisible();
        await expect(page.locator("#register-email")).toBeVisible();
        await expect(page.locator('#form-register button[type="submit"]')).toBeVisible();

        await page.locator(".tab-link[data-tab='login']").click();
        await page.locator('[data-panel="panel-reset-request"]').first().click();
        await expect(page.locator("#form-reset-request")).toBeVisible();
        await page
          .locator('[data-panel="panel-login"]:visible')
          .first()
          .click();

        await page.locator('[data-panel="panel-verify-request"]').first().click();
        await expect(page.locator("#form-verify-request")).toBeVisible();
        await page
          .locator('[data-panel="panel-login"]:visible')
          .first()
          .click();
        await expect(page.locator("#form-login")).toBeVisible();

        await page.locator("#login-email").fill(email);
        await page.locator("#login-password").fill(FIXTURE_PASSWORD);
        await Promise.all([
          page.waitForURL(/\/index\.html$/),
          page.locator('#form-login button[type="submit"]').click(),
        ]);
        await expect(page.locator(".brand").first()).toBeVisible();

        await page.goto("/account.html");
        await expect(page.locator("#auth-authenticated")).toBeVisible();
        await expect(page.locator("#profile-email")).toHaveText(email);
        await expect(page.locator("#profile-role")).toHaveText("reader");
        await expect(page.locator("#profile-status")).toHaveText("active");

        diagnostics.assertClean();
      } finally {
        await context.close();
      }
    }
  });
});
