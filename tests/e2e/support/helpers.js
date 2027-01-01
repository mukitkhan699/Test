const { expect } = require("playwright/test");

async function gotoAccount(page) {
  await page.goto("/account.html");
  await expect(page.locator("#panel-login")).toBeVisible();
}

async function waitForAuthenticationCheck(page) {
  await expect(page.locator(".header-account")).toBeVisible();
}

async function loginThroughUi(page, { email, password }) {
  await gotoAccount(page);
  await page.locator("#login-email").fill(email);
  await page.locator("#login-password").fill(password);
  await Promise.all([
    page.waitForURL(/\/index\.html$/),
    page.locator('#form-login button[type="submit"]').click(),
  ]);
  await waitForAuthenticationCheck(page);
  await expect(page.locator(".header-account")).toHaveText("Profile");
  await expect(page.locator(".header-account")).toHaveAttribute(
    "href",
    "account.html"
  );
  await expect(page.locator(".header-register")).toBeHidden();
}

async function loginExpectingFailure(page, { email, password }) {
  await gotoAccount(page);
  await page.locator("#login-email").fill(email);
  await page.locator("#login-password").fill(password);
  await page.locator('#form-login button[type="submit"]').click();
  await expect(page.locator("#login-error")).toBeVisible();
  await expect(page.locator("#login-error")).toHaveText(
    "Email or password is incorrect."
  );
  await expect(page.locator("#auth-unauthenticated")).toBeVisible();
  await expect(page.locator("#auth-authenticated")).toBeHidden();
  await expect(page.locator('#form-login button[type="submit"]')).toBeEnabled();
  await expect(page.locator('#form-login button[type="submit"]')).toHaveText(
    "Sign in"
  );
}

async function registerThroughUi(page, {
  email,
  displayName = "E2E Reader",
  password,
}) {
  await page.goto("/account.html");
  await expect(page.locator("#panel-login")).toBeVisible();
  await page.locator('.auth-tab[data-tab="register"]').click();
  await expect(page.locator("#panel-register")).toBeVisible();
  await page.locator("#register-email").fill(email);
  await page.locator("#register-displayName").fill(displayName);
  await page.locator("#register-password").fill(password);
  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/v1/auth/register") &&
      response.request().method() === "POST"
  );
  await page.locator('#form-register button[type="submit"]').click();
  const response = await responsePromise;
  await expect(page.locator("#login-success")).toBeVisible();
  await expect(page.locator("#panel-login")).toBeVisible();
  return response;
}

async function openAccountPanel(page, panelId) {
  if (panelId === "panel-register") {
    await page.locator('.auth-tab[data-tab="register"]').click();
  } else if (panelId === "panel-login") {
    const loginLink = page.locator(
      '.panel-link[data-panel="panel-login"]:visible'
    );
    if (await loginLink.count()) {
      await loginLink.first().click();
    } else {
      await page.locator('.tab-link[data-tab="login"]').click();
    }
  } else {
    const directLink = page.locator(
      `[data-panel="${panelId}"]:visible`
    );
    if (await directLink.count()) {
      await directLink.first().click();
    } else {
      const loginPanelLink = page.locator(
        '[data-panel="panel-reset-request"]:visible'
      );
      if (panelId === "panel-reset-confirm") {
        if (!(await page.locator("#panel-reset-request").isVisible())) {
          await loginPanelLink.first().click();
        }
        await page
          .locator('[data-panel="panel-reset-confirm"]:visible')
          .first()
          .click();
      } else if (panelId === "panel-verify-confirm") {
        if (!(await page.locator("#panel-verify-request").isVisible())) {
          await page
            .locator('[data-panel="panel-verify-request"]:visible')
            .first()
            .click();
        }
        await page
          .locator('[data-panel="panel-verify-confirm"]:visible')
          .first()
          .click();
      } else if (panelId === "panel-verify-request") {
        const fromProfile = page.locator(
          '#auth-profile [data-panel="panel-verify-request"]'
        );
        if (await fromProfile.isVisible()) {
          await fromProfile.click();
        } else {
          await page
            .locator('[data-panel="panel-verify-request"]:visible')
            .first()
            .click();
        }
      } else {
        await directLink.first().click();
      }
    }
  }
  await expect(page.locator(`#${panelId}`)).toBeVisible();
}

async function readCsrfToken(page) {
  return page.evaluate(async () => {
    if (!window.zunariAuth) return null;
    return window.zunariAuth.getCsrfToken();
  });
}

async function fetchJsonInPage(page, path, options = {}) {
  return page.evaluate(
    async ({ path: targetPath, options: requestOptions }) => {
      const headers = {
        "Content-Type": "application/json",
        ...(requestOptions.headers || {}),
      };
      if (requestOptions.csrf) {
        const token = await window.zunariAuth.getCsrfToken();
        if (token) headers["x-csrf-token"] = token;
      }
      const init = {
        method: requestOptions.method || "GET",
        headers,
        credentials: "same-origin",
      };
      if (requestOptions.body !== undefined) {
        init.body = JSON.stringify(requestOptions.body);
      }
      const response = await fetch(targetPath, init);
      let body = null;
      try {
        body = await response.json();
      } catch (_error) {
        body = null;
      }
      return { status: response.status, body };
    },
    { path, options }
  );
}

async function fetchJsonWithTokenInPage(page, path, token, options = {}) {
  return page.evaluate(
    async ({ path: targetPath, csrfToken, options: requestOptions }) => {
      const response = await fetch(targetPath, {
        method: requestOptions.method || "POST",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        credentials: "same-origin",
        body:
          requestOptions.body === undefined
            ? undefined
            : JSON.stringify(requestOptions.body),
      });
      let body = null;
      try {
        body = await response.json();
      } catch (_error) {
        body = null;
      }
      return { status: response.status, body };
    },
    { path, csrfToken: token, options }
  );
}

function findCookie(cookies, name) {
  return cookies.find((cookie) => cookie.name === name) || null;
}

module.exports = {
  gotoAccount,
  waitForAuthenticationCheck,
  loginThroughUi,
  loginExpectingFailure,
  registerThroughUi,
  openAccountPanel,
  readCsrfToken,
  fetchJsonInPage,
  fetchJsonWithTokenInPage,
  findCookie,
};
