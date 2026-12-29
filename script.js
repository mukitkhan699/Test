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
  const isAuthPage = document.getElementById("auth-unauthenticated") || document.getElementById("auth-authenticated");
  const authNav = document.getElementById("auth-nav");
  const headerAccount = document.querySelector(".header-account");
  const headerRegister = document.querySelector(".header-register");

  function setError(elementId, message) {
    const el = document.getElementById(elementId);
    if (!el) return;
    if (message) {
      el.textContent = message;
      el.hidden = false;
    } else {
      el.hidden = true;
    }
  }

  function showAuthPanel(panelId) {
    document.querySelectorAll(".auth-panel").forEach((p) => (p.hidden = true));
    document.querySelectorAll(".auth-tab").forEach((t) => {
      t.classList.remove("is-active");
      t.setAttribute("aria-pressed", "false");
    });
    const panel = document.getElementById(panelId);
    const tab = document.querySelector(`[data-tab="${panelId.replace("panel-", "")}"]`);
    if (panel) panel.hidden = false;
    if (tab) {
      tab.classList.add("is-active");
      tab.setAttribute("aria-pressed", "true");
    }
  }

  function updateNav(authenticated, user) {
    // Unauthenticated state
    document.getElementById("auth-unauthenticated").hidden = authenticated;
    document.getElementById("auth-authenticated").hidden = !authenticated;

    // Header buttons
    if (headerAccount) {
      if (authenticated) {
        headerAccount.textContent = "Profile";
        headerAccount.href = "account.html";
        headerAccount.classList.replace("button-outline", "button-gold");
      } else {
        headerAccount.textContent = "Sign in";
        headerAccount.href = "account.html";
        headerAccount.classList.replace("button-gold", "button-outline");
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
          try {
            await auth.logout();
          } catch (_error) {
            // Ignore logout errors; still clear local state.
          }
          window.location.href = "index.html";
        });
        authNav.appendChild(logoutBtn);
      } else {
        const signInBtn = document.createElement("a");
        signInBtn.href = "account.html";
        signInBtn.className = "button button-outline";
        signInBtn.textContent = "Sign in";
        const registerBtn = document.createElement("a");
        registerBtn.href = "account.html#register";
        registerBtn.className = "button button-gold";
        registerBtn.textContent = "Register";
        authNav.appendChild(signInBtn);
        authNav.appendChild(registerBtn);
      }
    }

    // Profile panel content
    if (authenticated && user) {
      const emailEl = document.getElementById("profile-email");
      const roleEl = document.getElementById("profile-role");
      const statusEl = document.getElementById("profile-status");
      if (emailEl) emailEl.textContent = user.email || "—";
      if (roleEl) roleEl.textContent = (user.roles && user.roles.length ? user.roles.join(", ") : "reader") || "—";
      if (statusEl) statusEl.textContent = user.account_status || "—";
    }
  }

  async function initAuth() {
    if (!auth) return;
    try {
      const user = await auth.me();
      updateNav(true, user);
      if (isAuthPage) showAuthPanel("panel-login");
    } catch (error) {
      // Not authenticated (401/404) or auth API disabled — show unauthenticated state.
      updateNav(false);
      if (isAuthPage) showAuthPanel("panel-login");
    }
  }

  initAuth();

  // Tab switching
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

  // Login form
  const formLogin = document.getElementById("form-login");
  if (formLogin) {
    formLogin.addEventListener("submit", async (event) => {
      event.preventDefault();
      setError("login-error", "");
      const email = document.getElementById("login-email").value;
      const password = document.getElementById("login-password").value;
      try {
        await auth.login({ email, password });
        const user = await auth.me();
        updateNav(true, user);
        window.location.href = "index.html";
      } catch (error) {
        setError("login-error", error.status === 401 ? "Email or password is incorrect." : "Unable to sign in. Please try again.");
      }
    });
  }

  // Register form
  const formRegister = document.getElementById("form-register");
  if (formRegister) {
    formRegister.addEventListener("submit", async (event) => {
      event.preventDefault();
      setError("register-error", "");
      const email = document.getElementById("register-email").value;
      const displayName = document.getElementById("register-displayName").value;
      const password = document.getElementById("register-password").value;
      try {
        await auth.register({ email, displayName, password });
        setError("register-error", "");
        // Auto-show login with email prefilled
        const loginEmail = document.getElementById("login-email");
        if (loginEmail) loginEmail.value = email;
        showAuthPanel("panel-login");
      } catch (error) {
        setError("register-error", error.code === "REGISTRATION_UNAVAILABLE" ? "An account with this email already exists." : "Unable to create account. Please try again.");
      }
    });
  }

  // Logout button (profile panel)
  const btnLogout = document.getElementById("btn-logout");
  if (btnLogout) {
    btnLogout.addEventListener("click", async (event) => {
      event.preventDefault();
      try {
        await auth.logout();
      } catch (_error) {
        // Ignore errors.
      }
      updateNav(false);
      window.location.href = "index.html";
    });
  }

  // Password reset request
  const formResetRequest = document.getElementById("form-reset-request");
  if (formResetRequest) {
    formResetRequest.addEventListener("submit", async (event) => {
      event.preventDefault();
      setError("reset-error", "");
      const email = document.getElementById("reset-email").value;
      try {
        await auth.requestPasswordReset({ email });
        setError("reset-error", "");
        showAuthPanel("panel-login");
      } catch (error) {
        setError("reset-error", "Unable to process request. Please try again.");
      }
    });
  }

  // Password reset confirm
  const formResetConfirm = document.getElementById("form-reset-confirm");
  if (formResetConfirm) {
    formResetConfirm.addEventListener("submit", async (event) => {
      event.preventDefault();
      setError("reset-confirm-error", "");
      const token = document.getElementById("reset-token").value;
      const password = document.getElementById("reset-new-password").value;
      try {
        await auth.confirmPasswordReset({ token, password });
        setError("reset-confirm-error", "");
        showAuthPanel("panel-login");
      } catch (error) {
        setError("reset-confirm-error", "Invalid or expired reset token. Please request a new one.");
      }
    });
  }

  // Verify email request
  const formVerifyRequest = document.getElementById("form-verify-request");
  if (formVerifyRequest) {
    formVerifyRequest.addEventListener("submit", async (event) => {
      event.preventDefault();
      setError("verify-error", "");
      const email = document.getElementById("verify-email").value;
      try {
        await auth.requestVerifyEmail({ email });
        setError("verify-error", "");
        showAuthPanel("panel-login");
      } catch (error) {
        setError("verify-error", "Unable to process request. Please try again.");
      }
    });
  }

  // Verify email confirm
  const formVerifyConfirm = document.getElementById("form-verify-confirm");
  if (formVerifyConfirm) {
    formVerifyConfirm.addEventListener("submit", async (event) => {
      event.preventDefault();
      setError("verify-confirm-error", "");
      const token = document.getElementById("verify-token").value;
      try {
        await auth.confirmVerifyEmail({ token });
        setError("verify-confirm-error", "");
        showAuthPanel("panel-login");
      } catch (error) {
        setError("verify-confirm-error", "Invalid or expired verification token.");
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
