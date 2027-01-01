// ZUNARI Knowledge Hub — Deterministic frontend authentication regression tests
//
// Runs the actual auth.js module and script.js in a small fake DOM/VM harness.
// No browser or external dependencies are required; fetch is mocked.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");

const rootDir = path.resolve(__dirname, "../..");
const authSource = fs.readFileSync(path.join(rootDir, "auth.js"), "utf8");
const scriptSource = fs.readFileSync(path.join(rootDir, "script.js"), "utf8");
const accountHtml = fs.readFileSync(path.join(rootDir, "account.html"), "utf8");

const PUBLIC_PAGES = [
  "index.html",
  "blog.html",
  "about.html",
  "resources.html",
  "stories.html",
  "gallery.html",
  "pdf-library.html",
  "authors/md-abdul-mukit-khan.html",
  "Blogs/The Future of Gadgets: Top 5 Must-Have Tech Innovations in 2025.html",
];

class FakeClassList {
  constructor(initial = []) {
    this.values = new Set(initial);
  }
  add(...names) {
    for (const name of names) this.values.add(name);
  }
  remove(...names) {
    for (const name of names) this.values.delete(name);
  }
  contains(name) {
    return this.values.has(name);
  }
  toggle(name, force) {
    if (force === true) {
      this.values.add(name);
      return true;
    }
    if (force === false) {
      this.values.delete(name);
      return false;
    }
    if (this.values.has(name)) {
      this.values.delete(name);
      return false;
    }
    this.values.add(name);
    return true;
  }
  replace(from, to) {
    if (this.values.has(from)) {
      this.values.delete(from);
      this.values.add(to);
      return true;
    }
    return false;
  }
}

class FakeElement {
  constructor(tagName, options = {}) {
    this.tagName = tagName.toUpperCase();
    this.id = options.id || "";
    this.hidden = Boolean(options.hidden);
    this.textContent = options.textContent || "";
    this.value = options.value !== undefined ? options.value : "";
    this.disabled = false;
    this.href = options.href;
    this.type = options.type;
    this.dataset = { ...(options.dataset || {}) };
    this.attributes = new Map();
    this.classList = new FakeClassList(options.classes || []);
    this.children = [];
    this.listeners = new Map();
    this.submitButton = options.submitButton || null;
    this.ownerDocument = null;
  }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === "id") this.id = String(value);
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  appendChild(child) {
    this.children.push(child);
    if (this.ownerDocument) {
      child.ownerDocument = this.ownerDocument;
      if (child.id) this.ownerDocument.elements.set(child.id, child);
    }
    return child;
  }
  querySelector(selector) {
    if (selector === 'button[type="submit"]') {
      if (this.submitButton) return this.submitButton;
      return this.children.find(
        (child) => child.tagName === "BUTTON" && child.type === "submit"
      ) || null;
    }
    return null;
  }
  focus() {}
  dispatch(type, extra = {}) {
    const event = {
      type,
      target: extra.target || this,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...extra,
    };
    const handlers = this.listeners.get(type) || [];
    for (const handler of handlers) {
      // Browser event dispatch does not await async listeners.
      Promise.resolve(handler(event)).catch(() => {});
    }
    return event;
  }
}

class FakeDocument {
  constructor() {
    this.elements = new Map();
    this.listeners = new Map();
    this.allElements = [];
  }
  addElement(element) {
    element.ownerDocument = this;
    if (element.id) this.elements.set(element.id, element);
    this.allElements.push(element);
    return element;
  }
  createElement(tagName) {
    const element = new FakeElement(tagName);
    element.ownerDocument = this;
    return element;
  }
  getElementById(id) {
    return this.elements.get(id) || null;
  }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }
  fireDomContentLoaded() {
    for (const listener of this.listeners.get("DOMContentLoaded") || []) {
      listener({ type: "DOMContentLoaded" });
    }
  }
  querySelector(selector) {
    if (selector === ".brand") {
      return this.allElements.find((el) => el.classList.contains("brand")) || null;
    }
    if (selector === ".header-account") {
      return this.allElements.find((el) => el.classList.contains("header-account")) || null;
    }
    if (selector === ".header-register") {
      return this.allElements.find((el) => el.classList.contains("header-register")) || null;
    }
    if (selector === "#search-panel") return this.getElementById("search-panel");
    if (selector === "#site-search") return this.getElementById("site-search");
    if (selector === "#empty-state") return this.getElementById("empty-state");
    if (selector === ".menu-toggle") return this.getElementById("menu-toggle");
    if (selector === ".primary-nav") return this.getElementById("primary-nav");
    if (selector === ".search-toggle") return this.getElementById("search-toggle");
    if (selector === ".search-form") return null;
    if (selector === ".search-close") return null;
    if (selector === "#latest") return this.getElementById("latest");
    if (selector === "#pdf-preview") return null;
    if (selector === "#pdf-frame") return null;
    if (selector === "#pdf-preview-title") return null;
    const tabMatch = selector.match(/^\[data-tab="([^"]+)"\]$/);
    if (tabMatch) {
      return this.allElements.find((el) => el.dataset.tab === tabMatch[1]) || null;
    }
    return null;
  }
  querySelectorAll(selector) {
    if (selector === ".searchable") return [];
    if (selector === "[data-filter]") return [];
    if (selector === "[data-current-year]") return [];
    if (selector === "[data-pdf-preview]") return [];
    if (selector === ".newsletter-form") return [];
    if (selector === ".auth-panel") {
      return this.allElements.filter((el) => el.classList.contains("auth-panel"));
    }
    if (selector === ".auth-tab") {
      return this.allElements.filter((el) => el.classList.contains("auth-tab"));
    }
    if (selector === ".tab-link") {
      return this.allElements.filter((el) => el.classList.contains("tab-link"));
    }
    if (selector === ".panel-link, [data-panel]") {
      return this.allElements.filter(
        (el) => el.classList.contains("panel-link") || el.dataset.panel !== undefined
      );
    }
    return [];
  }
}

