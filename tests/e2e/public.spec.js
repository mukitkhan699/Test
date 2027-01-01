const { test, expect } = require("./support/fixtures");
const {
  loginThroughUi,
} = require("./support/helpers");
const {
  uniqueEmail,
  createUserFixture,
  FIXTURE_PASSWORD,
} = require("./support/test-db");

const PUBLIC_PAGES = [
  { path: "/", heading: /Ideas worth/i },
  { path: "/blog.html", heading: /^Articles$/ },
  { path: "/stories.html", heading: /^Stories$/ },
  { path: "/resources.html", heading: /Research & resources/i },
  { path: "/pdf-library.html", heading: /PDF library/i },
  { path: "/gallery.html", heading: /^Gallery$/ },
  { path: "/about.html", heading: /About the Knowledge Hub/i },
  {
    path: "/authors/md-abdul-mukit-khan.html",
    heading: /Md\. Abdul Mukit Khan/i,
  },
  {
    path: "/Blogs/The%20Future%20of%20Gadgets%3A%20Top%205%20Must-Have%20Tech%20Innovations%20in%202025.html",
    heading: /The Future of Gadgets/i,
  },
];

test.describe("A. Public pages and authentication entry points", () => {
  test("public homepage, login and register views load with unauthenticated state", async ({
    page,
  }) => {
    const response = await page.goto("/");
    expect(response.status()).toBe(200);
    await expect(page.locator("#hero-title")).toContainText("Ideas worth");
    await expect(page.locator(".header-account")).toHaveText("Sign in");
    await expect(page.locator(".header-register")).toBeVisible();
    await expect(page.locator(".header-register")).toHaveAttribute(
      "href",
      "account.html#register"
    );
    await expect
      .poll(() => page.evaluate(() => typeof window.zunariAuth))
      .toBe("object");

    await page.locator(".header-account").click();
    await expect(page).toHaveURL(/\/account\.html$/);
    await expect(page.locator("#panel-login")).toBeVisible();
    await expect(page.locator("#auth-unauthenticated")).toBeVisible();
    await expect(page.locator("#auth-authenticated")).toBeHidden();
    await expect(page.locator("#form-login")).toBeVisible();
    await expect(page.locator("#form-register")).toBeHidden();

    await page.goto("/");
    await page.locator(".header-register").click();
    await expect(page).toHaveURL(/\/account\.html(?:#register)?$/);
    await expect(page.locator("#panel-register")).toBeVisible();
    await expect(page.locator("#form-register")).toBeVisible();
    await expect(page.locator("#form-login")).toBeHidden();
  });

  test("authenticated auth state is reflected on public pages", async ({
    page,
    db,
  }) => {
    const email = uniqueEmail("public-auth");
    await createUserFixture(db, { email });

    await loginThroughUi(page, {
      email,
      password: FIXTURE_PASSWORD,
    });

    await expect(page.locator(".header-account")).toHaveText("Profile");
    await expect(page.locator(".header-account")).toHaveClass(/button-gold/);
    await expect(page.locator(".header-register")).toBeHidden();

    await page.goto("/blog.html");
    await expect(page.locator("h1")).toContainText("Articles");
    await expect(page.locator(".header-account")).toHaveText("Profile");
    await expect(page.locator(".header-account")).toHaveAttribute(
      "href",
      "account.html"
    );
    await expect(page.locator(".header-register")).toBeHidden();
  });

  test("all public pages render and internal navigation links resolve", async ({
    page,
  }) => {
    for (const { path, heading } of PUBLIC_PAGES) {
      const response = await page.goto(path);
      expect(response.status(), `status for ${path}`).toBe(200);
      await expect(page.locator("h1").first()).toContainText(heading);
      await expect
        .poll(() => page.evaluate(() => typeof window.zunariAuth))
        .toBe("object");
    }

    await page.goto("/");
    const hrefs = await page
      .locator("a[href]")
      .evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute("href")))
      .then((values) => [...new Set(values)]);

    const internalTargets = hrefs
      .filter((href) => href && !href.startsWith("#"))
      .map((href) => new URL(href, page.url()))
      .filter((url) => url.origin === new URL(page.url()).origin);

    expect(internalTargets.length).toBeGreaterThan(8);
    for (const target of internalTargets) {
      const response = await page.request.get(target.href);
      expect(
        response.status(),
        `internal link ${target.pathname} should resolve`
      ).toBe(200);
    }
  });
});
