(function () {
  const DEFAULT_VERSION = "1.0.0";

  const TABS = [
    { label: "Build App", href: "/build", match: ["/build"] },
    { label: "Try Live", href: "/try", match: ["/try", "/analyze"] },
    { label: "Dashboard", href: "/dashboard", match: ["/dashboard"] },
    { label: "Download", href: "/download", match: ["/download"] },
    { label: "BYOK", href: "/provider", match: ["/provider"] },
    { label: "Passes", href: "/pay", match: ["/pay"] },
    { label: "Receipt", href: "/receipt", match: ["/receipt"] },
    { label: "Settings", href: "/settings", match: ["/settings"] },
    { label: "Support", href: "/support", match: ["/support"] },
    { label: "Advertise", href: "/advertise", match: ["/advertise"] }
  ];

  const SIDEBAR_GROUPS = [
    {
      label: "Explore",
      items: [
        { label: "Home", href: "/", match: ["/"] },
        { label: "Build App", href: "/build", match: ["/build"] },
        { label: "Try Live", href: "/try", match: ["/try", "/analyze"] },
        { label: "Dashboard", href: "/dashboard", match: ["/dashboard"] },
        { label: "Download", href: "/download", match: ["/download"] }
      ]
    },
    {
      label: "Account",
      items: [
        { label: "Providers (BYOK)", href: "/provider", match: ["/provider"] },
        { label: "Passes & Billing", href: "/pay", match: ["/pay"] },
        { label: "Receipt", href: "/receipt", match: ["/receipt"] },
        { label: "Settings", href: "/settings", match: ["/settings"] }
      ]
    },
    {
      label: "More",
      items: [
        { label: "Support", href: "/support", match: ["/support"] },
        { label: "Advertise", href: "/advertise", match: ["/advertise"] }
      ]
    }
  ];

  function normalizePath(pathname) {
    if (!pathname) return "/";
    let p = pathname.toLowerCase();
    if (p.endsWith(".html")) p = p.slice(0, -5);
    if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
    if (p === "/index") return "/";
    return p;
  }

  function isRouteActive(current, matchList) {
    return matchList.some((m) => {
      if (m === "/") return current === "/";
      return current === m || current.startsWith(m + "/");
    });
  }

  function formatVersion(v) {
    const clean = String(v || DEFAULT_VERSION).trim().replace(/^v/i, "");
    return `v${clean || DEFAULT_VERSION}`;
  }

  function applyVersion(versionText) {
    const label = formatVersion(versionText);
    document.querySelectorAll("[data-openmi-version]").forEach((el) => {
      el.textContent = label;
    });
  }

  function syncVersionFromConfig() {
    if (typeof fetch !== "function") return;
    fetch("/version.json", { cache: "no-cache" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && data.version) {
          applyVersion(data.version);
        }
      })
      .catch(() => {});
  }

  function injectExtraVersionBadges(initialLabel) {
    // Append version badge to custom console sidebars (dashboard, provider, settings)
    const customSidebar = document.querySelector(".sidebar");
    if (customSidebar && !customSidebar.querySelector("[data-openmi-version]")) {
      const foot = document.createElement("div");
      foot.className = "openmi-custom-sidebar-version";
      foot.innerHTML = `<span class="openmi-version-badge" data-openmi-version>${initialLabel}</span>`;
      customSidebar.appendChild(foot);
    }

    // Append version badge to page footers alongside the brand link
    document.querySelectorAll(".site-footer .footer-inner .brand-link").forEach((brandLink) => {
      if (brandLink.parentElement && !brandLink.parentElement.querySelector("[data-openmi-version]")) {
        const badge = document.createElement("span");
        badge.className = "openmi-version-badge";
        badge.setAttribute("data-openmi-version", "");
        badge.textContent = initialLabel;
        brandLink.appendChild(badge);
      }
    });
  }

  function renderNav() {
    const mount = document.getElementById("openmi-nav");
    if (!mount) return;

    const initialLabel = formatVersion(DEFAULT_VERSION);
    const current = normalizePath(window.location.pathname);
    const hasCustomSidebar = document.body.classList.contains("has-sidebar");

    const pillsHtml = TABS.map((tab) => {
      const isActive = isRouteActive(current, tab.match);
      const cls = isActive ? "openmi-nav-pill is-active" : "openmi-nav-pill";
      const aria = isActive ? ' aria-current="page"' : "";
      return `<a href="${tab.href}" class="${cls}"${aria}>${tab.label}</a>`;
    }).join("");

    const LOGO_SVG =
      `<svg viewBox="0 0 100 100" fill="currentColor" aria-hidden="true">` +
        `<path fill-rule="evenodd" d="M54.3 11.2A37.5 38.8 0 1 0 54.3 88.8A37.5 38.8 0 1 0 54.3 11.2ZM54.3 23.4A21.7 26.6 0 1 1 54.3 76.6A21.7 26.6 0 1 1 54.3 23.4Z"/>` +
        `<rect x="8" y="36.2" width="78" height="13.8"/>` +
      `</svg>`;

    const topbarHtml =
      `<header class="openmi-topbar">` +
        `<div class="openmi-topbar-inner">` +
          `<div class="openmi-topbar-head">` +
            `<a href="/" class="openmi-brand" aria-label="Openmi Home">` +
              `<span class="openmi-brand-mark" aria-hidden="true">${LOGO_SVG}</span>` +
              `<span class="openmi-brand-title">Openmi</span>` +
            `</a>` +
            `<span class="openmi-version-badge" data-openmi-version>${initialLabel}</span>` +
          `</div>` +
          `<nav class="openmi-nav" aria-label="Mobile navigation">${pillsHtml}</nav>` +
        `</div>` +
      `</header>`;

    let sidebarHtml = "";
    if (!hasCustomSidebar) {
      document.body.classList.add("has-auto-sidebar");
      const groupsHtml = SIDEBAR_GROUPS.map((group) => {
        const linksHtml = group.items.map((item) => {
          const isActive = isRouteActive(current, item.match);
          const cls = isActive ? "openmi-side-link is-active" : "openmi-side-link";
          const aria = isActive ? ' aria-current="page"' : "";
          return `<a href="${item.href}" class="${cls}"${aria}>${item.label}</a>`;
        }).join("");
        return `<div class="openmi-side-group"><div class="openmi-side-label">${group.label}</div>${linksHtml}</div>`;
      }).join("");

      sidebarHtml =
        `<aside class="openmi-sidebar" aria-label="Primary navigation">` +
          `<div class="openmi-sidebar-top">` +
            `<a href="/" class="openmi-brand openmi-side-brand" aria-label="Openmi Home">` +
              `<span class="openmi-brand-mark" aria-hidden="true">${LOGO_SVG}</span>` +
              `<div>` +
                `<div class="openmi-brand-title">Openmi</div>` +
                `<div class="openmi-brand-sub">Code Anywhere</div>` +
              `</div>` +
            `</a>` +
            `<nav class="openmi-side-nav">${groupsHtml}</nav>` +
          `</div>` +
          `<div class="openmi-sidebar-footer">` +
            `<span class="openmi-version-badge" data-openmi-version>${initialLabel}</span>` +
          `</div>` +
        `</aside>`;
    }

    mount.innerHTML = topbarHtml + sidebarHtml;
    injectExtraVersionBadges(initialLabel);
    syncVersionFromConfig();

    // Ensure the active tab is scrolled into view on narrow mobile screens
    if (window.matchMedia && window.matchMedia("(max-width: 760px)").matches) {
      const activeEl = mount.querySelector(".openmi-nav-pill.is-active");
      if (activeEl && typeof activeEl.scrollIntoView === "function") {
        activeEl.scrollIntoView({ behavior: "instant", block: "nearest", inline: "center" });
      }
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", renderNav);
  } else {
    renderNav();
  }
})();
