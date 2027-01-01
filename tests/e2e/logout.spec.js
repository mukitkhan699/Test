const { test, expect } = require("./support/fixtures");
const {
  loginThroughUi,
  fetchJsonInPage,
  findCookie,
} = require("./support/helpers");
const {
  uniqueEmail,
  createUserFixture,
  getActiveSessions,
  FIXTURE_PASSWORD,
} = require("./support/test-db");

test.describe("D. Logout and CSRF behavior", () => {
  test("valid logout revokes the server session, clears cookies, and browser back stays logged out", async ({
    page,
    db,
    baseURL,
    diagnostics,
  }) => {
    diagnostics.allowHttpError("GET", /\/api\/v1\/admin\/users$/, 401);
    const email = uniqueEmail("logout-valid");
    const user = await createUserFixture(db, { email });

    await loginThroughUi(page, { email, password: FIXTURE_PASSWORD });
    await page.goto("/account.html");
    await expect(page.locator("#auth-authenticated")).toBeVisible();
    await expect(page.locator("#profile-email")).toHaveText(email);

    const cookiesBefore = await page.context().cookies();
    const originalSession = findCookie(cookiesBefore, "zunari_session");
    expect(originalSession).not.toBeNull();
    const originalSessionValue = originalSession.value;

    await Promise.all([
      page.waitForURL(/\/index\.html$/),
      page.locator("#btn-logout").click(),
    ]);
    await expect(page.locator(".header-account")).toHaveText("Sign in");
    await expect(page.locator(".header-register")).toBeVisible();

    const cookiesAfter = await page.context().cookies();
    expect(findCookie(cookiesAfter, "zunari_session")).toBeNull();
    expect(findCookie(cookiesAfter, "zunari_csrf")).toBeNull();

    const sessions = await getActiveSessions(db, user.id);
    expect(sessions.length).toBeGreaterThan(0);
    expect(sessions.every((session) => session.revoked_at !== null)).toBe(true);

    const meAfterLogout = await fetchJsonInPage(page, "/api/v1/auth/me");
    expect(meAfterLogout.status).toBe(401);
    const adminAfterLogout = await fetchJsonInPage(
      page,
      "/api/v1/admin/users"
    );
    expect(adminAfterLogout.status).toBe(401);

    // Replaying the old cookie value must not revive the revoked session.
    await page.context().addCookies([
      {
        name: "zunari_session",
        value: originalSessionValue,
        url: baseURL,
      },
    ]);
    const replayMe = await fetchJsonInPage(page, "/api/v1/auth/me");
    expect(replayMe.status).toBe(401);
    await page.context().clearCookies();

    // Browser history back must not expose stale authenticated profile data.
    await page.goBack();
    await expect(page).toHaveURL(/\/account\.html$/);
    await expect(page.locator("#auth-unauthenticated")).toBeVisible();
    await expect(page.locator("#panel-login")).toBeVisible();
    await expect(page.locator("#auth-authenticated")).toBeHidden();
    await expect(page.locator("#profile-email")).toBeHidden();
  });

  test("failed logout shows a visible error and preserves the authenticated session until retry succeeds", async ({
    page,
    db,
    diagnostics,
  }) => {
    diagnostics.allowRequestFailure(
      "POST",
      /\/api\/v1\/auth\/logout$/
    );
    diagnostics.allowConsole(/ERR_INTERNET_DISCONNECTED|Failed to load resource/);

    const email = uniqueEmail("logout-failure");
    const user = await createUserFixture(db, { email });
    await loginThroughUi(page, { email, password: FIXTURE_PASSWORD });
    await page.goto("/account.html");
    await expect(page.locator("#auth-authenticated")).toBeVisible();
    await expect(page.locator("#profile-email")).toHaveText(email);

    await page.context().setOffline(true);
    await page.locator("#btn-logout").click();
    await expect(page.locator("#logout-error")).toBeVisible();
    await expect(page.locator("#logout-error")).toHaveText(
      "Unable to sign out. Please try again."
    );
    await expect(page).toHaveURL(/\/account\.html$/);
    await expect(page.locator("#auth-authenticated")).toBeVisible();
    await expect(page.locator("#profile-email")).toHaveText(email);
    await expect(page.locator("#btn-logout")).toBeEnabled();
    const activeSessions = await getActiveSessions(db, user.id);
    expect(
      activeSessions.some((session) => session.revoked_at === null)
    ).toBe(true);

    await page.context().setOffline(false);
    await Promise.all([
      page.waitForURL(/\/index\.html$/),
      page.locator("#btn-logout").click(),
    ]);
    await expect(page.locator(".header-account")).toHaveText("Sign in");
    const revokedSessions = await getActiveSessions(db, user.id);
    expect(
      revokedSessions.every((session) => session.revoked_at !== null)
    ).toBe(true);
  });

  test("logout without CSRF token is rejected and does not revoke the session", async ({
    page,
    db,
    diagnostics,
  }) => {
    diagnostics.allowHttpError(
      "POST",
      /\/api\/v1\/auth\/logout$/,
      403
    );
    const email = uniqueEmail("logout-csrf");
    const user = await createUserFixture(db, { email });
    await loginThroughUi(page, { email, password: FIXTURE_PASSWORD });

    const rejected = await page.evaluate(async () => {
      const response = await fetch("/api/v1/auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
      });
      return { status: response.status, body: await response.json() };
    });
    expect(rejected.status).toBe(403);
    expect(rejected.body.error).toBe("CSRF token required");

    const me = await fetchJsonInPage(page, "/api/v1/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.status).toBe("authenticated");
    const sessions = await getActiveSessions(db, user.id);
    expect(
      sessions.some((session) => session.revoked_at === null)
    ).toBe(true);
  });
});