function makeButton(text, options = {}) {
  return new FakeElement("button", {
    type: "submit",
    textContent: text,
    ...options,
  });
}

function buildPageDocument({ authPage = true } = {}) {
  const doc = new FakeDocument();
  const brand = doc.addElement(
    new FakeElement("a", { classes: ["brand"], href: authPage ? "index.html" : "index.html" })
  );
  brand.setAttribute("href", authPage ? "index.html" : "index.html");

  const headerAccount = doc.addElement(
    new FakeElement("a", {
      classes: ["button", "button-outline", "header-account"],
      textContent: "Sign in",
    })
  );
  headerAccount.setAttribute("href", authPage ? "account.html" : "account.html");
  const headerRegister = doc.addElement(
    new FakeElement("a", {
      classes: ["button", "button-gold", "header-register"],
      textContent: "Register",
    })
  );
  headerRegister.setAttribute("href", "account.html#register");

  doc.addElement(new FakeElement("button", { id: "menu-toggle", classes: ["menu-toggle"] }));
  doc.addElement(new FakeElement("nav", { id: "primary-nav", classes: ["primary-nav"] }));
  doc.addElement(new FakeElement("button", { id: "search-toggle", classes: ["search-toggle"] }));
  doc.addElement(new FakeElement("div", { id: "search-panel", hidden: true }));
  doc.addElement(new FakeElement("input", { id: "site-search" }));

  if (!authPage) return doc;

  doc.addElement(new FakeElement("div", { id: "auth-unauthenticated", hidden: false }));
  doc.addElement(new FakeElement("section", { id: "auth-authenticated", hidden: true }));
  doc.addElement(new FakeElement("div", { id: "auth-nav", classes: ["auth-nav"] }));

  const panelIds = [
    "panel-login",
    "panel-register",
    "panel-reset-request",
    "panel-reset-confirm",
    "panel-verify-request",
    "panel-verify-confirm",
  ];
  for (const panelId of panelIds) {
    doc.addElement(
      new FakeElement("section", {
        id: panelId,
        classes: ["auth-panel"],
        hidden: panelId !== "panel-login",
      })
    );
  }
  doc.addElement(new FakeElement("button", { classes: ["auth-tab", "is-active"], dataset: { tab: "login" }, textContent: "Sign in" }));
  doc.addElement(new FakeElement("button", { classes: ["auth-tab"], dataset: { tab: "register" }, textContent: "Register" }));
  doc.addElement(new FakeElement("button", { classes: ["tab-link"], dataset: { tab: "register" }, textContent: "Create an account" }));
  doc.addElement(new FakeElement("button", { classes: ["tab-link"], dataset: { tab: "login" }, textContent: "Sign in" }));

  const panelLinks = [
    ["panel-reset-request", "Forgot your password?"],
    ["panel-verify-request", "Verify your email"],
    ["panel-reset-confirm", "I have a reset token"],
    ["panel-verify-confirm", "I have a verification token"],
    ["panel-login", "Back to sign in"],
  ];
  for (const [panel, text] of panelLinks) {
    doc.addElement(
      new FakeElement("button", {
        classes: ["panel-link"],
        dataset: { panel },
        textContent: text,
      })
    );
  }

  const loginForm = doc.addElement(new FakeElement("form", { id: "form-login" }));
  loginForm.submitButton = makeButton("Sign in");
  const registerForm = doc.addElement(new FakeElement("form", { id: "form-register" }));
  registerForm.submitButton = makeButton("Create account");
  const resetRequestForm = doc.addElement(new FakeElement("form", { id: "form-reset-request" }));
  resetRequestForm.submitButton = makeButton("Request reset link");
  const resetConfirmForm = doc.addElement(new FakeElement("form", { id: "form-reset-confirm" }));
  resetConfirmForm.submitButton = makeButton("Reset password");
  const verifyRequestForm = doc.addElement(new FakeElement("form", { id: "form-verify-request" }));
  verifyRequestForm.submitButton = makeButton("Send verification link");
  const verifyConfirmForm = doc.addElement(new FakeElement("form", { id: "form-verify-confirm" }));
  verifyConfirmForm.submitButton = makeButton("Verify email");

  for (const id of [
    "login-email",
    "login-password",
    "login-error",
    "login-success",
    "register-email",
    "register-displayName",
    "register-password",
    "register-error",
    "register-success",
    "profile-email",
    "profile-role",
    "profile-status",
    "logout-error",
    "reset-email",
    "reset-error",
    "reset-success",
    "reset-token",
    "reset-new-password",
    "reset-confirm-error",
    "reset-confirm-success",
    "verify-email",
    "verify-error",
    "verify-success",
    "verify-token",
    "verify-confirm-error",
    "verify-confirm-success",
  ]) {
    const hidden = id.endsWith("-error") || id.endsWith("-success");
    doc.addElement(
      new FakeElement("p", {
        id,
        hidden,
        textContent: id.startsWith("profile-") ? "—" : "",
      })
    );
  }
  doc.addElement(new FakeElement("button", { id: "btn-logout", type: "button", textContent: "Sign out" }));
  return doc;
}

