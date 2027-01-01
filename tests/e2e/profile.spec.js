const { test, expect } = require("./support/fixtures");
const {
  loginThroughUi,
  fetchJsonInPage,
} = require("./support/helpers");
const {
  uniqueEmail,
  createUserFixture,
  FIXTURE_PASSWORD,
} = require("./support/test-db");

test.describe("H. Profile and navigation", () => {
  test("authenticated profile renders {status,user} data, email, roles, account status, and authenticated navigation", async ({
    page,
    db,
  }) => {
    const email = uniqueEmail("profile");
    const user = await createUserFixture(db, {
      email,
      displayName: "Profile Reader",
      roles: ["reader", "contributor"],
      accountStatus: "active",
    });

    await loginThroughUi(page, { email, password: FIXTURE_PASSWORD });
    await expect(page.locator(".header-account")).toHaveText("Profile");
    await expect(page.locator(".header-account")).toHaveAttribute(
      "href",
      "account.html"
    );
    await expect(page.locator(".header-register")).toBeHidden();

    await page.locator(".header-account").click();
    await expect(page).toHaveURL(/\/account\.html$/);
    await expect(page.locator("#auth-unauthenticated")).toBeHidden();
    await expect(page.locator("#auth-authenticated")).toBeVisible();
    await expect(page.locator("#profile-email")).toHaveText(email);
    await expect(page.locator("#profile-role")).toHaveText(
      "contributor, reader"
    );
    await expect(page.locator("#profile-status")).toHaveText("active");

    const meShape = await page.evaluate(async () => {
      const response = await fetch("/api/v1/auth/me", {
        credentials: "same-origin",
      });
      const data = await response.json();
      const userData = window.zunariAuth.unwrapUser(data);
      return {
        statusCode: response.status,
        wrapperStatus: data.status,
        outerHasUser: Boolean(data.user),
        unwrappedEmail: userData ? userData.email : null,
        unwrappedRoles: userData ? userData.roles : null,
        unwrappedStatus: userData ? userData.account_status : null,
        hasCsrfToken: typeof data.csrfToken === "string" && data.csrfToken.length > 10,
        wrapperWithoutUserUnwrapsToNull:
          window.zunariAuth.unwrapUser({ status: "authenticated" }) === null,
      };
    });
    expect(meShape.statusCode).toBe(200);
    expect(meShape.wrapperStatus).toBe("authenticated");
    expect(meShape.outerHasUser).toBe(true);
    expect(meShape.unwrappedEmail).toBe(email);
    expect(meShape.unwrappedRoles).toEqual(["contributor", "reader"]);
    expect(meShape.unwrappedStatus).toBe("active");
    expect(meShape.hasCsrfToken).toBe(true);
    expect(meShape.wrapperWithoutUserUnwrapsToNull).toBe(true);

    await page.locator(".brand").first().click();
    await expect(page).toHaveURL(/\/index\.html$/);
    await expect(page.locator(".header-account")).toHaveText("Profile");
    await expect(page.locator(".header-register")).toBeHidden();

    await Promise.all([
      page.waitForURL(/\/blog\.html$/),
      page.locator('.primary-nav a[href="blog.html"]').click(),
    ]);
    await expect(page.locator("h1")).toContainText("Articles");
    await expect(page.locator(".header-account")).toHaveText("Profile");
    await expect(page.locator(".header-register")).toBeHidden();
    const userEmailStillPresent = await page.evaluate(async () => {
      const response = await fetch("/api/v1/auth/me", {
        credentials: "same-origin",
      });
      const data = await response.json();
      return data.user && data.user.email;
    });
    expect(userEmailStillPresent).toBe(user.email);
  });
});
