const { test, expect } = require("./support/fixtures");
const {
  gotoAccount,
  registerThroughUi,
  fetchJsonInPage,
} = require("./support/helpers");
const {
  uniqueEmail,
  createUserFixture,
  getUserRoles,
  getUserById,
  FIXTURE_PASSWORD,
} = require("./support/test-db");

test.describe("B. Registration", () => {
  test("registration form validates missing fields, invalid email and weak password", async ({
    page,
    diagnostics,
  }) => {
    let registerRequests = 0;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().endsWith("/api/v1/auth/register")
      ) {
        registerRequests += 1;
      }
    });

    await gotoAccount(page);
    await page.locator('.auth-tab[data-tab="register"]').click();
    await expect(page.locator("#panel-register")).toBeVisible();

    // Empty required fields are blocked natively by the browser.
    await expect
      .poll(() =>
        page
          .locator("#form-register")
          .evaluate((form) => form.checkValidity())
      )
      .toBe(false);
    await page.locator('#form-register button[type="submit"]').click();
    await expect(page).toHaveURL(/\/account\.html$/);
    await expect(page.locator("#panel-register")).toBeVisible();
    expect(registerRequests).toBe(0);

    // "reader@localhost" is accepted by the browser's email input but rejected
    // by the application's stricter email validation.
    await page.locator("#register-email").fill("reader@localhost");
    await page.locator("#register-displayName").fill("Local Reader");
    await page.locator("#register-password").fill("weak-password");
    await page.locator('#form-register button[type="submit"]').click();
    await expect(page.locator("#register-error")).toBeVisible();
    await expect(page.locator("#register-error")).toHaveText(
      "Enter a valid email address."
    );
    expect(registerRequests).toBe(0);

    const email = uniqueEmail("weak-password");
    await page.locator("#register-email").fill(email);
    await page.locator("#register-password").fill("too-short");
    await page.locator('#form-register button[type="submit"]').click();
    await expect(page.locator("#register-error")).toBeVisible();
    await expect(page.locator("#register-error")).toHaveText(
      "Password must be at least 12 characters."
    );
    expect(registerRequests).toBe(0);
    expect(diagnostics.pageErrors).toEqual([]);
  });

  test("valid registration creates an active reader account and moves to login", async ({
    page,
    db,
  }) => {
    const email = uniqueEmail("valid-register");
    const displayName = "Valid Reader";

    const response = await registerThroughUi(page, {
      email,
      displayName,
      password: FIXTURE_PASSWORD,
    });
    expect(response.status()).toBe(201);
    const body = await response.json();
    expect(body.status).toBe("registered");
    expect(body.user.email).toBe(email);
    expect(body.user.roles).toEqual(["reader"]);
    expect(body.user).not.toHaveProperty("password");
    expect(body.user).not.toHaveProperty("passwordHash");

    await expect(page.locator("#login-email")).toHaveValue(email);
    await expect(page.locator("#login-success")).toHaveText(
      "Account created. Please sign in."
    );

    const rows = await db.query(
      `SELECT u.id, u.account_status, u.password_hash, u.email_verified_at
       FROM users u
       WHERE u.email = $1`,
      [email]
    );
    expect(rows.rowCount).toBe(1);
    const user = rows.rows[0];
    expect(user.account_status).toBe("active");
    expect(user.email_verified_at).toBeNull();
    expect(user.password_hash.startsWith("$argon2id$v=19$")).toBe(true);
    expect(user.password_hash.includes(FIXTURE_PASSWORD)).toBe(false);
    expect(await getUserRoles(db, user.id)).toEqual(["reader"]);
  });

  test("duplicate registration, backend validation and privileged role input are safely rejected or ignored", async ({
    page,
    db,
    diagnostics,
  }) => {
    diagnostics.allowHttpError(
      "POST",
      /\/api\/v1\/auth\/register$/,
      409
    );
    diagnostics.allowHttpError(
      "POST",
      /\/api\/v1\/auth\/register$/,
      400
    );

    const existingEmail = uniqueEmail("duplicate");
    const existing = await createUserFixture(db, {
      email: existingEmail,
      displayName: "Existing Reader",
    });

    await gotoAccount(page);
    await page.locator('.auth-tab[data-tab="register"]').click();
    await page.locator("#register-email").fill(existingEmail);
    await page.locator("#register-displayName").fill("Duplicate Reader");
    await page.locator("#register-password").fill(FIXTURE_PASSWORD);
    const duplicateResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/auth/register") &&
        response.request().method() === "POST"
    );
    await page.locator('#form-register button[type="submit"]').click();
    expect((await duplicateResponse).status()).toBe(409);
    await expect(page.locator("#register-error")).toBeVisible();
    await expect(page.locator("#register-error")).toHaveText(
      "An account with this email already exists."
    );
    await expect(page.locator("#panel-register")).toBeVisible();

    const duplicateRows = await db.query(
      "SELECT id FROM users WHERE email = $1",
      [existingEmail]
    );
    expect(duplicateRows.rowCount).toBe(1);
    expect(duplicateRows.rows[0].id).toBe(existing.id);

    const privilegedEmail = uniqueEmail("privileged-input");
    const privileged = await fetchJsonInPage(page, "/api/v1/auth/register", {
      method: "POST",
      body: {
        email: privilegedEmail,
        displayName: "Privileged Input",
        password: FIXTURE_PASSWORD,
        roles: ["administrator", "editor"],
        accountStatus: "disabled",
        emailVerified: true,
      },
    });
    expect(privileged.status).toBe(201);
    expect(privileged.body.status).toBe("registered");
    expect(privileged.body.user.roles).toEqual(["reader"]);

    const privilegedUser = await getUserById(db, privileged.body.user.id);
    expect(privilegedUser.account_status).toBe("active");
    expect(privilegedUser.email_verified_at).toBeNull();
    expect(await getUserRoles(db, privileged.body.user.id)).toEqual(["reader"]);

    const invalidEmail = await fetchJsonInPage(page, "/api/v1/auth/register", {
      method: "POST",
      body: {
        email: "not-an-email",
        displayName: "Invalid Email",
        password: FIXTURE_PASSWORD,
      },
    });
    expect(invalidEmail.status).toBe(400);
    expect(invalidEmail.body.error).toBe("Invalid email address");

    const weakPassword = await fetchJsonInPage(page, "/api/v1/auth/register", {
      method: "POST",
      body: {
        email: uniqueEmail("backend-weak"),
        displayName: "Weak Password",
        password: "weak",
      },
    });
    expect(weakPassword.status).toBe(400);
    expect(weakPassword.body.error).toMatch(/Password must/);

    const missingFields = await fetchJsonInPage(page, "/api/v1/auth/register", {
      method: "POST",
      body: {},
    });
    expect(missingFields.status).toBe(400);
  });
});