function loadScript(doc, auth, locationOverrides = {}) {
  const location = {
    search: "",
    href: "http://localhost/account.html",
    hash: "",
    ...locationOverrides,
  };
  const windowListeners = new Map();
  const window = {
    location,
    zunariAuth: auth,
    addEventListener(type, listener) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(listener);
    },
    dispatchEvent(event) {
      for (const listener of windowListeners.get(event.type) || []) {
        listener(event);
      }
    },
  };
  const context = {
    window,
    document: doc,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    HTMLAnchorElement: class {},
    HTMLDialogElement: class {},
    HTMLElement: class {},
    HTMLIFrameElement: class {},
  };
  vm.runInNewContext(scriptSource, context, { filename: "script.js" });
  doc.fireDomContentLoaded();
  return { window };
}

async function flush(times = 4) {
  for (let i = 0; i < times; i++) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
}

function makeAuth(overrides = {}) {
  const calls = [];
  const defaults = {
    unwrapUser(response) {
      return response && response.user ? response.user : null;
    },
    async me() {
      calls.push({ method: "me" });
      throw Object.assign(new Error("Authentication required"), { status: 401 });
    },
    async login(input) {
      calls.push({ method: "login", input });
      return { status: "authenticated" };
    },
    async register(input) {
      calls.push({ method: "register", input });
      return { status: "registered" };
    },
    async logout() {
      calls.push({ method: "logout" });
      return { status: "logged_out" };
    },
    async requestPasswordReset(input) {
      calls.push({ method: "requestPasswordReset", input });
      return { status: "reset_token_requested" };
    },
    async confirmPasswordReset(input) {
      calls.push({ method: "confirmPasswordReset", input });
      return { status: "password_reset" };
    },
    async requestVerifyEmail(input) {
      calls.push({ method: "requestVerifyEmail", input });
      return { status: "verification_token_requested" };
    },
    async confirmVerifyEmail(input) {
      calls.push({ method: "confirmVerifyEmail", input });
      return { status: "email_verified" };
    },
  };
  return { auth: { ...defaults, ...overrides }, calls };
}

function mockResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

async function importFreshAuth(tag) {
  globalThis.window = {};
  const url = `${pathToFileURL(path.join(rootDir, "auth.js")).href}?test=${encodeURIComponent(tag)}`;
  return import(url);
}

// ---------------------------------------------------------------------------
// Static HTML / asset regression checks
// ---------------------------------------------------------------------------

