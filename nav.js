(function () {
  const DEFAULT_VERSION = "1.7.4";
  const DEFAULT_ANDROID_VERSION = "1.7.2";
  const DEFAULT_DESKTOP_VERSION = "1.7.4";
  const DEFAULT_DESKTOP_EXE_URL = "https://github.com/LOWENDLAGANI/Openmi-Desktop/releases/download/v1.7.4/Openmi-Desktop-Setup-1.7.4-x64.exe";
  const THEME_STORAGE_KEY = "openmi_landing_theme";

  // Apply persisted dark mode immediately before paint to keep theme synced across all pages
  function applyTheme(theme) {
    const isDark = theme === "dark";
    if (isDark) {
      document.documentElement.setAttribute("data-theme", "dark");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute("content", isDark ? "#151513" : "#f8f6f1");
    }
    const themeBtn = document.getElementById("om-theme-toggle");
    if (themeBtn) {
      themeBtn.setAttribute("aria-pressed", String(isDark));
      themeBtn.setAttribute("aria-label", isDark ? "Switch to light theme" : "Switch to dark theme");
    }
  }

  try {
    if (localStorage.getItem(THEME_STORAGE_KEY) === "dark") {
      document.documentElement.setAttribute("data-theme", "dark");
    }
  } catch (_) {}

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

  if (!document.querySelector('script[src^="/error-reporter.js"]')) {
    const reporter = document.createElement("script");
    reporter.src = "/error-reporter.js";
    reporter.defer = true;
    document.head.appendChild(reporter);
  }

  // Auto-load unified Openmi Motion system (View Transitions, Spring, Morph, Stagger)
  if (!document.querySelector('link[href^="/motion.css"]')) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/motion.css";
    document.head.appendChild(link);
  }
  if (!window.OpenmiMotion && !document.querySelector('script[src^="/motion.js"]')) {
    const ms = document.createElement("script");
    ms.src = "/motion.js";
    ms.defer = true;
    document.head.appendChild(ms);
  }

  // Auto-load First-Time Top-Up Promo bar
  if (!document.querySelector('link[href^="/promo-banner.css"]')) {
    const fl = document.createElement("link");
    fl.rel = "stylesheet";
    fl.href = "/promo-banner.css?v=20261230a";
    document.head.appendChild(fl);
  }
  if (!window.__openmiPromoBannerMounted && !document.querySelector('script[src^="/promo-banner.js"]')) {
    const fs = document.createElement("script");
    fs.src = "/promo-banner.js?v=20261230a";
    fs.defer = true;
    document.head.appendChild(fs);
  }

  // Unified editorial header links (matches Home and /models)
  const HEADER_LINKS = [
    { label: "Models", href: "/models", match: ["/models"] },
    { label: "Pricing", href: "/pay", match: ["/pay", "/pricing"] },
    { label: "Download", href: "/download", match: ["/download"] },
    { label: "Docs", href: "/docs", match: ["/docs"] },
    { label: "Dashboard", href: "/dashboard", match: ["/dashboard"] },
  ];

  const DRAWER_SECONDARY = [
    { label: "Providers (BYOK)", href: "/provider", match: ["/provider"] },
    { label: "Changelog", href: "/changelog", match: ["/changelog"] },
    { label: "System Status", href: "/status", match: ["/status"] },
    { label: "Support", href: "/support", match: ["/support"] },
    { label: "GitHub", href: "https://github.com/LOWENDLAGANI", match: [], external: true },
  ];

  const SIDEBAR_GROUPS = [
    {
      label: "Workspace",
      items: [
        { label: "Dashboard", href: "/dashboard", match: ["/dashboard"] },
        { label: "Providers (BYOK)", href: "/provider", match: ["/provider"] },
        { label: "Receipts", href: "/receipt", match: ["/receipt"] },
        { label: "Settings", href: "/settings", match: ["/settings"] },
      ],
    },
    {
      label: "Product",
      items: [
        { label: "Home", href: "/", match: ["/"] },
        { label: "Web Repo Chat", href: "/try", match: ["/try", "/analyze"] },
        { label: "Download", href: "/download", match: ["/download"] },
        { label: "Pricing", href: "/pay", match: ["/pay", "/pricing"] },
        { label: "Models", href: "/models", match: ["/models"] },
        { label: "Docs", href: "/docs", match: ["/docs"] },
      ],
    },
    {
      label: "Links",
      items: [
        { label: "Changelog", href: "/changelog", match: ["/changelog"] },
        { label: "Status", href: "/status", match: ["/status"] },
        { label: "Support", href: "/support", match: ["/support"] },
        { label: "GitHub", href: "https://github.com/LOWENDLAGANI", match: [], external: true },
      ],
    },
  ];

  const FOOTER_COLUMNS = [
    {
      heading: "Product",
      links: [
        { label: "Try on a repo", href: "/try" },
        { label: "Download", href: "/download" },
        { label: "Models", href: "/models" },
        { label: "Pricing", href: "/pay" },
      ],
    },
    {
      heading: "Resources",
      links: [
        { label: "Documentation", href: "/docs" },
        { label: "Features", href: "/features" },
        { label: "Changelog", href: "/changelog" },
        { label: "System Status", href: "/status" },
        { label: "Support", href: "/support" },
      ],
    },
    {
      heading: "Account",
      links: [
        { label: "Sign in", href: "/login" },
        { label: "Dashboard", href: "/dashboard" },
        { label: "Providers (BYOK)", href: "/provider" },
        { label: "Receipts", href: "/receipt" },
      ],
    },
    {
      heading: "Legal",
      links: [
        { label: "GitHub", href: "https://github.com/LOWENDLAGANI", external: true },
        { label: "Privacy", href: "/privacy" },
        { label: "Terms", href: "/terms" },
        { label: "Refund Policy", href: "/refund-policy" },
      ],
    },
  ];

  const LOGO_SVG =
    `<svg viewBox="0 0 100 100" fill="currentColor" aria-hidden="true">` +
      `<path fill-rule="evenodd" d="M54.3 11.2A37.5 38.8 0 1 0 54.3 88.8A37.5 38.8 0 1 0 54.3 11.2ZM54.3 23.4A21.7 26.6 0 1 1 54.3 76.6A21.7 26.6 0 1 1 54.3 23.4Z"/>` +
      `<rect x="8" y="36.2" width="78" height="13.8"/>` +
    `</svg>`;

  const THEME_ICONS_SVG =
    `<svg class="icon-moon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
      `<path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z"/>` +
    `</svg>` +
    `<svg class="icon-sun" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
      `<circle cx="12" cy="12" r="4"/>` +
      `<path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>` +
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

  function applyDesktopExeUrl(url) {
    if (!url) return;
    document.querySelectorAll("[data-openmi-desktop-download]").forEach((el) => {
      el.setAttribute("href", url);
      el.removeAttribute("target");
    });
  }

  function applyVersion(versionText, androidVersionText, desktopVersionText, desktopExeUrl) {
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
    applyDesktopExeUrl(desktopExeUrl || DEFAULT_DESKTOP_EXE_URL);
  }

  let desktopReleasePromise = null;
  let desktopReleaseResolved = false;

  function syncLatestDesktopRelease() {
    if (desktopReleasePromise) return desktopReleasePromise;
    if (typeof fetch !== "function") {
      desktopReleaseResolved = true;
      return Promise.resolve(DEFAULT_DESKTOP_EXE_URL);
    }
    const cacheKey = "openmi_latest_desktop_release_v1";
    try {
      const cached = JSON.parse(sessionStorage.getItem(cacheKey) || "null");
      if (cached && cached.tag && cached.exeUrl && Date.now() - cached.ts < 5 * 60 * 1000) {
        const label = formatVersion(cached.tag);
        document.querySelectorAll("[data-openmi-desktop-version]").forEach((el) => {
          el.textContent = label;
        });
        applyDesktopExeUrl(cached.exeUrl);
        desktopReleaseResolved = true;
        desktopReleasePromise = Promise.resolve(cached.exeUrl);
        return desktopReleasePromise;
      }
    } catch (_) {}

    desktopReleasePromise = fetch("https://api.github.com/repos/LOWENDLAGANI/Openmi-Desktop/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((rel) => {
        const tag = rel && typeof rel.tag_name === "string" ? rel.tag_name.trim() : "";
        const assets = Array.isArray(rel && rel.assets) ? rel.assets : [];
        const exeAsset = assets.find(
          (a) => typeof a?.name === "string" && a.name.toLowerCase().endsWith(".exe") && typeof a?.browser_download_url === "string",
        );
        const exeUrl = exeAsset ? exeAsset.browser_download_url : "";
        if (tag) {
          const label = formatVersion(tag);
          document.querySelectorAll("[data-openmi-desktop-version]").forEach((el) => {
            el.textContent = label;
          });
        }
        if (exeUrl) {
          applyDesktopExeUrl(exeUrl);
        }
        if (tag && exeUrl) {
          try {
            sessionStorage.setItem(cacheKey, JSON.stringify({ tag, exeUrl, ts: Date.now() }));
          } catch (_) {}
        }
        desktopReleaseResolved = true;
        return exeUrl || DEFAULT_DESKTOP_EXE_URL;
      })
      .catch(() => {
        desktopReleaseResolved = true;
        return DEFAULT_DESKTOP_EXE_URL;
      });
    return desktopReleasePromise;
  }

  function bindDesktopDownloadLinks() {
    document.querySelectorAll("[data-openmi-desktop-download]").forEach((el) => {
      if (el.dataset.desktopBound === "1") return;
      el.dataset.desktopBound = "1";
      el.addEventListener("click", (event) => {
        if (desktopReleaseResolved) return;
        event.preventDefault();
        const fallback = el.getAttribute("href") || DEFAULT_DESKTOP_EXE_URL;
        const timeout = new Promise((resolve) => setTimeout(() => resolve(fallback), 2500));
        Promise.race([syncLatestDesktopRelease(), timeout]).then((url) => {
          window.location.href = url || fallback;
        });
      });
    });
  }

  function syncLatestAndroidRelease() {
    if (typeof fetch !== "function") return;
    const cacheKey = "openmi_latest_android_release_v1";
    try {
      const cached = JSON.parse(sessionStorage.getItem(cacheKey) || "null");
      if (cached && cached.tag && Date.now() - cached.ts < 5 * 60 * 1000) {
        const label = formatVersion(cached.tag);
        document.querySelectorAll("[data-openmi-android-version]").forEach((el) => {
          el.textContent = label;
        });
        return;
      }
    } catch (_) {}
    fetch("https://api.github.com/repos/LOWENDLAGANI/Openmi-Android/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((rel) => {
        const tag = rel && typeof rel.tag_name === "string" ? rel.tag_name.trim() : "";
        if (!tag) return;
        try {
          sessionStorage.setItem(cacheKey, JSON.stringify({ tag, ts: Date.now() }));
        } catch (_) {}
        const label = formatVersion(tag);
        document.querySelectorAll("[data-openmi-android-version]").forEach((el) => {
          el.textContent = label;
        });
      })
      .catch(() => {});
  }

  function syncVersionFromConfig() {
    bindDesktopDownloadLinks();
    if (typeof fetch !== "function") return;
    fetch("/version.json", { cache: "no-cache" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && (data.version || data.android || data.desktop || data.desktop_exe_url)) {
          applyVersion(
            data.desktop || data.version || DEFAULT_VERSION,
            data.android || DEFAULT_ANDROID_VERSION,
            data.desktop || DEFAULT_DESKTOP_VERSION,
            data.desktop_exe_url || DEFAULT_DESKTOP_EXE_URL,
          );
        }
      })
      .catch(() => {})
      .finally(() => {
        syncLatestAndroidRelease();
        syncLatestDesktopRelease();
      });
  }

  function renderConsoleSidebarNav(current) {
    const sidebar = document.querySelector(".sidebar");
    if (!sidebar) return;
    const brandSub = sidebar.querySelector(".brand-sub");
    if (brandSub) {
      brandSub.textContent = "Desktop · Android · Web";
    }
    const sideNav = sidebar.querySelector(".side-nav");
    if (sideNav) {
      sideNav.innerHTML = SIDEBAR_GROUPS.map((group, idx) => {
        const labelStyle = idx > 0 ? ' style="margin-top:8px;"' : "";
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
      authWrap.innerHTML = `<a href="/login?next=${encodeURIComponent(current)}" class="openmi-side-auth-link">Sign in</a>`;
      sidebar.appendChild(authWrap);
    }
  }

  function renderUnifiedFooters() {
    const colsHtml = FOOTER_COLUMNS.map((col) => {
      const links = col.links.map((link) => {
        const extra = link.external ? ' target="_blank" rel="noopener noreferrer"' : "";
        const suffix = link.external ? ' <span aria-hidden="true">&#8599;</span>' : "";
        return `<li><a href="${link.href}"${extra}>${link.label}${suffix}</a></li>`;
      }).join("");
      return `<div class="om-foot-col"><div class="om-foot-heading">${col.heading}</div><ul class="om-foot-list">${links}</ul></div>`;
    }).join("");

    document.querySelectorAll("footer.site-footer").forEach((footer) => {
      let inner = footer.querySelector(".footer-inner");
      if (!inner) {
        inner = document.createElement("div");
        inner.className = "container footer-inner";
        footer.appendChild(inner);
      }
      inner.innerHTML =
        `<div class="om-foot-grid">` +
          `<div class="om-foot-brand">` +
            `<a href="/" class="openmi-brand" aria-label="Openmi Home">` +
              `<span class="openmi-brand-mark" aria-hidden="true">${LOGO_SVG}</span>` +
              `<span class="openmi-brand-title">Openmi</span>` +
            `</a>` +
            `<p class="om-foot-tagline">Making for everyone</p>` +
            `<p class="om-foot-meta"><a href="https://github.com/LOWENDLAGANI" target="_blank" rel="noopener noreferrer">LOWENDLAGANI</a> &middot; <a href="mailto:support@openmi.space">support@openmi.space</a></p>` +
          `</div>` +
          `<div class="om-foot-cols">${colsHtml}</div>` +
        `</div>`;
    });
  }

  function injectExtraVersionBadges(initialLabel) {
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

    const desktopLinksHtml = HEADER_LINKS.map((item) => {
      const isActive = isRouteActive(current, item.match);
      const cls = isActive ? "om-nav-link is-active" : "om-nav-link";
      const aria = isActive ? ' aria-current="page"' : "";
      return `<a href="${item.href}" class="${cls}"${aria}>${item.label}</a>`;
    }).join("");

    const drawerPrimaryHtml = HEADER_LINKS.map((item) => {
      const isActive = isRouteActive(current, item.match);
      const cls = isActive ? "om-drawer-link is-active" : "om-drawer-link";
      const aria = isActive ? ' aria-current="page"' : "";
      return `<a href="${item.href}" class="${cls}"${aria}>${item.label}</a>`;
    }).join("");

    const drawerSecondaryHtml = DRAWER_SECONDARY.map((item) => {
      const isActive = isRouteActive(current, item.match);
      const cls = isActive ? "om-drawer-link is-active" : "om-drawer-link";
      const aria = isActive ? ' aria-current="page"' : "";
      const ext = item.external ? ' target="_blank" rel="noopener noreferrer"' : "";
      const suffix = item.external ? ' <span aria-hidden="true">&#8599;</span>' : "";
      return `<a href="${item.href}" class="${cls}"${aria}${ext}>${item.label}${suffix}</a>`;
    }).join("");

    const headerClass = hasCustomSidebar ? "openmi-topbar openmi-topbar-console" : "openmi-topbar";

    const topbarHtml =
      `<header class="${headerClass}">` +
        `<div class="openmi-topbar-inner">` +
          `<div class="om-header-left">` +
            `<a href="/" class="openmi-brand" aria-label="Openmi Home">` +
              `<span class="openmi-brand-mark" aria-hidden="true">${LOGO_SVG}</span>` +
              `<span class="openmi-brand-title">Openmi</span>` +
            `</a>` +
          `</div>` +
          `<div class="om-header-right">` +
            `<nav class="om-desktop-nav" aria-label="Primary navigation">${desktopLinksHtml}</nav>` +
            `<div class="om-header-actions">` +
              `<a href="/try" class="om-nav-cta">Try on a repo</a>` +
              `<button type="button" class="om-icon-btn om-theme-btn" id="om-theme-toggle" aria-label="Switch to dark theme" aria-pressed="false" title="Toggle theme">` +
                `${THEME_ICONS_SVG}` +
              `</button>` +
              `<button type="button" class="om-icon-btn om-menu-btn" id="om-menu-toggle" aria-label="Open navigation menu" aria-expanded="false" aria-controls="om-mobile-drawer">` +
                `<svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true">` +
                  `<path d="M2.5 5H15.5M2.5 9H15.5M2.5 13H15.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>` +
                `</svg>` +
              `</button>` +
            `</div>` +
          `</div>` +
        `</div>` +
        `<div class="om-mobile-drawer" id="om-mobile-drawer" hidden>` +
          `<div class="om-drawer-inner">` +
            `<div class="om-drawer-group">` +
              `<div class="om-drawer-label">Product</div>` +
              `${drawerPrimaryHtml}` +
            `</div>` +
            `<div class="om-drawer-group">` +
              `<div class="om-drawer-label">More</div>` +
              `${drawerSecondaryHtml}` +
            `</div>` +
            `<div class="om-drawer-actions">` +
              `<a href="/try" class="om-drawer-cta">Try on a repo</a>` +
              `<a href="/login?next=${encodeURIComponent(current)}" class="om-drawer-signin">Sign in</a>` +
            `</div>` +
          `</div>` +
        `</div>` +
      `</header>`;

    if (hasCustomSidebar) {
      renderConsoleSidebarNav(current);
    }

    mount.innerHTML = topbarHtml;

    // Bind theme toggle synced with Home & /models
    applyTheme(document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light");
    const themeBtn = document.getElementById("om-theme-toggle");
    if (themeBtn) {
      themeBtn.addEventListener("click", () => {
        const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
        applyTheme(next);
        try {
          localStorage.setItem(THEME_STORAGE_KEY, next);
        } catch (_) {}
      });
    }

    const toggleBtn = document.getElementById("om-menu-toggle");
    const drawer = document.getElementById("om-mobile-drawer");
    if (toggleBtn && drawer) {
      toggleBtn.addEventListener("click", () => {
        const isOpen = !drawer.hasAttribute("hidden");
        if (isOpen) {
          drawer.setAttribute("hidden", "");
          toggleBtn.setAttribute("aria-expanded", "false");
        } else {
          drawer.removeAttribute("hidden");
          toggleBtn.setAttribute("aria-expanded", "true");
        }
      });
    }

    document.querySelectorAll("[data-openmi-starter-tokens]").forEach((el) => {
      el.textContent = OPENMI_CONFIG.STARTER_TOKENS_LABEL;
    });
    document.querySelectorAll("[data-openmi-starter-tokens-full]").forEach((el) => {
      el.textContent = OPENMI_CONFIG.STARTER_TOKENS_FULL;
    });
    renderUnifiedFooters();
    injectExtraVersionBadges(initialLabel);
    syncVersionFromConfig();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", renderNav);
  } else {
    renderNav();
  }
})();
