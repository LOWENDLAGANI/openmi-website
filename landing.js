(() => {
  const REF_STORAGE_KEY = "openmi_pending_ref_code";
  const DISCOUNTS_ENDPOINT =
    "https://umjlmqeghfrfpduhkits.supabase.co/functions/v1/discounts";

  // Single source of truth for landing-page versions and starter token allowance.
  // Kept in sync with /version.json at build time by scripts/assemble-dist.mjs
  // and refreshed at runtime from /version.json.
  const OPENMI_CONFIG = {
    cliVersion: "0.4.0",
    androidVersion: "1.7.2",
    starterTokens: "2M",
  };

  // Preserve legacy `/?code=XXXX-XXXX` device-login links by forwarding to `/verify`,
  // without hijacking Supabase OAuth PKCE `?code=<uuid>` callbacks.
  const params = new URLSearchParams(window.location.search);
  const urlCode = (params.get("code") || "").trim();
  if (/^[A-Z0-9]{4}-?[A-Z0-9]{4}$/i.test(urlCode)) {
    window.location.replace(`/verify${window.location.search}`);
    return;
  }
  const ref = (params.get("ref") || "").trim().toUpperCase();
  if (ref) {
    try {
      localStorage.setItem(REF_STORAGE_KEY, ref);
    } catch (_) {}
  }

  // Light/dark theme toggle (persisted across all pages under openmi_landing_theme)
  const THEME_STORAGE_KEY = "openmi_landing_theme";
  const themeBtn = document.getElementById("lp-theme-toggle");
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  const applyTheme = (theme) => {
    const isDark = theme === "dark";
    if (isDark) {
      document.documentElement.setAttribute("data-theme", "dark");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
    if (themeMeta) {
      themeMeta.setAttribute("content", isDark ? "#151513" : "#f8f6f1");
    }
    if (themeBtn) {
      themeBtn.setAttribute("aria-pressed", String(isDark));
      themeBtn.setAttribute("aria-label", isDark ? "Switch to light theme" : "Switch to dark theme");
    }
  };

  applyTheme(document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light");

  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      applyTheme(next);
      try {
        localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch (_) {}
    });
  }

  // Mobile navigation toggle
  const header = document.getElementById("lp-header");
  const menuBtn = document.getElementById("lp-menu-toggle");
  const nav = document.getElementById("lp-nav");
  if (header && menuBtn && nav) {
    const closeMenu = () => {
      header.classList.remove("is-menu-open");
      menuBtn.setAttribute("aria-expanded", "false");
    };

    menuBtn.addEventListener("click", () => {
      const open = header.classList.toggle("is-menu-open");
      menuBtn.setAttribute("aria-expanded", String(open));
    });

    nav.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", closeMenu);
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && header.classList.contains("is-menu-open")) {
        closeMenu();
        menuBtn.focus();
      }
    });
  }

  // Hero 3-tab visual showcase (click + ArrowLeft/ArrowRight keyboard nav)
  const tabs = Array.from(document.querySelectorAll("[data-showcase-tab]"));
  const panels = Array.from(document.querySelectorAll("[data-showcase-panel]"));
  if (tabs.length && panels.length) {
    const activateTab = (tab, moveFocus = false) => {
      const target = tab.getAttribute("data-showcase-tab");
      tabs.forEach((t) => {
        const active = t === tab;
        t.classList.toggle("is-active", active);
        t.setAttribute("aria-selected", String(active));
        t.setAttribute("tabindex", active ? "0" : "-1");
      });
      panels.forEach((panel) => {
        const match = panel.getAttribute("data-showcase-panel") === target;
        panel.classList.toggle("is-active", match);
        panel.hidden = !match;
      });
      if (moveFocus) tab.focus();
    };

    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => activateTab(tab, false));
      tab.addEventListener("keydown", (e) => {
        if (e.key === "ArrowRight") {
          e.preventDefault();
          activateTab(tabs[(index + 1) % tabs.length], true);
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          activateTab(tabs[(index - 1 + tabs.length) % tabs.length], true);
        }
      });
    });
  }

  // One-click copy for CLI install command
  async function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  }

  document.querySelectorAll("[data-copy]").forEach((btn) => {
    const defaultText = btn.textContent;
    let timer = null;
    btn.addEventListener("click", async () => {
      const value = btn.getAttribute("data-copy") || "";
      if (!value) return;
      try {
        await copyText(value);
        btn.classList.add("is-copied");
        btn.textContent = "Copied";
        clearTimeout(timer);
        timer = setTimeout(() => {
          btn.classList.remove("is-copied");
          btn.textContent = defaultText;
        }, 1800);
      } catch (_) {}
    });
  });

  // Apply versions & starter tokens from single config, then refresh from /version.json
  function formatVersion(v, fallback) {
    const clean = String(v || fallback).trim().replace(/^v/i, "");
    return `v${clean || fallback}`;
  }

  function applyMetadata(meta) {
    const cliLabel = formatVersion(meta.cli || meta.version, OPENMI_CONFIG.cliVersion);
    const androidLabel = formatVersion(meta.android, OPENMI_CONFIG.androidVersion);
    const starterTokens = String(meta.starter_tokens || OPENMI_CONFIG.starterTokens).trim();

    document.querySelectorAll("[data-openmi-version]").forEach((el) => {
      el.textContent = cliLabel;
    });
    document.querySelectorAll("[data-openmi-android-version]").forEach((el) => {
      el.textContent = androidLabel;
    });
    document.querySelectorAll("[data-openmi-starter-tokens]").forEach((el) => {
      el.textContent = starterTokens;
    });
  }

  function syncVersions() {
    applyMetadata({
      cli: OPENMI_CONFIG.cliVersion,
      android: OPENMI_CONFIG.androidVersion,
      starter_tokens: OPENMI_CONFIG.starterTokens,
    });

    if (typeof fetch !== "function") return;
    fetch("/version.json", { cache: "no-cache" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) applyMetadata(data);
      })
      .catch(() => {});
  }

  // Optional live GitHub star count across Openmi repos (fails silently to "GitHub ->")
  function syncGithubStars() {
    const el = document.getElementById("gh-stars-label");
    if (!el || typeof fetch !== "function") return;
    const repos = [
      "LOWENDLAGANI/Openmi-cli",
      "LOWENDLAGANI/Openmi-Android",
    ];
    Promise.all(
      repos.map((r) =>
        fetch(`https://api.github.com/repos/${r}`, { headers: { Accept: "application/vnd.github+json" } })
          .then((res) => (res.ok ? res.json() : null))
          .catch(() => null),
      ),
    ).then((results) => {
      const total = results.reduce((sum, item) => sum + (Number(item?.stargazers_count) || 0), 0);
      if (total > 0) {
        el.textContent = `${total} stars on GitHub →`;
      }
    });
  }

  // Public global-discount preview for the landing pricing ledger (anonymous "from" prices).
  function formatMyrDisplay(value) {
    const n = Math.round(Number(value) * 100) / 100;
    if (!Number.isFinite(n)) return "0";
    return Number.isInteger(n) ? String(n) : n.toFixed(2);
  }

  function applyPricingDiscounts(pricing) {
    const plans =
      pricing && typeof pricing.plans === "object" && !Array.isArray(pricing.plans)
        ? pricing.plans
        : {};
    document.querySelectorAll("[data-price-plan]").forEach((el) => {
      const planId = el.getAttribute("data-price-plan");
      const base = Number(el.getAttribute("data-base-price") || 0);
      const period = el.getAttribute("data-price-period") || "";
      const d = plans[planId];
      const percent = Number(d?.percent ?? 0);
      const final = Number(d?.final_myr);

      if (!d || !Number.isFinite(percent) || percent <= 0 || !Number.isFinite(final)) {
        el.classList.remove("has-discount");
        el.removeAttribute("title");
        if (base > 0) {
          el.innerHTML = `RM ${formatMyrDisplay(base)} <span>${period}</span>`;
        }
        return;
      }

      const baseNum = Number.isFinite(Number(d.base_myr)) ? Number(d.base_myr) : base;
      const pctText = percent.toFixed(2).replace(/\.?0+$/, "");
      const cond = d.first_purchase_only
        ? "First purchase only"
        : d.expires_at
          ? "Limited-time offer"
          : "Discount applied";
      const endDate = d.expires_at ? new Date(d.expires_at) : null;
      const endText =
        endDate && !Number.isNaN(endDate.getTime()) ? ` until ${endDate.toLocaleDateString()}` : "";
      el.classList.add("has-discount");
      el.title = `${cond}: ${pctText}% off${endText}`;
      el.innerHTML =
        `<span class="price-off">-${pctText}%</span>RM ${formatMyrDisplay(final)} ` +
        `<span class="price-was">RM ${formatMyrDisplay(baseNum)}</span> <span>${period}</span>`;
    });
  }

  function syncPricingDiscounts() {
    if (typeof fetch !== "function") return;
    fetch(DISCOUNTS_ENDPOINT, {
      headers: { Accept: "application/json" },
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) applyPricingDiscounts(data);
      })
      .catch(() => {});
  }

  syncVersions();
  syncGithubStars();
  syncPricingDiscounts();
})();