test("account page exposes reachable reset/verify panels with validation and feedback elements", () => {
  for (const id of [
    "panel-login",
    "panel-register",
    "panel-reset-request",
    "panel-reset-confirm",
    "panel-verify-request",
    "panel-verify-confirm",
    "form-reset-request",
    "form-reset-confirm",
    "form-verify-request",
    "form-verify-confirm",
  ]) {
    assert.ok(accountHtml.includes(`id="${id}"`), `missing ${id}`);
  }
  for (const panel of [
    "panel-reset-request",
    "panel-reset-confirm",
    "panel-verify-request",
    "panel-verify-confirm",
  ]) {
    assert.ok(
      accountHtml.includes(`data-panel="${panel}"`),
      `no navigation link/button to ${panel}`
    );
  }
  for (const id of [
    "login-error",
    "login-success",
    "register-error",
    "register-success",
    "reset-error",
    "reset-success",
    "reset-confirm-error",
    "reset-confirm-success",
    "verify-error",
    "verify-success",
    "verify-confirm-error",
    "verify-confirm-success",
    "logout-error",
  ]) {
    assert.ok(accountHtml.includes(`id="${id}"`), `missing feedback element ${id}`);
  }
  assert.ok(accountHtml.includes("profile-email"));
  assert.ok(accountHtml.includes("profile-role"));
  assert.ok(accountHtml.includes("profile-status"));
  assert.ok(accountHtml.includes('src="auth.js"'));
});

test("public pages load shared auth.js and script.js without duplicating auth state code", () => {
  for (const page of PUBLIC_PAGES) {
    const html = fs.readFileSync(path.join(rootDir, page), "utf8");
    const prefix = page.includes("/") ? "../" : "";
    assert.ok(html.includes(`${prefix}script.js`), `${page} missing script.js`);
    assert.ok(
      html.includes(`src="${prefix}auth.js"`),
      `${page} missing shared auth.js`
    );
    assert.equal(html.includes("window.zunariAuth"), false, `${page} defines auth inline`);
  }
  assert.equal(
    fs.readFileSync(path.join(rootDir, "service-worker.js"), "utf8").includes('"zunari-knowledge-hub-v7"'),
    true
  );
});

test("frontend source has no out-of-scope created identifier and no persistent token storage", () => {
  const stripSource = (source) =>
    source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, '""');
  assert.equal(/\bcreated\b/.test(stripSource(scriptSource)), false);
  assert.equal(/\b(?:localStorage|sessionStorage)\b/.test(stripSource(authSource)), false);
  assert.equal(/\bcreated\b/.test(stripSource(authSource)), false);
});

// ---------------------------------------------------------------------------
// Actual auth.js module behavior
// ---------------------------------------------------------------------------

test("auth.js unwraps /me user and restores CSRF token for logout after reload", async () => {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith("/api/v1/auth/me")) {
      return mockResponse(200, {
        status: "authenticated",
        user: {
          id: "u1",
          email: "reader@example.test",
          roles: ["reader"],
          account_status: "active",
        },
        csrfToken: "csrf-restored-token",
      });
    }
    if (url.endsWith("/api/v1/auth/logout")) {
      assert.equal(init.headers["x-csrf-token"], "csrf-restored-token");
      return mockResponse(200, { status: "logged_out" });
    }
    throw new Error(`unexpected URL ${url}`);
  };

  const authModule = await importFreshAuth("reload-restore");
  const response = await authModule.me();
  const user = authModule.unwrapUser(response);
  assert.equal(user.email, "reader@example.test");
  assert.equal(authModule.unwrapUser({ status: "authenticated", email: "wrong" }), null);
  assert.equal(await authModule.getCsrfToken(), "csrf-restored-token");
  assert.equal(globalThis.window.zunariAuth, authModule.auth);

  const logoutResult = await authModule.logout();
  assert.equal(logoutResult.status, "logged_out");
  assert.equal(await authModule.getCsrfToken(), null);
  const logoutCall = calls.find((call) => call.url.endsWith("/logout"));
  assert.equal(logoutCall.init.credentials, "same-origin");
});

test("auth.js login stores CSRF token and logout refreshes stale token once on 403", async () => {
  const calls = [];
  let logoutAttempts = 0;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, token: init.headers && init.headers["x-csrf-token"] });
    if (url.endsWith("/api/v1/auth/login")) {
      return mockResponse(200, {
        status: "authenticated",
        csrfToken: "csrf-login",
        user: { id: "u1", email: "reader@example.test", roles: ["reader"] },
      });
    }
    if (url.endsWith("/api/v1/auth/me")) {
      return mockResponse(200, {
        status: "authenticated",
        user: { id: "u1", email: "reader@example.test", roles: ["reader"], account_status: "active" },
        csrfToken: "csrf-fresh",
      });
    }
    if (url.endsWith("/api/v1/auth/logout")) {
      logoutAttempts += 1;
      if (logoutAttempts === 1) {
        return mockResponse(403, { error: "Invalid CSRF token" });
      }
      return mockResponse(200, { status: "logged_out" });
    }
    throw new Error(`unexpected URL ${url}`);
  };

  const authModule = await importFreshAuth("logout-refresh");
  await authModule.login({ email: "reader@example.test", password: "Correct-Horse9-Battery" });
  assert.equal(await authModule.getCsrfToken(), "csrf-login");

  const result = await authModule.logout();
  assert.equal(result.status, "logged_out");
  assert.equal(await authModule.getCsrfToken(), null);
  const logoutCalls = calls.filter((call) => call.url.endsWith("/logout"));
  assert.equal(logoutCalls.length, 2);
  assert.equal(logoutCalls[0].token, "csrf-login");
  assert.equal(logoutCalls[1].token, "csrf-fresh");
});

