const { test, expect } = require("./support/fixtures");
const {
  loginThroughUi,
  fetchJsonInPage,
} = require("./support/helpers");
const {
  uniqueEmail,
  createUserFixture,
  getUserRoles,
  getUserById,
  FIXTURE_PASSWORD,
} = require("./support/test-db");

test.describe("G. Authorization and admin boundaries", () => {
  test("unauthenticated and reader sessions are denied admin pages and APIs", async ({
    page,
    db,
    diagnostics,
  }) => {
    diagnostics.allowHttpError("GET", /\/api\/v1\/admin\/users$/, 401);
    diagnostics.allowHttpError("GET", /\/api\/v1\/admin\//, 403);
    diagnostics.allowHttpError("PATCH", /\/api\/v1\/admin\//, 403);
    diagnostics.allowHttpError("PUT", /\/api\/v1\/admin\//, 403);

    const email = uniqueEmail("reader-denied");
    const reader = await createUserFixture(db, {
      email,
      roles: ["reader"],
    });

    await page.goto("/");
    const anonymousAdmin = await fetchJsonInPage(
      page,
      "/api/v1/admin/users"
    );
    expect(anonymousAdmin.status).toBe(401);

    // There is no admin HTML page; direct access must not expose any admin UI.
    const adminPage = await page.request.get("/admin.html");
    expect(adminPage.status()).toBe(404);

    await loginThroughUi(page, { email, password: FIXTURE_PASSWORD });

    for (const path of [
      "/api/v1/admin/users",
      "/api/v1/admin/audit-logs",
      "/api/v1/admin/dashboard/summary",
      "/api/v1/admin/audit/export",
    ]) {
      const result = await fetchJsonInPage(page, path);
      expect(result.status, `GET ${path}`).toBe(403);
      expect(result.body.error).toBe("Forbidden");
    }

    const statusAttempt = await fetchJsonInPage(
      page,
      `/api/v1/admin/users/${reader.id}/status`,
      {
        method: "PATCH",
        csrf: true,
        body: { status: "disabled" },
      }
    );
    expect(statusAttempt.status).toBe(403);
    expect(statusAttempt.body.error).toBe("Forbidden");

    const roleAttempt = await fetchJsonInPage(
      page,
      `/api/v1/admin/users/${reader.id}/roles`,
      {
        method: "PUT",
        csrf: true,
        body: { roles: ["administrator"] },
      }
    );
    expect(roleAttempt.status).toBe(403);
    expect(roleAttempt.body.error).toBe("Forbidden");

    const unchangedUser = await getUserById(db, reader.id);
    expect(unchangedUser.account_status).toBe("active");
    expect(await getUserRoles(db, reader.id)).toEqual(["reader"]);
  });

  test("client-side role claims and storage tampering do not grant privileges", async ({
    page,
    db,
    diagnostics,
  }) => {
    diagnostics.allowHttpError("GET", /\/api\/v1\/admin\/users$/, 403);
    const email = uniqueEmail("client-tamper");
    const reader = await createUserFixture(db, {
      email,
      roles: ["reader"],
    });
    await loginThroughUi(page, { email, password: FIXTURE_PASSWORD });

    await page.evaluate(() => {
      localStorage.setItem("roles", JSON.stringify(["administrator"]));
      localStorage.setItem("zunari_role", "administrator");
      sessionStorage.setItem("roles", JSON.stringify(["administrator"]));
      window.clientClaimedRole = "administrator";
      document.documentElement.dataset.role = "administrator";
    });

    await page.goto("/account.html");
    await expect(page.locator("#profile-email")).toHaveText(email);
    await expect(page.locator("#profile-role")).toHaveText("reader");
    await expect(page.locator("#profile-status")).toHaveText("active");

    const spoofed = await fetchJsonInPage(page, "/api/v1/admin/users", {
      headers: {
        "x-roles": "administrator",
        "x-user-roles": "administrator",
        "x-role": "administrator",
      },
    });
    expect(spoofed.status).toBe(403);
    expect(spoofed.body.error).toBe("Forbidden");
    expect(await getUserRoles(db, reader.id)).toEqual(["reader"]);
  });

  test("controlled administrator fixture can use admin APIs and change roles with audit logging", async ({
    page,
    db,
  }) => {
    const adminEmail = uniqueEmail("admin-fixture");
    const targetEmail = uniqueEmail("target-reader");
    const admin = await createUserFixture(db, {
      email: adminEmail,
      roles: ["administrator"],
    });
    const target = await createUserFixture(db, {
      email: targetEmail,
      roles: ["reader"],
    });

    await loginThroughUi(page, {
      email: adminEmail,
      password: FIXTURE_PASSWORD,
    });

    const users = await fetchJsonInPage(page, "/api/v1/admin/users");
    expect(users.status).toBe(200);
    expect(Array.isArray(users.body.users)).toBe(true);
    const listedTarget = users.body.users.find(
      (entry) => entry.email === targetEmail
    );
    expect(listedTarget).toBeTruthy();
    expect(listedTarget.roles).toEqual(["reader"]);
    expect(listedTarget).not.toHaveProperty("password_hash");

    const auditLogs = await fetchJsonInPage(page, "/api/v1/admin/audit-logs");
    expect(auditLogs.status).toBe(200);
    expect(Array.isArray(auditLogs.body.logs)).toBe(true);

    const summary = await fetchJsonInPage(
      page,
      "/api/v1/admin/dashboard/summary"
    );
    expect(summary.status).toBe(200);

    const roleUpdate = await fetchJsonInPage(
      page,
      `/api/v1/admin/users/${target.id}/roles`,
      {
        method: "PUT",
        csrf: true,
        body: { roles: ["editor"] },
      }
    );
    expect(roleUpdate.status).toBe(200);
    expect(roleUpdate.body.status).toBe("updated");
    expect(await getUserRoles(db, target.id)).toEqual(["editor"]);

    const audit = await db.query(
      `SELECT action, metadata
       FROM audit_logs
       WHERE entity_id = $1 AND action = 'role.changed'`,
      [target.id]
    );
    expect(audit.rowCount).toBe(1);
    expect(audit.rows[0].metadata.previousRoles).toEqual(["reader"]);
    expect(audit.rows[0].metadata.newRoles).toEqual(["editor"]);

    const adminRoles = await getUserRoles(db, admin.id);
    expect(adminRoles).toEqual(["administrator"]);
  });
});
