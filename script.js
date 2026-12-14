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

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (pdfDialog instanceof HTMLDialogElement && pdfDialog.open) pdfDialog.close();
      primaryNav?.classList.remove("is-open");
      menuToggle?.setAttribute("aria-expanded", "false");
      menuToggle?.setAttribute("aria-label", "Open menu");
    }
  });
});