test("auth.js propagates logout failures instead of pretending logout succeeded", async () => {
  globalThis.fetch = async (url) => {
    if (url.endsWith("/api/v1/auth/me")) {
      return mockResponse(200, {
        status: "authenticated",
        user: { id: "u1", email: "reader@example.test", roles: ["reader"] },
        csrfToken: "csrf-token",
      });
    }
    if (url.endsWith("/api/v1/auth/logout")) {
      return mockResponse(500, { error: "Internal server error" });
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const authModule = await importFreshAuth("logout-failure-500");
  await authModule.me();
  await assert.rejects(
    authModule.logout(),
    (error) => error.status === 500
  );
  assert.equal(await authModule.getCsrfToken(), "csrf-token");

  globalThis.fetch = async (url) => {
    if (url.endsWith("/api/v1/auth/me")) {
      return mockResponse(200, {
        status: "authenticated",
        user: { id: "u1", email: "reader@example.test", roles: ["reader"] },
        csrfToken: "csrf-token",
      });
    }
    if (url.endsWith("/api/v1/auth/logout")) {
      throw new Error("network down");
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const authModule2 = await importFreshAuth("logout-failure-network");
  await authModule2.me();
  await assert.rejects(authModule2.logout(), /network down/);
});

// ---------------------------------------------------------------------------
// Actual script.js behavior in fake DOM
// ---------------------------------------------------------------------------

test("script.js renders authenticated /me profile fields and public-page nav", async () => {
  const { auth } = makeAuth({
    async me() {
      return {
        status: "authenticated",
        user: {
          id: "u1",
          email: "reader@example.test",
          roles: ["reader", "editor"],
          account_status: "active",
        },
        csrfToken: "csrf",
      };
    },
  });
  const doc = buildPageDocument({ authPage: true });
  const { window } = loadScript(doc, auth);
  await flush();

  assert.equal(doc.getElementById("auth-unauthenticated").hidden, true);
  assert.equal(doc.getElementById("auth-authenticated").hidden, false);
  assert.equal(doc.getElementById("profile-email").textContent, "reader@example.test");
  assert.equal(doc.getElementById("profile-role").textContent, "reader, editor");
  assert.equal(doc.getElementById("profile-status").textContent, "active");
  const headerAccount = doc.querySelector(".header-account");
  const headerRegister = doc.querySelector(".header-register");
  assert.equal(headerAccount.textContent, "Profile");
  assert.equal(headerRegister.hidden, true);
  assert.equal(headerAccount.classList.contains("button-gold"), true);
  assert.equal(headerAccount.classList.contains("button-outline"), false);
  assert.equal(window.location.href, "http://localhost/account.html");

  // Public page has no account-only elements; shared nav code must not throw.
  const publicDoc = buildPageDocument({ authPage: false });
  const publicRuntime = loadScript(publicDoc, auth);
  await flush();
  assert.equal(publicDoc.querySelector(".header-account").textContent, "Profile");
  assert.equal(publicDoc.querySelector(".header-register").hidden, true);
  assert.equal(publicRuntime.window.location.href, "http://localhost/account.html");
});

test("script.js opens the register panel for account.html#register and follows hash changes", async () => {
  const { auth } = makeAuth();
  const doc = buildPageDocument({ authPage: true });
  const { window } = loadScript(doc, auth, {
    href: "http://localhost/account.html#register",
    hash: "#register",
  });
  await flush();
  assert.equal(doc.getElementById("panel-register").hidden, false);
  assert.equal(doc.getElementById("panel-login").hidden, true);
  assert.equal(
    doc.querySelectorAll(".auth-tab").find((tab) => tab.dataset.tab === "register").classList.contains("is-active"),
    true
  );

  window.location.hash = "#login";
  window.dispatchEvent({ type: "hashchange" });
  assert.equal(doc.getElementById("panel-login").hidden, false);
  assert.equal(doc.getElementById("panel-register").hidden, true);

  window.location.hash = "#reset-request";
  window.dispatchEvent({ type: "hashchange" });
  assert.equal(doc.getElementById("panel-reset-request").hidden, false);
  assert.equal(doc.getElementById("auth-unauthenticated").hidden, true);
});

test("script.js revalidates authentication on persisted pageshow after logout", async () => {
  let signedIn = true;
  const { auth } = makeAuth({
    async me() {
      if (!signedIn) {
        throw Object.assign(new Error("Authentication required"), { status: 401 });
      }
      return {
        status: "authenticated",
        user: {
          id: "u1",
          email: "reader@example.test",
          roles: ["reader"],
          account_status: "active",
        },
        csrfToken: "csrf",
      };
    },
  });
  const doc = buildPageDocument({ authPage: true });
  const { window } = loadScript(doc, auth);
  await flush();
  assert.equal(doc.getElementById("auth-authenticated").hidden, false);
  assert.equal(doc.getElementById("profile-email").textContent, "reader@example.test");

  signedIn = false;
  window.dispatchEvent({ type: "pageshow", persisted: true });
  await flush();
  assert.equal(doc.getElementById("auth-authenticated").hidden, true);
  assert.equal(doc.getElementById("auth-unauthenticated").hidden, false);
  assert.equal(doc.getElementById("panel-login").hidden, false);
  assert.equal(doc.querySelector(".header-account").textContent, "Sign in");
  assert.equal(doc.querySelector(".header-register").hidden, false);
});

test("script.js shows the duplicate-registration message for HTTP 409", async () => {
  const { auth } = makeAuth({
    async register() {
      throw Object.assign(new Error("Registration could not be completed"), {
        status: 409,
      });
    },
  });
  const doc = buildPageDocument({ authPage: true });
  loadScript(doc, auth);
  await flush();
  doc.getElementById("register-email").value = "existing@example.test";
  doc.getElementById("register-displayName").value = "Existing Reader";
  doc.getElementById("register-password").value = "Correct-Horse9-Battery";
  await doc.getElementById("form-register").dispatch("submit");
  await flush();
  assert.equal(doc.getElementById("register-error").hidden, false);
  assert.equal(
    doc.getElementById("register-error").textContent,
    "An account with this email already exists."
  );
});

test("script.js shows unauthenticated nav on public pages", async () => {
  const { auth } = makeAuth({
    async me() {
      throw Object.assign(new Error("Authentication required"), { status: 401 });
    },
  });
  const doc = buildPageDocument({ authPage: false });
  loadScript(doc, auth);
  await flush();
  const headerAccount = doc.querySelector(".header-account");
  const headerRegister = doc.querySelector(".header-register");
  assert.equal(headerAccount.textContent, "Sign in");
  assert.equal(headerAccount.classList.contains("button-outline"), true);
  assert.equal(headerRegister.hidden, false);
  assert.equal(headerRegister.textContent, "Register");
});

test("script.js reset and verification panels are reachable with validation/loading/success/error and return navigation", async () => {
  let resolveResetRequest;
  const { auth, calls } = makeAuth({
    async me() {
      throw Object.assign(new Error("Authentication required"), { status: 401 });
    },
    requestPasswordReset(input) {
      calls.push({ method: "requestPasswordReset", input });
      return new Promise((resolve) => {
        resolveResetRequest = resolve;
      });
    },
    async requestVerifyEmail(input) {
      calls.push({ method: "requestVerifyEmail", input });
      return { status: "verification_token_requested" };
    },
    async confirmVerifyEmail(input) {
      calls.push({ method: "confirmVerifyEmail", input });
      return { status: "email_verified" };
    },
    async confirmPasswordReset(input) {
      calls.push({ method: "confirmPasswordReset", input });
      return { status: "password_reset" };
    },
  });

  const doc = buildPageDocument({ authPage: true });
  loadScript(doc, auth);
  await flush();
  assert.equal(doc.getElementById("panel-login").hidden, false);
  assert.equal(doc.getElementById("auth-unauthenticated").hidden, false);

  // Navigate to reset request panel.
  const resetRequestLink = doc
    .querySelectorAll(".panel-link, [data-panel]")
    .find((el) => el.dataset.panel === "panel-reset-request");
  await resetRequestLink.dispatch("click");
  assert.equal(doc.getElementById("panel-reset-request").hidden, false);
  assert.equal(doc.getElementById("auth-unauthenticated").hidden, true);
  assert.equal(doc.getElementById("panel-login").hidden, true);

  // Invalid email validation does not call API.
  const resetRequestForm = doc.getElementById("form-reset-request");
  doc.getElementById("reset-email").value = "not-an-email";
  await resetRequestForm.dispatch("submit");
  assert.equal(doc.getElementById("reset-error").hidden, false);
  assert.equal(doc.getElementById("reset-error").textContent, "Enter a valid email address.");
  assert.equal(calls.length, 0);

  // Valid submission shows loading, disables submit, then success.
  doc.getElementById("reset-email").value = "user@example.test";
  await resetRequestForm.dispatch("submit");
  assert.equal(calls.length, 1);
  assert.equal(resetRequestForm.submitButton.disabled, true);
  assert.equal(resetRequestForm.submitButton.textContent, "Sending…");
  assert.equal(resetRequestForm.submitButton.getAttribute("aria-busy"), "true");
  resolveResetRequest({ status: "reset_token_requested" });
  await flush();
  assert.equal(resetRequestForm.submitButton.disabled, false);
  assert.equal(resetRequestForm.submitButton.textContent, "Request reset link");
  assert.equal(doc.getElementById("reset-success").hidden, false);
  assert.ok(doc.getElementById("reset-success").textContent.includes("If an account exists"));

  // Return navigation to login.
  const backLink = doc
    .querySelectorAll(".panel-link, [data-panel]")
    .find((el) => el.dataset.panel === "panel-login" && el.textContent === "Back to sign in");
  await backLink.dispatch("click");
  assert.equal(doc.getElementById("panel-login").hidden, false);
  assert.equal(doc.getElementById("auth-unauthenticated").hidden, false);

  // Reset confirmation validation and success.
  const resetConfirmLink = doc
    .querySelectorAll(".panel-link, [data-panel]")
    .find((el) => el.dataset.panel === "panel-reset-confirm");
  await resetConfirmLink.dispatch("click");
  assert.equal(doc.getElementById("panel-reset-confirm").hidden, false);
  const resetConfirmForm = doc.getElementById("form-reset-confirm");
  doc.getElementById("reset-token").value = "token";
  doc.getElementById("reset-new-password").value = "weak";
  await resetConfirmForm.dispatch("submit");
  assert.equal(doc.getElementById("reset-confirm-error").hidden, false);
  assert.ok(doc.getElementById("reset-confirm-error").textContent.includes("at least 12"));
  assert.equal(calls.filter((c) => c.method === "confirmPasswordReset").length, 0);

  doc.getElementById("reset-new-password").value = "New-Password123!";
  await resetConfirmForm.dispatch("submit");
  await flush();
  assert.equal(calls.filter((c) => c.method === "confirmPasswordReset").length, 1);
  assert.equal(doc.getElementById("reset-confirm-success").hidden, false);
  assert.equal(doc.getElementById("reset-token").value, "");

  // Verify request panel validation/success and error.
  const verifyRequestLink = doc
    .querySelectorAll(".panel-link, [data-panel]")
    .find((el) => el.dataset.panel === "panel-verify-request");
  await verifyRequestLink.dispatch("click");
  assert.equal(doc.getElementById("panel-verify-request").hidden, false);
  const verifyRequestForm = doc.getElementById("form-verify-request");
  doc.getElementById("verify-email").value = "bad";
  await verifyRequestForm.dispatch("submit");
  assert.equal(doc.getElementById("verify-error").hidden, false);

  doc.getElementById("verify-email").value = "user@example.test";
  await verifyRequestForm.dispatch("submit");
  await flush();
  assert.equal(doc.getElementById("verify-success").hidden, false);
  assert.equal(calls.filter((c) => c.method === "requestVerifyEmail").length, 1);

  // Verify confirmation validation and success.
  const verifyConfirmLink = doc
    .querySelectorAll(".panel-link, [data-panel]")
    .find((el) => el.dataset.panel === "panel-verify-confirm");
  await verifyConfirmLink.dispatch("click");
  assert.equal(doc.getElementById("panel-verify-confirm").hidden, false);
  const verifyConfirmForm = doc.getElementById("form-verify-confirm");
  doc.getElementById("verify-token").value = "";
  await verifyConfirmForm.dispatch("submit");
  assert.equal(doc.getElementById("verify-confirm-error").hidden, false);
  doc.getElementById("verify-token").value = "valid-token";
  await verifyConfirmForm.dispatch("submit");
  await flush();
  assert.equal(doc.getElementById("verify-confirm-success").hidden, false);
  assert.equal(calls.filter((c) => c.method === "confirmVerifyEmail").length, 1);
  assert.equal(doc.getElementById("verify-token").value, "");
});

test("script.js reports reset/verify request failures", async () => {
  const { auth } = makeAuth({
    async requestPasswordReset() {
      throw new Error("delivery unavailable");
    },
    async requestVerifyEmail() {
      throw new Error("delivery unavailable");
    },
  });
  const doc = buildPageDocument({ authPage: true });
  loadScript(doc, auth);
  await flush();

  const resetForm = doc.getElementById("form-reset-request");
  doc.getElementById("reset-email").value = "user@example.test";
  await resetForm.dispatch("submit");
  await flush();
  assert.equal(doc.getElementById("reset-error").hidden, false);
  assert.ok(doc.getElementById("reset-error").textContent.includes("Unable to process"));

  const verifyForm = doc.getElementById("form-verify-request");
  doc.getElementById("verify-email").value = "user@example.test";
  await verifyForm.dispatch("submit");
  await flush();
  assert.equal(doc.getElementById("verify-error").hidden, false);
  assert.ok(doc.getElementById("verify-error").textContent.includes("Unable to process"));
});

test("script.js reports logout failure and does not redirect, then redirects on success", async () => {
  const { auth } = makeAuth({
    async me() {
      return {
        status: "authenticated",
        user: { id: "u1", email: "reader@example.test", roles: ["reader"], account_status: "active" },
      };
    },
    async logout() {
      throw new Error("logout failed");
    },
  });
  const doc = buildPageDocument({ authPage: true });
  const { window } = loadScript(doc, auth);
  await flush();

  const logoutButton = doc.getElementById("btn-logout");
  await logoutButton.dispatch("click");
  await flush();
  assert.equal(doc.getElementById("logout-error").hidden, false);
  assert.equal(doc.getElementById("logout-error").textContent, "Unable to sign out. Please try again.");
  assert.equal(logoutButton.disabled, false);
  assert.equal(window.location.href, "http://localhost/account.html");

  auth.logout = async () => ({ status: "logged_out" });
  await logoutButton.dispatch("click");
  await flush();
  assert.equal(window.location.href, "index.html");
});

test("script.js login and register forms handle validation, unwrap /me, loading, and success", async () => {
  let signedIn = false;
  const { auth, calls } = makeAuth({
    async login(input) {
      calls.push({ method: "login", input });
      signedIn = true;
      return { status: "authenticated" };
    },
    async me() {
      if (!signedIn) {
        throw Object.assign(new Error("Authentication required"), { status: 401 });
      }
      calls.push({ method: "me" });
      return {
        status: "authenticated",
        user: {
          id: "u1",
          email: "login@example.test",
          roles: ["reader"],
          account_status: "active",
        },
        csrfToken: "csrf",
      };
    },
  });
  let resolveRegister;
  auth.register = (input) => {
    calls.push({ method: "register", input });
    return new Promise((resolve) => {
      resolveRegister = resolve;
    });
  };

  const doc = buildPageDocument({ authPage: true });
  const { window } = loadScript(doc, auth);
  await flush();

  const loginForm = doc.getElementById("form-login");
  const loginSubmit = loginForm.submitButton;
  doc.getElementById("login-email").value = "login@example.test";
  doc.getElementById("login-password").value = "Correct-Horse9-Battery";
  await loginForm.dispatch("submit");
  await flush();
  assert.equal(calls.filter((c) => c.method === "login").length, 1);
  assert.equal(doc.getElementById("profile-email").textContent, "login@example.test");
  assert.equal(window.location.href, "index.html");
  assert.equal(loginSubmit.disabled, false);

  signedIn = false;
  const newDoc = buildPageDocument({ authPage: true });
  loadScript(newDoc, auth);
  await flush();
  const registerForm = newDoc.getElementById("form-register");
  const registerSubmit = registerForm.submitButton;
  newDoc.getElementById("register-email").value = "new@example.test";
  newDoc.getElementById("register-displayName").value = "New Reader";
  newDoc.getElementById("register-password").value = "weak";
  await registerForm.dispatch("submit");
  assert.equal(newDoc.getElementById("register-error").hidden, false);
  assert.equal(calls.filter((c) => c.method === "register").length, 0);

  newDoc.getElementById("register-password").value = "Correct-Horse9-Battery";
  await registerForm.dispatch("submit");
  assert.equal(registerSubmit.disabled, true);
  assert.equal(registerSubmit.textContent, "Creating account…");
  resolveRegister({ status: "registered" });
  await flush();
  assert.equal(registerSubmit.disabled, false);
  assert.equal(newDoc.getElementById("panel-login").hidden, false);
  assert.equal(newDoc.getElementById("login-email").value, "new@example.test");
  assert.equal(newDoc.getElementById("login-success").hidden, false);
});
