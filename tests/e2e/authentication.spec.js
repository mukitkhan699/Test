const { test, expect, installExternalRequestPolicy, trackPage } = require("./support/fixtures");
const {
  loginThroughUi,
  loginExpectingFailure,
  gotoAccount,
  readCsrfToken,
  fetchJsonInPage,
  fetchJsonWithTokenInPage,
  findCookie,
} = require("./support/helpers");
const {
  uniqueEmail,
  createUserFixture,
  getActiveSessions,
  FIXTURE_PASSWORD,
} = require("./support/test-db");

test.describe("C. Login, sessions and CSRF", () => {
  test("valid login sets secure session cookies and survives reload with CSRF restoration", async ({
    page,
    db,
  }) => {
    const email = uniqueEmail("login-session");
    await createUserFixture(db, { email, displayName: "Session Reader" });

    await loginThroughUi(page, { email, password: FIXTURE_PASSWORD });

    const cookies = await page.context().cookies();
    const sessionCookie = findCookie(cookies, "zunari_session");
    const csrfCookie = findCookie(cookies, "zunari_csrf");
    expect(sessionCookie).not.toBeNull();
    expect(csrfCookie).not.toBeNull();

    expect(sessionCookie.httpOnly).toBe(true);
    expect(sessionCookie.sameSite).toBe("Lax");
    expect(sessionCookie.path).toBe("/");
    expect(sessionCookie.secure).toBe(false);
    expect(sessionCookie.expires).toBeGreaterThan(Date.now() / 1000);
    expect(csrfCookie.httpOnly).toBe(true);
    expect(csrfCookie.sameSite).toBe("Lax");
    expect(csrfCookie.path).toBe("/");
    expect(csrfCookie.secure).toBe(false);
    expect(csrfCookie.expires).toBeGreaterThan(Date.now() / 1000);

    const documentCookie = await page.evaluate(() => document.cookie);
    expect(documentCookie).not.toContain("zunari_session");
    expect(documentCookie).not.toContain("zunari_csrf");
    const storageKeys = await page.evaluate(() => ({
      local: Object.keys(localStorage),
      session: Object.keys(sessionStorage),
    }));
    expect(storageKeys.local).toEqual([]);
    expect(storageKeys.session).toEqual([]);

    await page.goto("/account.html");
    await expect(page.locator("#auth-authenticated")).toBeVisible();
    await expect(page.locator("#profile-email")).toHaveText(email);
    await expect(page.locator("#profile-role")).toHaveText("reader");
    await expect(page.locator("#profile-status")).toHaveText("active");

    const csrfBeforeReload = await readCsrfToken(page);
    expect(typeof csrfBeforeReload).toBe("string");
    expect(csrfBeforeReload.length).toBeGreaterThan(10);

    await page.reload();
    await expect(page.locator("#auth-authenticated")).toBeVisible();
    await expect(page.locator("#profile-email")).toHaveText(email);
    const csrfAfterReload = await readCsrfToken(page);
    expect(typeof csrfAfterReload).toBe("string");
    expect(csrfAfterReload === csrfBeforeReload).toBe(true);

    const cookiesAfterReload = await page.context().cookies();
    const sessionAfterReload = findCookie(cookiesAfterReload, "zunari_session");
    expect(
      Boolean(
        sessionCookie &&
          sessionAfterReload &&
          sessionAfterReload.value === sessionCookie.value
      )
    ).toBe(true);

    const me = await fetchJsonInPage(page, "/api/v1/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.status).toBe("authenticated");
    expect(me.body.user.email).toBe(email);
    expect(me.body.user.roles).toEqual(["reader"]);
    expect(typeof me.body.csrfToken).toBe("string");
  });

  test("invalid credentials are rejected generically without creating a session", async ({
    page,
    db,
    diagnostics,
  }) => {
    diagnostics.allowHttpError(
      "POST",
      /\/api\/v1\/auth\/login$/,
      401
    );
    const email = uniqueEmail("invalid-login");
    await createUserFixture(db, { email });

    await loginExpectingFailure(page, {
      email,
      password: "Wrong-Password9!",
    });
    let cookies = await page.context().cookies();
    expect(findCookie(cookies, "zunari_session")).toBeNull();
    expect(findCookie(cookies, "zunari_csrf")).toBeNull();

    await loginExpectingFailure(page, {
      email: uniqueEmail("missing-account"),
      password: FIXTURE_PASSWORD,
    });
    cookies = await page.context().cookies();
    expect(findCookie(cookies, "zunari_session")).toBeNull();
    expect(findCookie(cookies, "zunari_csrf")).toBeNull();
  });

  test("stale or invalid CSRF cookie is rotated by /me and logout succeeds", async ({
    page,
    db,
    baseURL,
  }) => {
    const email = uniqueEmail("csrf-recovery");
    const user = await createUserFixture(db, { email });
    await loginThroughUi(page, { email, password: FIXTURE_PASSWORD });

    await page.context().addCookies([
      {
        name: "zunari_csrf",
        value: "stale-invalid-csrf-value",
        url: baseURL,
      },
    ]);
    await page.goto("/account.html");
    await expect(page.locator("#auth-authenticated")).toBeVisible();
    await expect(page.locator("#profile-email")).toHaveText(email);

    const cookies = await page.context().cookies();
    const rotated = findCookie(cookies, "zunari_csrf");
    expect(rotated).not.toBeNull();
    expect(rotated.value === "stale-invalid-csrf-value").toBe(false);
    expect(rotated.httpOnly).toBe(true);
    const restoredToken = await readCsrfToken(page);
    expect(typeof restoredToken).toBe("string");
    expect(restoredToken.length).toBeGreaterThan(10);

    await Promise.all([
      page.waitForURL(/\/index\.html$/),
      page.locator("#btn-logout").click(),
    ]);
    const sessions = await getActiveSessions(db, user.id);
    expect(sessions.length).toBeGreaterThan(0);
    expect(sessions.every((session) => session.revoked_at !== null)).toBe(true);
  });

  test("CSRF token from another session is rejected", async ({
    browser,
    page,
    db,
    baseURL,
  }) => {
    const emailA = uniqueEmail("cross-session-a");
    const emailB = uniqueEmail("cross-session-b");
    await createUserFixture(db, { email: emailA });
    await createUserFixture(db, { email: emailB });

    await loginThroughUi(page, { email: emailA, password: FIXTURE_PASSWORD });
    const tokenA = await readCsrfToken(page);
    expect(typeof tokenA).toBe("string");

    const contextB = await browser.newContext({
      baseURL,
      viewport: { width: 1280, height: 900 },
      serviceWorkers: "block",
    });
    await installExternalRequestPolicy(contextB, baseURL);
    const pageB = await contextB.newPage();
    const diagnosticsB = trackPage(pageB, baseURL);
    diagnosticsB.allowHttpError(
      "POST",
      /\/api\/v1\/auth\/logout$/,
      403
    );

    try {
      await loginThroughUi(pageB, {
        email: emailB,
        password: FIXTURE_PASSWORD,
      });
      const rejected = await fetchJsonWithTokenInPage(
        pageB,
        "/api/v1/auth/logout",
        tokenA
      );
      expect(rejected.status).toBe(403);
      expect(rejected.body.error).toBe("Invalid CSRF token");

      const stillAuthenticated = await fetchJsonInPage(
        pageB,
        "/api/v1/auth/me"
      );
      expect(stillAuthenticated.status).toBe(200);
      expect(stillAuthenticated.body.status).toBe("authenticated");
      expect(stillAuthenticated.body.user.email).toBe(emailB);

      const tokenB = await readCsrfToken(pageB);
      expect(typeof tokenB).toBe("string");
      const loggedOut = await fetchJsonWithTokenInPage(
        pageB,
        "/api/v1/auth/logout",
        tokenB
      );
      expect(loggedOut.status).toBe(200);
      expect(loggedOut.body.status).toBe("logged_out");
      const afterLogout = await fetchJsonInPage(pageB, "/api/v1/auth/me");
      expect(afterLogout.status).toBe(401);
    } finally {
      diagnosticsB.assertClean();
      await contextB.close();
    }
  });

  test("idle and absolute session expiry require reauthentication", async ({
    page,
    db,
  }) => {
    const email = uniqueEmail("session-expiry");
    const user = await createUserFixture(db, { email });

    await loginThroughUi(page, { email, password: FIXTURE_PASSWORD });
    await db.query(
      `UPDATE sessions
       SET created_at = now() - interval '2 hours',
           idle_expires_at = now() - interval '90 minutes',
           expires_at = now() - interval '1 hour'
       WHERE user_id = $1`,
      [user.id]
    );

    await page.goto("/account.html");
    await expect(page.locator("#auth-unauthenticated")).toBeVisible();
    await expect(page.locator("#panel-login")).toBeVisible();
    await expect(page.locator("#auth-authenticated")).toBeHidden();
    const idleExpiredMe = await fetchJsonInPage(page, "/api/v1/auth/me");
    expect(idleExpiredMe.status).toBe(401);

    await loginThroughUi(page, { email, password: FIXTURE_PASSWORD });
    await db.query(
      `UPDATE sessions
       SET created_at = now() - interval '2 days',
           idle_expires_at = now() - interval '1 hour',
           expires_at = now() - interval '1 hour'
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [user.id]
    );

    await page.goto("/account.html");
    await expect(page.locator("#auth-unauthenticated")).toBeVisible();
    await expect(page.locator("#panel-login")).toBeVisible();
    await expect(page.locator("#auth-authenticated")).toBeHidden();
    const absoluteExpiredMe = await fetchJsonInPage(page, "/api/v1/auth/me");
    expect(absoluteExpiredMe.status).toBe(401);
  });
});
