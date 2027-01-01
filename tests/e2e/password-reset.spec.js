const { test, expect } = require("./support/fixtures");
const {
  gotoAccount,
  openAccountPanel,
  loginExpectingFailure,
  loginThroughUi,
} = require("./support/helpers");
const {
  uniqueEmail,
  createUserFixture,
  createTokenFixture,
  FIXTURE_PASSWORD,
} = require("./support/test-db");
const { verifyPassword } = require("../../src/utils/password");

test.describe("E. Password reset", () => {
  test("reset panel is reachable, validates email, and gives a generic no-enumeration response", async ({
    page,
    db,
  }) => {
    const email = uniqueEmail("reset-request");
    const user = await createUserFixture(db, { email });

    await gotoAccount(page);
    await openAccountPanel(page, "panel-reset-request");
    await expect(page.locator("#form-reset-request")).toBeVisible();

    await page.locator("#reset-email").fill("not-an-email");
    await page.locator('#form-reset-request button[type="submit"]').click();
    await expect(page.locator("#reset-error")).toBeVisible();
    await expect(page.locator("#reset-error")).toHaveText(
      "Enter a valid email address."
    );
    const beforeRequests = await db.query(
      "SELECT id FROM password_reset_tokens WHERE user_id = $1",
      [user.id]
    );
    expect(beforeRequests.rowCount).toBe(0);

    await page.locator("#reset-email").fill(email);
    const existingResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/auth/password-reset/request") &&
        response.request().method() === "POST"
    );
    await page.locator('#form-reset-request button[type="submit"]').click();
    const existing = await existingResponse;
    expect(existing.status()).toBe(200);
    const existingBody = await existing.json();
    expect(existingBody).toEqual({ status: "reset_token_requested" });
    await expect(page.locator("#reset-success")).toBeVisible();
    await expect(page.locator("#reset-success")).toHaveText(
      "If an account exists for that address, a reset link will be sent."
    );

    const created = await db.query(
      `SELECT id, used_at, token_hash
       FROM password_reset_tokens
       WHERE user_id = $1`,
      [user.id]
    );
    expect(created.rowCount).toBe(1);
    expect(created.rows[0].used_at).toBeNull();

    const unknownEmail = uniqueEmail("reset-unknown");
    await page.locator("#reset-email").fill(unknownEmail);
    const unknownResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/auth/password-reset/request") &&
        response.request().method() === "POST"
    );
    await page.locator('#form-reset-request button[type="submit"]').click();
    const unknown = await unknownResponse;
    expect(unknown.status()).toBe(200);
    const unknownBody = await unknown.json();
    expect(unknownBody).toEqual({ status: "reset_token_requested" });
    await expect(page.locator("#reset-success")).toBeVisible();
    await expect(page.locator("#reset-success")).toHaveText(
      "If an account exists for that address, a reset link will be sent."
    );

    const tokensForUnknown = await db.query(
      `SELECT t.id
       FROM password_reset_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE u.email = $1`,
      [unknownEmail]
    );
    expect(tokensForUnknown.rowCount).toBe(0);
  });

  test("invalid and expired tokens are rejected, valid token updates password, is single-use, and old password fails", async ({
    page,
    db,
    diagnostics,
  }) => {
    diagnostics.allowHttpError(
      "POST",
      /\/api\/v1\/auth\/password-reset\/confirm$/,
      404
    );
    diagnostics.allowHttpError("POST", /\/api\/v1\/auth\/login$/, 401);

    const email = uniqueEmail("reset-confirm");
    const user = await createUserFixture(db, { email });
    const validToken = await createTokenFixture(db, {
      table: "password_reset_tokens",
      userId: user.id,
      expired: false,
    });
    const expiredToken = await createTokenFixture(db, {
      table: "password_reset_tokens",
      userId: user.id,
      expired: true,
    });

    const originalHash = (
      await db.query("SELECT password_hash FROM users WHERE id = $1", [user.id])
    ).rows[0].password_hash;
    const newPassword = "Reset-New-Pass9!aA";

    await gotoAccount(page);
    await openAccountPanel(page, "panel-reset-confirm");

    await page.locator('#form-reset-confirm button[type="submit"]').click();
    await expect(page.locator("#reset-confirm-error")).toBeVisible();
    await expect(page.locator("#reset-confirm-error")).toHaveText(
      "Reset token is required."
    );

    await page.locator("#reset-token").fill("invalid-reset-token-value");
    await page.locator("#reset-new-password").fill("too-short");
    await page.locator('#form-reset-confirm button[type="submit"]').click();
    await expect(page.locator("#reset-confirm-error")).toBeVisible();
    await expect(page.locator("#reset-confirm-error")).toHaveText(
      "Password must be at least 12 characters."
    );

    await page.locator("#reset-new-password").fill(newPassword);
    const invalidResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/auth/password-reset/confirm") &&
        response.request().method() === "POST"
    );
    await page.locator('#form-reset-confirm button[type="submit"]').click();
    expect((await invalidResponse).status()).toBe(404);
    await expect(page.locator("#reset-confirm-error")).toBeVisible();
    await expect(page.locator("#reset-confirm-error")).toHaveText(
      "Invalid or expired reset token. Please request a new one."
    );

    await page.locator("#reset-token").fill(expiredToken.token);
    const expiredResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/auth/password-reset/confirm") &&
        response.request().method() === "POST"
    );
    await page.locator('#form-reset-confirm button[type="submit"]').click();
    expect((await expiredResponse).status()).toBe(404);
    await expect(page.locator("#reset-confirm-error")).toHaveText(
      "Invalid or expired reset token. Please request a new one."
    );

    const unchangedHash = (
      await db.query("SELECT password_hash FROM users WHERE id = $1", [user.id])
    ).rows[0].password_hash;
    expect(unchangedHash).toBe(originalHash);
    expect(verifyPassword(FIXTURE_PASSWORD, unchangedHash)).toBe(true);
    expect(verifyPassword(newPassword, unchangedHash)).toBe(false);

    await page.locator("#reset-token").fill(validToken.token);
    await page.locator("#reset-new-password").fill(newPassword);
    const validResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/auth/password-reset/confirm") &&
        response.request().method() === "POST"
    );
    await page.locator('#form-reset-confirm button[type="submit"]').click();
    expect((await validResponse).status()).toBe(200);
    await expect(page.locator("#reset-confirm-success")).toBeVisible();
    await expect(page.locator("#reset-confirm-success")).toHaveText(
      "Password reset successful. You can now sign in."
    );
    await expect(page.locator("#reset-token")).toHaveValue("");
    await expect(page.locator("#reset-new-password")).toHaveValue("");

    const tokenRow = await db.query(
      "SELECT used_at FROM password_reset_tokens WHERE id = $1",
      [validToken.id]
    );
    expect(tokenRow.rows[0].used_at).not.toBeNull();
    const updatedHash = (
      await db.query("SELECT password_hash FROM users WHERE id = $1", [user.id])
    ).rows[0].password_hash;
    expect(updatedHash === originalHash).toBe(false);
    expect(verifyPassword(FIXTURE_PASSWORD, updatedHash)).toBe(false);
    expect(verifyPassword(newPassword, updatedHash)).toBe(true);

    // Replaying the consumed token must fail.
    await page.locator("#reset-token").fill(validToken.token);
    await page.locator("#reset-new-password").fill(newPassword);
    const replayResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/auth/password-reset/confirm") &&
        response.request().method() === "POST"
    );
    await page.locator('#form-reset-confirm button[type="submit"]').click();
    expect((await replayResponse).status()).toBe(404);
    await expect(page.locator("#reset-confirm-error")).toHaveText(
      "Invalid or expired reset token. Please request a new one."
    );

    await openAccountPanel(page, "panel-login");
    await loginExpectingFailure(page, {
      email,
      password: FIXTURE_PASSWORD,
    });
    await page.locator("#login-password").fill(newPassword);
    await Promise.all([
      page.waitForURL(/\/index\.html$/),
      page.locator('#form-login button[type="submit"]').click(),
    ]);
    await expect(page.locator(".header-account")).toHaveText("Profile");

    await page.goto("/account.html");
    await expect(page.locator("#profile-email")).toHaveText(email);
  });
});
