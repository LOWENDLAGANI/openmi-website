(function () {
  const DEFAULT_VERSION = "0.3.27";
  const DEFAULT_ANDROID_VERSION = "1.4.7";
  const DEFAULT_DESKTOP_VERSION = "1.3.3";

  // Single shared source of truth for starter token copy across website scripts & HTML
  const OPENMI_CONFIG = Object.freeze({
    STARTER_TOKENS: 2_000_000,
    STARTER_TOKENS_LABEL: "2M",
    STARTER_TOKENS_FULL: "2,000,000",
  });
  window.OPENMI_CONFIG = OPENMI_CONFIG;

  // Auto-load lightweight funnel analytics on every page
  if (!window.openmiTrack && !document.querySelector('script[src^="/analytics.js"]')) {
    const s = document.createElement("script");
    s.src = "/analytics.js";
    s.defer = true;
    document.head.appendChild(s);
  }

  const TABS = [
    { label: "Home", href: "/", match: ["/"] },
    { label: "Try Free", href: "/try", match: ["/try", "/analyze"] },
    { label: "Download", href: "/download", match: ["/download"] },
    { label: "Pricing", href: "/pay", match: ["/pay", "/pricing"] },
    { label: "Models", href: "/models", match: ["/models"] },
    { label: "Docs", href: "/docs", match: ["/docs"] },
    { label: "Dashboard", href: "/dashboard", match: ["/dashboard"] },
    { label: "Changelog", href: "/changelog", match: ["/changelog"] },
    { label: "Status", href: "/status", match: ["/status"] },
    { label: "Support", href: "/support", match: ["/support"] },
    { label: "GitHub", href: "https://github.com/LOWENDLAGANI", match: [], external: true }
  ];

  const SIDEBAR_GROUPS = [
    {
      label: "Explore",
      items: [
        { label: "Home", href: "/", match: ["/"] },
        { label: "Try Now (No Signup)", href: "/try", match: ["/try", "/analyze"] },
        { label: "Download", href: "/download", match: ["/download"] },
        { label: "Pricing", href: "/pay", match: ["/pay", "/pricing"] },
        { label: "Models", href: "/models", match: ["/models"] },
        { label: "Docs", href: "/docs", match: ["/docs"] }
      ]
    },
    {
      label: "Account",
      items: [
        { label: "Dashboard", href: "/dashboard", match: ["/dashboard"] },
        { label: "Providers (BYOK)", href: "/provider", match: ["/provider"] },
        { label: "Receipts", href: "/receipt", match: ["/receipt"] },
        { label: "Settings", href: "/settings", match: ["/settings"] }
      ]
    },
    {
      label: "Community",
      items: [
        { label: "Changelog", href: "/changelog", match: ["/changelog"] },
        { label: "Status", href: "/status", match: ["/status"] },
        { label: "Send Feedback", href: "mailto:support@openmi.space?subject=Openmi%20Feedback", match: [], external: true },
        { label: "GitHub", href: "https://github.com/LOWENDLAGANI", match: [], external: true },
        { label: "Support", href: "/support", match: ["/support"] }
      ]
    }
  ];

  const FOOTER_LINKS = [
    { label: "Download", href: "/download" },
    { label: "Pricing", href: "/pay" },
    { label: "Docs", href: "/docs" },
    { label: "Changelog", href: "/changelog" },
    { label: "Status", href: "/status" },
    { label: "Feedback", href: "mailto:support@openmi.space?subject=Openmi%20Feedback", external: true },
    { label: "Support", href: "/support" },
    { label: "Privacy", href: "/privacy" },
    { label: "Terms", href: "/terms" },
    { label: "Refund Policy", href: "/refund-policy" },
    { label: "GitHub", href: "https://github.com/LOWENDLAGANI", external: true }
  ];

  const LOGO_SVG =
    `<svg viewBox="0 0 100 100" fill="currentColor" aria-hidden="true">` +
      `<path fill-rule="evenodd" d="M54.3 11.2A37.5 38.8 0 1 0 54.3 88.8A37.5 38.8 0 1 0 54.3 11.2ZM54.3 23.4A21.7 26.6 0 1 1 54.3 76.6A21.7 26.6 0 1 1 54.3 23.4Z"/>` +
      `<rect x="8" y="36.2" width="78" height="13.8"/>` +
    `</svg>`;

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

  function applyVersion(versionText, androidVersionText, desktopVersionText, desktopSha256) {
    const label = formatVersion(versionText);
    document.querySelectorAll("[data-openmi-version]").forEach((el) => {
      el.textContent = label;
    });
    if (androidVersionText) {
      const androidLabel = formatVersion(androidVersionText);
      document.querySelectorAll("[data-openmi-android-version]").forEach((el) => {
        el.textContent = androidLabel;
      });
    }
    if (desktopVersionText) {
      const desktopLabel = formatVersion(desktopVersionText);
      document.querySelectorAll("[data-openmi-desktop-version]").forEach((el) => {
        el.textContent = desktopLabel;
      });
    }
    if (desktopSha256) {
      document.querySelectorAll("[data-openmi-desktop-sha256]").forEach((el) => {
        el.textContent = desktopSha256;
      });
    }
  }

  function syncVersionFromConfig() {
    if (typeof fetch !== "function") return;
    fetch("/version.json", { cache: "no-cache" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && (data.cli || data.version || data.android || data.desktop)) {
          applyVersion(
            data.cli || data.version || DEFAULT_VERSION,
            data.android || DEFAULT_ANDROID_VERSION,
            data.desktop || DEFAULT_DESKTOP_VERSION,
            data.desktop_sha256 || "",
          );
        }
      })
      .catch(() => {});
  }

  function renderConsoleSidebarNav(current) {
    const sidebar = document.querySelector(".sidebar");
    if (!sidebar) return;
    const brandSub = sidebar.querySelector(".brand-sub");
    if (brandSub) {
      brandSub.textContent = "Desktop · Terminal · Android · Web";
    }
    const sideNav = sidebar.querySelector(".side-nav");
    if (sideNav) {
      sideNav.innerHTML = SIDEBAR_GROUPS.map((group, idx) => {
        const labelStyle = idx > 0 ? ' style="margin-top:6px;"' : "";
        const linksHtml = group.items.map((item) => {
          const isActive = isRouteActive(current, item.match);
          const cls = isActive ? "side-link is-active" : "side-link";
          const aria = isActive ? ' aria-current="page"' : "";
          const ext = item.external ? ' target="_blank" rel="noopener noreferrer"' : "";
          const suffix = item.external ? ' <span aria-hidden="true">&#8599;</span>' : "";
          return `<a href="${item.href}" class="${cls}"${aria}${ext}>${item.label}${suffix}</a>`;
        }).join("");
        return `<div class="side-nav-label"${labelStyle}>${group.label}</div>${linksHtml}`;
      }).join("");
    }
    if (!sidebar.querySelector(".sidebar-footer") && !sidebar.querySelector(".openmi-sidebar-auth")) {
      const authWrap = document.createElement("div");
      authWrap.className = "openmi-sidebar-auth";
      authWrap.innerHTML = `<a href="/login?next=${encodeURIComponent(current)}" class="openmi-side-auth-link">Sign in / Account</a>`;
      sidebar.appendChild(authWrap);
    }
  }

  function renderUnifiedFooters() {
    const linksHtml = FOOTER_LINKS.map((link) => {
      const extra = link.external ? ' target="_blank" rel="noopener noreferrer"' : "";
      return `<a href="${link.href}"${extra}>${link.label}</a>`;
    }).join("");

    document.querySelectorAll("footer.site-footer").forEach((footer) => {
      let inner = footer.querySelector(".footer-inner");
      if (!inner) {
        inner = document.createElement("div");
        inner.className = "container footer-inner";
        footer.appendChild(inner);
      }
      inner.innerHTML =
        `<div style="display:flex;flex-direction:column;gap:4px;">` +
          `<a href="/" class="brand-link" style="font-size:14px;">` +
            `<span class="brand-mark" style="width:28px;height:28px;font-size:13px;" aria-hidden="true">${LOGO_SVG}</span>` +
            `<span>Openmi — your AI coding agent, on your phone.</span>` +
          `</a>` +
          `<span style="font-size:12px;color:#6e6e77;">Built by <a href="https://github.com/LOWENDLAGANI" target="_blank" rel="noopener noreferrer" style="color:inherit;text-decoration:underline;">LOWENDLAGANI</a> &middot; <a href="mailto:support@openmi.space" style="color:inherit;text-decoration:underline;">support@openmi.space</a></span>` +
        `</div>` +
        `<div class="footer-links">${linksHtml}</div>`;
    });
  }

  function injectExtraVersionBadges(initialLabel) {
    // Append version badge to custom console sidebars (dashboard, provider, receipt, settings)
    const customSidebar = document.querySelector(".sidebar");
    if (customSidebar && !customSidebar.querySelector("[data-openmi-version]")) {
      const foot = document.createElement("div");
      foot.className = "openmi-custom-sidebar-version";
      foot.innerHTML = `<span class="openmi-version-badge" data-openmi-version>${initialLabel}</span>`;
      customSidebar.appendChild(foot);
    }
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
      const ext = tab.external ? ' target="_blank" rel="noopener noreferrer"' : "";
      return `<a href="${tab.href}" class="${cls}"${aria}${ext}>${tab.label}</a>`;
    }).join("");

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
          const ext = item.external ? ' target="_blank" rel="noopener noreferrer"' : "";
          const suffix = item.external ? ' <span aria-hidden="true">&#8599;</span>' : "";
          return `<a href="${item.href}" class="${cls}"${aria}${ext}>${item.label}${suffix}</a>`;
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
                `<div class="openmi-brand-sub">Terminal · Android · Web</div>` +
              `</div>` +
            `</a>` +
            `<nav class="openmi-side-nav">${groupsHtml}</nav>` +
          `</div>` +
          `<div class="openmi-sidebar-footer" style="flex-direction:column;align-items:stretch;gap:10px;">` +
            `<a href="/login?next=${encodeURIComponent(current)}" class="openmi-side-auth-link">Sign in / Account</a>` +
            `<span class="openmi-version-badge" data-openmi-version style="align-self:flex-start;">${initialLabel}</span>` +
          `</div>` +
        `</aside>`;
    } else {
      renderConsoleSidebarNav(current);
    }

    mount.innerHTML = topbarHtml + sidebarHtml;
    document.querySelectorAll("[data-openmi-starter-tokens]").forEach((el) => {
      el.textContent = OPENMI_CONFIG.STARTER_TOKENS_LABEL;
    });
    document.querySelectorAll("[data-openmi-starter-tokens-full]").forEach((el) => {
      el.textContent = OPENMI_CONFIG.STARTER_TOKENS_FULL;
    });
    renderUnifiedFooters(initialLabel);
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
