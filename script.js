document.addEventListener("DOMContentLoaded", () => {
  const menuToggle = document.querySelector(".menu-toggle");
  const primaryNav = document.querySelector(".primary-nav");
  const searchToggle = document.querySelector(".search-toggle");
  const searchPanel = document.querySelector("#search-panel");
  const searchInput = document.querySelector("#site-search");
  const searchForm = document.querySelector(".search-form");
  const cards = [...document.querySelectorAll(".searchable")];
  const filterButtons = [...document.querySelectorAll("[data-filter]")];
  const emptyState = document.querySelector("#empty-state");
  let activeFilter = "all";
  const initialQuery = new URLSearchParams(window.location.search).get("q");
  if (searchInput && initialQuery) searchInput.value = initialQuery;

  const applyPublicationFilters = () => {
    const query = searchInput?.value.trim().toLocaleLowerCase() ?? "";
    let visibleCount = 0;
    cards.forEach((card) => {
      const matchesCategory = activeFilter === "all" || card.dataset.category === activeFilter;
      const matchesSearch = !query || card.textContent.toLocaleLowerCase().includes(query);
      const visible = matchesCategory && matchesSearch;
      card.hidden = !visible;
      if (visible) visibleCount += 1;
    });
    if (emptyState) emptyState.hidden = visibleCount > 0;
  };

  menuToggle?.addEventListener("click", () => {
    const isOpen = menuToggle.getAttribute("aria-expanded") === "true";
    menuToggle.setAttribute("aria-expanded", String(!isOpen));
    menuToggle.setAttribute("aria-label", isOpen ? "Open menu" : "Close menu");
    primaryNav?.classList.toggle("is-open", !isOpen);
  });

  primaryNav?.addEventListener("click", (event) => {
    if (event.target instanceof HTMLAnchorElement) {
      primaryNav.classList.remove("is-open");
      menuToggle?.setAttribute("aria-expanded", "false");
      menuToggle?.setAttribute("aria-label", "Open menu");
    }
  });

  searchToggle?.addEventListener("click", () => {
    const isOpen = searchToggle.getAttribute("aria-expanded") === "true";
    searchToggle.setAttribute("aria-expanded", String(!isOpen));
    if (searchPanel) searchPanel.hidden = isOpen;
    if (!isOpen) searchInput?.focus();
    else {
      if (searchInput) searchInput.value = "";
      applyPublicationFilters();
    }
  });

  document.querySelector(".search-close")?.addEventListener("click", () => {
    if (searchPanel) searchPanel.hidden = true;
    searchToggle?.setAttribute("aria-expanded", "false");
    if (searchInput) searchInput.value = "";
    applyPublicationFilters();
    searchToggle?.focus();
  });

  searchForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (cards.length === 0) {
      const query = searchInput?.value.trim();
      const homePath = document.querySelector(".brand")?.getAttribute("href") ?? "index.html";
      if (query) window.location.href = `${homePath}?q=${encodeURIComponent(query)}#latest`;
      return;
    }
    applyPublicationFilters();
    document.querySelector("#latest")?.scrollIntoView({ behavior: "smooth" });
  });
  searchInput?.addEventListener("input", applyPublicationFilters);
  if (initialQuery && cards.length > 0) applyPublicationFilters();

  filterButtons.forEach((button) => {
    button.addEventListener("click", () => {
      activeFilter = button.dataset.filter ?? "all";
      filterButtons.forEach((item) => {
        const selected = item === button;
        item.classList.toggle("is-active", selected);
        item.setAttribute("aria-pressed", String(selected));
      });
      applyPublicationFilters();
    });
  });

  document.querySelectorAll("[data-current-year]").forEach((element) => {
    element.textContent = String(new Date().getFullYear());
  });

  const pdfDialog = document.querySelector("#pdf-preview");
  const pdfFrame = document.querySelector("#pdf-frame");
  const pdfTitle = document.querySelector("#pdf-preview-title");
  document.querySelectorAll("[data-pdf-preview]").forEach((button) => {
    button.addEventListener("click", () => {
      if (!(pdfDialog instanceof HTMLDialogElement) || !(pdfFrame instanceof HTMLIFrameElement) || !(pdfTitle instanceof HTMLElement)) return;
      const pdfUrl = button.getAttribute("data-pdf-preview");
      if (!pdfUrl) return;
      pdfTitle.textContent = button.getAttribute("data-title") || "PDF preview";
      pdfFrame.src = pdfUrl;
      pdfDialog.showModal();
      pdfDialog.querySelector("button")?.focus();
    });
  });
  pdfDialog?.addEventListener("close", () => {
    if (pdfFrame instanceof HTMLIFrameElement) pdfFrame.src = "about:blank";
  });
  pdfDialog?.addEventListener("click", (event) => {
    if (event.target === pdfDialog && pdfDialog instanceof HTMLDialogElement) pdfDialog.close();
  });

  document.querySelectorAll(".newsletter-form").forEach((form) => {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const status = form.querySelector("[role='status']");
      if (status) status.textContent = "Newsletter subscriptions are not connected on this static edition. Please follow the publisher on X for updates.";
    });
  });

  // ---------- Authentication ----------
  const auth = window.zunariAuth;
  const authUnauthenticated = document.getElementById("auth-unauthenticated");
  const authAuthenticated = document.getElementById("auth-authenticated");
  const isAuthPage = Boolean(authUnauthenticated || authAuthenticated);
  const authNav = document.getElementById("auth-nav");
  const headerAccount = document.querySelector(".header-account");
  const headerRegister = document.querySelector(".header-register");
  const accountLink = headerAccount?.getAttribute("href") || "account.html";
  const registerLink = headerRegister?.getAttribute("href") || "account.html#register";
  const homeLink = document.querySelector(".brand")?.getAttribute("href") || "index.html";
  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  let authenticated = false;
  let currentUser = null;

  function setError(elementId, message) {
    const el = document.getElementById(elementId);
    if (!el) return;
    if (message) {
      el.textContent = message;
      el.hidden = false;
    } else {
      el.textContent = "";
      el.hidden = true;
    }
  }

  function setSuccess(elementId, message) {
    const el = document.getElementById(elementId);
    if (!el) return;
    if (message) {
      el.textContent = message;
      el.hidden = false;
    } else {
      el.textContent = "";
      el.hidden = true;
    }
  }

  function setFormLoading(form, loading, loadingText) {
    if (!form) return;
    const submit = form.querySelector('button[type="submit"]');
    if (!submit) return;
    if (!submit.dataset || !submit.dataset.originalText) {
      if (!submit.dataset) submit.dataset = {};
      submit.dataset.originalText = submit.textContent;
    }
    submit.disabled = Boolean(loading);
    submit.setAttribute("aria-busy", String(Boolean(loading)));
    submit.textContent = loading
      ? loadingText || "Please wait…"
      : submit.dataset.originalText || "Submit";
  }

  function isValidEmail(value) {
    return typeof value === "string" && emailPattern.test(value.trim());
  }

  function validatePassword(value) {
    if (typeof value !== "string" || !value) return "Password is required.";
    if (value.length < 12) return "Password must be at least 12 characters.";
    if (value.length > 128) return "Password must not exceed 128 characters.";
    const categories = [
      /[a-z]/.test(value),
      /[A-Z]/.test(value),
      /\d/.test(value),
      /[^A-Za-z0-9]/.test(value),
    ].filter(Boolean).length;
    if (categories < 3) return "Password must contain at least three character types.";
    return null;
  }

  function unwrapAuthUser(response) {
    if (auth && typeof auth.unwrapUser === "function") {
      return auth.unwrapUser(response);
    }
    if (response && typeof response === "object" && response.user) {
      return response.user;
    }
    return null;
  }

  function panelIdFromHash() {
    const hash = String(window.location.hash || "")
      .replace(/^#/, "")
      .trim()
      .toLowerCase();
    if (!hash) return null;
    const candidate = document.getElementById(`panel-${hash}`);
    if (!candidate || !candidate.classList.contains("auth-panel")) return null;
    return candidate.id;
  }

  function defaultAuthPanel() {
    return panelIdFromHash() || "panel-login";
  }

  function showAuthPanel(panelId) {
    if (!isAuthPage) return;
    const panel = document.getElementById(panelId);
    if (!panel) return;
    const isPrimaryPanel = panelId === "panel-login" || panelId === "panel-register";

    document.querySelectorAll(".auth-panel").forEach((item) => {
      item.hidden = true;
    });
    document.querySelectorAll(".auth-tab").forEach((tab) => {
      tab.classList.remove("is-active");
      tab.setAttribute("aria-pressed", "false");
    });

    if (isPrimaryPanel) {
      if (authenticated) {
        if (authUnauthenticated) authUnauthenticated.hidden = true;
        if (authAuthenticated) authAuthenticated.hidden = false;
        return;
      }
      if (authUnauthenticated) authUnauthenticated.hidden = false;
      if (authAuthenticated) authAuthenticated.hidden = true;
    } else {
      if (authUnauthenticated) authUnauthenticated.hidden = true;
      if (authAuthenticated) authAuthenticated.hidden = true;
    }

    panel.hidden = false;
    if (isPrimaryPanel) {
      const tab = document.querySelector(`[data-tab="${panelId.replace("panel-", "")}"]`);
      if (tab) {
        tab.classList.add("is-active");
        tab.setAttribute("aria-pressed", "true");
      }
    }
  }

  function setAuthNavError(message) {
    if (!authNav) return;
    let feedback = document.getElementById("auth-nav-error");
    if (!feedback) {
      feedback = document.createElement("span");
      feedback.id = "auth-nav-error";
      feedback.className = "field-error";
      feedback.setAttribute("role", "alert");
      authNav.appendChild(feedback);
    }
    feedback.textContent = message || "";
    feedback.hidden = !message;
  }

  async function performLogout(button, onError) {
    if (!auth) {
      onError("Unable to sign out. Please try again.");
      return false;
    }
    if (button) button.disabled = true;
    try {
      await auth.logout();
      authenticated = false;
      currentUser = null;
      updateNav(false);
      window.location.href = homeLink;
      return true;
    } catch (_error) {
      if (button) button.disabled = false;
      onError("Unable to sign out. Please try again.");
      return false;
    }
  }

  function updateNav(isAuthenticated, user) {
    authenticated = Boolean(isAuthenticated);
    currentUser = user || null;

    if (authUnauthenticated) authUnauthenticated.hidden = authenticated;
    if (authAuthenticated) authAuthenticated.hidden = !authenticated;

    if (headerAccount) {
      if (authenticated) {
        headerAccount.textContent = "Profile";
        headerAccount.href = accountLink;
        headerAccount.classList.remove("button-outline");
        headerAccount.classList.add("button-gold");
      } else {
        headerAccount.textContent = "Sign in";
        headerAccount.href = accountLink;
        headerAccount.classList.remove("button-gold");
        headerAccount.classList.add("button-outline");
      }
    }
    if (headerRegister) {
      headerRegister.hidden = authenticated;
    }

    // Auth-nav (for pages where header buttons may be hidden on mobile)
    if (authNav) {
      authNav.innerHTML = "";
      if (authenticated) {
        const logoutBtn = document.createElement("button");
        logoutBtn.type = "button";
        logoutBtn.className = "button button-gold";
        logoutBtn.textContent = "Sign out";
        logoutBtn.addEventListener("click", async (event) => {
          event.preventDefault();
          setAuthNavError("");
          await performLogout(logoutBtn, setAuthNavError);
        });
        authNav.appendChild(logoutBtn);
      } else {
        const signInBtn = document.createElement("a");
        signInBtn.href = accountLink;
        signInBtn.className = "button button-outline";
        signInBtn.textContent = "Sign in";
        const registerBtn = document.createElement("a");
        registerBtn.href = registerLink;
        registerBtn.className = "button button-gold";
        registerBtn.textContent = "Register";
        authNav.appendChild(signInBtn);
        authNav.appendChild(registerBtn);
      }
    }

    if (authenticated && user) {
      const emailEl = document.getElementById("profile-email");
      const roleEl = document.getElementById("profile-role");
      const statusEl = document.getElementById("profile-status");
      if (emailEl) emailEl.textContent = user.email || "—";
      if (roleEl) {
        const roles = Array.isArray(user.roles) ? user.roles.filter(Boolean) : [];
        roleEl.textContent = roles.length ? roles.join(", ") : "—";
      }
      if (statusEl) statusEl.textContent = user.account_status || "—";
      setError("logout-error", "");
    }
  }

  async function initAuth() {
    if (!auth) {
      if (isAuthPage) {
        if (authUnauthenticated) authUnauthenticated.hidden = false;
        if (authAuthenticated) authAuthenticated.hidden = true;
        showAuthPanel(defaultAuthPanel());
      }
      return;
    }
    try {
      const response = await auth.me();
      const user = unwrapAuthUser(response);
      if (!user) throw new Error("Invalid authentication response");
      updateNav(true, user);
      if (isAuthPage) {
        if (authUnauthenticated) authUnauthenticated.hidden = true;
        if (authAuthenticated) authAuthenticated.hidden = false;
      }
    } catch (_error) {
      updateNav(false);
      if (isAuthPage) showAuthPanel(defaultAuthPanel());
    }
  }

  initAuth().catch(() => {
    updateNav(false);
    if (isAuthPage) showAuthPanel(defaultAuthPanel());
  });

  if (typeof window.addEventListener === "function") {
    window.addEventListener("hashchange", () => {
      if (!isAuthPage || authenticated) return;
      showAuthPanel(defaultAuthPanel());
    });
    window.addEventListener("pageshow", (event) => {
      if (!event || !event.persisted) return;
      initAuth().catch(() => {
        updateNav(false);
        if (isAuthPage) showAuthPanel(defaultAuthPanel());
      });
    });
  }

  // Tab switching between sign in and register
  document.querySelectorAll(".auth-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      showAuthPanel(`panel-${tab.dataset.tab}`);
    });
  });
  document.querySelectorAll(".tab-link").forEach((link) => {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      showAuthPanel(`panel-${link.dataset.tab}`);
    });
  });

  // Navigation to password-reset and email-verification panels
  document.querySelectorAll(".panel-link, [data-panel]").forEach((link) => {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      showAuthPanel(link.dataset.panel);
    });
  });

  // Login form
  const formLogin = document.getElementById("form-login");
  if (formLogin) {
    formLogin.addEventListener("submit", async (event) => {
      event.preventDefault();
      setError("login-error", "");
      const email = document.getElementById("login-email").value.trim();
      const password = document.getElementById("login-password").value;
      if (!isValidEmail(email)) {
        setError("login-error", "Enter a valid email address.");
        return;
      }
      if (!password) {
        setError("login-error", "Password is required.");
        return;
      }
      setFormLoading(formLogin, true, "Signing in…");
      try {
        await auth.login({ email, password });
        const response = await auth.me();
        const user = unwrapAuthUser(response);
        if (!user) throw new Error("Invalid authentication response");
        updateNav(true, user);
        window.location.href = homeLink;
      } catch (error) {
        setError("login-error", error && error.status === 401 ? "Email or password is incorrect." : "Unable to sign in. Please try again.");
      } finally {
        setFormLoading(formLogin, false);
      }
    });
  }

  // Register form
  const formRegister = document.getElementById("form-register");
  if (formRegister) {
    formRegister.addEventListener("submit", async (event) => {
      event.preventDefault();
      setError("register-error", "");
      setSuccess("register-success", "");
      const email = document.getElementById("register-email").value.trim();
      const displayName = document.getElementById("register-displayName").value.trim();
      const password = document.getElementById("register-password").value;
      if (!isValidEmail(email)) {
        setError("register-error", "Enter a valid email address.");
        return;
      }
      if (displayName.length < 2 || displayName.length > 100) {
        setError("register-error", "Display name must be between 2 and 100 characters.");
        return;
      }
      const passwordError = validatePassword(password);
      if (passwordError) {
        setError("register-error", passwordError);
        return;
      }
      setFormLoading(formRegister, true, "Creating account…");
      try {
        await auth.register({ email, displayName, password });
        const loginEmail = document.getElementById("login-email");
        if (loginEmail) loginEmail.value = email;
        showAuthPanel("panel-login");
        setSuccess("login-success", "Account created. Please sign in.");
      } catch (error) {
        setError(
          "register-error",
          error &&
            (error.code === "REGISTRATION_UNAVAILABLE" || error.status === 409)
            ? "An account with this email already exists."
            : "Unable to create account. Please try again."
        );
      } finally {
        setFormLoading(formRegister, false);
      }
    });
  }

  // Logout button (profile panel)
  const btnLogout = document.getElementById("btn-logout");
  if (btnLogout) {
    btnLogout.addEventListener("click", async (event) => {
      event.preventDefault();
      setError("logout-error", "");
      await performLogout(btnLogout, (message) => setError("logout-error", message));
    });
  }

  // Password reset request
  const formResetRequest = document.getElementById("form-reset-request");
  if (formResetRequest) {
    formResetRequest.addEventListener("submit", async (event) => {
      event.preventDefault();
      setError("reset-error", "");
      setSuccess("reset-success", "");
      const email = document.getElementById("reset-email").value.trim();
      if (!isValidEmail(email)) {
        setError("reset-error", "Enter a valid email address.");
        return;
      }
      setFormLoading(formResetRequest, true, "Sending…");
      try {
        await auth.requestPasswordReset({ email });
        setSuccess("reset-success", "If an account exists for that address, a reset link will be sent.");
      } catch (_error) {
        setError("reset-error", "Unable to process request. Please try again.");
      } finally {
        setFormLoading(formResetRequest, false);
      }
    });
  }

  // Password reset confirm
  const formResetConfirm = document.getElementById("form-reset-confirm");
  if (formResetConfirm) {
    formResetConfirm.addEventListener("submit", async (event) => {
      event.preventDefault();
      setError("reset-confirm-error", "");
      setSuccess("reset-confirm-success", "");
      const token = document.getElementById("reset-token").value.trim();
      const password = document.getElementById("reset-new-password").value;
      if (!token) {
        setError("reset-confirm-error", "Reset token is required.");
        return;
      }
      const passwordError = validatePassword(password);
      if (passwordError) {
        setError("reset-confirm-error", passwordError);
        return;
      }
      setFormLoading(formResetConfirm, true, "Resetting…");
      try {
        await auth.confirmPasswordReset({ token, password });
        setSuccess("reset-confirm-success", "Password reset successful. You can now sign in.");
        document.getElementById("reset-token").value = "";
        document.getElementById("reset-new-password").value = "";
      } catch (error) {
        setError("reset-confirm-error", error && error.status === 404 ? "Invalid or expired reset token. Please request a new one." : "Unable to reset password. Please try again.");
      } finally {
        setFormLoading(formResetConfirm, false);
      }
    });
  }

  // Verify email request
  const formVerifyRequest = document.getElementById("form-verify-request");
  if (formVerifyRequest) {
    formVerifyRequest.addEventListener("submit", async (event) => {
      event.preventDefault();
      setError("verify-error", "");
      setSuccess("verify-success", "");
      const email = document.getElementById("verify-email").value.trim();
      if (!isValidEmail(email)) {
        setError("verify-error", "Enter a valid email address.");
        return;
      }
      setFormLoading(formVerifyRequest, true, "Sending…");
      try {
        await auth.requestVerifyEmail({ email });
        setSuccess("verify-success", "If an account exists for that address, a verification link will be sent.");
      } catch (_error) {
        setError("verify-error", "Unable to process request. Please try again.");
      } finally {
        setFormLoading(formVerifyRequest, false);
      }
    });
  }

  // Verify email confirm
  const formVerifyConfirm = document.getElementById("form-verify-confirm");
  if (formVerifyConfirm) {
    formVerifyConfirm.addEventListener("submit", async (event) => {
      event.preventDefault();
      setError("verify-confirm-error", "");
      setSuccess("verify-confirm-success", "");
      const token = document.getElementById("verify-token").value.trim();
      if (!token) {
        setError("verify-confirm-error", "Verification token is required.");
        return;
      }
      setFormLoading(formVerifyConfirm, true, "Verifying…");
      try {
        await auth.confirmVerifyEmail({ token });
        setSuccess("verify-confirm-success", "Email verified successfully. You can now sign in.");
        document.getElementById("verify-token").value = "";
      } catch (error) {
        setError("verify-confirm-error", error && error.status === 404 ? "Invalid or expired verification token." : "Unable to verify email. Please try again.");
      } finally {
        setFormLoading(formVerifyConfirm, false);
      }
    });
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (pdfDialog instanceof HTMLDialogElement && pdfDialog.open) pdfDialog.close();
      primaryNav?.classList.remove("is-open");
      menuToggle?.setAttribute("aria-expanded", "false");
      menuToggle?.setAttribute("aria-label", "Open menu");
    }
  });
});
