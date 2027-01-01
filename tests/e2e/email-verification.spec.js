const { test, expect } = require("./support/fixtures");
const {
  gotoAccount,
  openAccountPanel,
} = require("./support/helpers");
const {
  uniqueEmail,
  createUserFixture,
  createTokenFixture,
} = require("./support/test-db");

test.describe("F. Email verification", () => {
  test("verification panel is reachable, validates email, and returns generic responses", async ({
    page,
    db,
  }) => {
    const email = uniqueEmail("verify-request");
    const user = await createUserFixture(db, { email });

    await gotoAccount(page);
    await openAccountPanel(page, "panel-verify-request");
    await expect(page.locator("#form-verify-request")).toBeVisible();

    await page.locator("#verify-email").fill("bad-email");
    await page.locator('#form-verify-request button[type="submit"]').click();
    await expect(page.locator("#verify-error")).toBeVisible();
    await expect(page.locator("#verify-error")).toHaveText(
      "Enter a valid email address."
    );
    const before = await db.query(
      "SELECT id FROM email_verification_tokens WHERE user_id = $1",
      [user.id]
    );
    expect(before.rowCount).toBe(0);

    await page.locator("#verify-email").fill(email);
    const existingResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/auth/verify-email/request") &&
        response.request().method() === "POST"
    );
    await page.locator('#form-verify-request button[type="submit"]').click();
    const existing = await existingResponse;
    expect(existing.status()).toBe(200);
    expect(await existing.json()).toEqual({
      status: "verification_token_requested",
    });
    await expect(page.locator("#verify-success")).toBeVisible();
    await expect(page.locator("#verify-success")).toHaveText(
      "If an account exists for that address, a verification link will be sent."
    );

    const created = await db.query(
      `SELECT id, used_at
       FROM email_verification_tokens
       WHERE user_id = $1`,
      [user.id]
    );
    expect(created.rowCount).toBe(1);
    expect(created.rows[0].used_at).toBeNull();

    const unknownEmail = uniqueEmail("verify-unknown");
    await page.locator("#verify-email").fill(unknownEmail);
    const unknownResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/auth/verify-email/request") &&
        response.request().method() === "POST"
    );
    await page.locator('#form-verify-request button[type="submit"]').click();
    const unknown = await unknownResponse;
    expect(unknown.status()).toBe(200);
    expect(await unknown.json()).toEqual({
      status: "verification_token_requested",
    });
    await expect(page.locator("#verify-success")).toBeVisible();
    await expect(page.locator("#verify-success")).toHaveText(
      "If an account exists for that address, a verification link will be sent."
    );

    const unknownTokens = await db.query(
      `SELECT t.id
       FROM email_verification_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE u.email = $1`,
      [unknownEmail]
    );
    expect(unknownTokens.rowCount).toBe(0);
  });

  test("invalid and expired verification tokens fail, valid token verifies once, and replay is rejected", async ({
    page,
    db,
    diagnostics,
  }) => {
    diagnostics.allowHttpError(
      "POST",
      /\/api\/v1\/auth\/verify-email\/confirm$/,
      404
    );

    const email = uniqueEmail("verify-confirm");
    const user = await createUserFixture(db, { email, emailVerified: false });
    const validToken = await createTokenFixture(db, {
      table: "email_verification_tokens",
      userId: user.id,
      expired: false,
    });
    const expiredToken = await createTokenFixture(db, {
      table: "email_verification_tokens",
      userId: user.id,
      expired: true,
    });

    await gotoAccount(page);
    await openAccountPanel(page, "panel-verify-confirm");

    await page.locator('#form-verify-confirm button[type="submit"]').click();
    await expect(page.locator("#verify-confirm-error")).toBeVisible();
    await expect(page.locator("#verify-confirm-error")).toHaveText(
      "Verification token is required."
    );

    await page.locator("#verify-token").fill("invalid-verification-token");
    const invalidResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/auth/verify-email/confirm") &&
        response.request().method() === "POST"
    );
    await page.locator('#form-verify-confirm button[type="submit"]').click();
    expect((await invalidResponse).status()).toBe(404);
    await expect(page.locator("#verify-confirm-error")).toBeVisible();
    await expect(page.locator("#verify-confirm-error")).toHaveText(
      "Invalid or expired verification token."
    );

    await page.locator("#verify-token").fill(expiredToken.token);
    const expiredResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/auth/verify-email/confirm") &&
        response.request().method() === "POST"
    );
    await page.locator('#form-verify-confirm button[type="submit"]').click();
    expect((await expiredResponse).status()).toBe(404);
    await expect(page.locator("#verify-confirm-error")).toHaveText(
      "Invalid or expired verification token."
    );

    const beforeVerified = await db.query(
      "SELECT email_verified_at FROM users WHERE id = $1",
      [user.id]
    );
    expect(beforeVerified.rows[0].email_verified_at).toBeNull();

    await page.locator("#verify-token").fill(validToken.token);
    const validResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/auth/verify-email/confirm") &&
        response.request().method() === "POST"
    );
    await page.locator('#form-verify-confirm button[type="submit"]').click();
    expect((await validResponse).status()).toBe(200);
    await expect(page.locator("#verify-confirm-success")).toBeVisible();
    await expect(page.locator("#verify-confirm-success")).toHaveText(
      "Email verified successfully. You can now sign in."
    );
    await expect(page.locator("#verify-token")).toHaveValue("");

    const verified = await db.query(
      "SELECT email_verified_at FROM users WHERE id = $1",
      [user.id]
    );
    expect(verified.rows[0].email_verified_at).not.toBeNull();
    const usedToken = await db.query(
      "SELECT used_at FROM email_verification_tokens WHERE id = $1",
      [validToken.id]
    );
    expect(usedToken.rows[0].used_at).not.toBeNull();
    const audit = await db.query(
      `SELECT id FROM audit_logs
       WHERE action = 'email.verified' AND entity_id = $1`,
      [user.id]
    );
    expect(audit.rowCount).toBe(1);

    await page.locator("#verify-token").fill(validToken.token);
    const replayResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/auth/verify-email/confirm") &&
        response.request().method() === "POST"
    );
    await page.locator('#form-verify-confirm button[type="submit"]').click();
    expect((await replayResponse).status()).toBe(404);
    await expect(page.locator("#verify-confirm-error")).toBeVisible();
    await expect(page.locator("#verify-confirm-error")).toHaveText(
      "Invalid or expired verification token."
    );
  });
});
