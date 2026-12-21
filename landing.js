(() => {
  const REF_STORAGE_KEY = "openmi_pending_ref_code";
  const MODELS_STATUS_ENDPOINT = "https://umjlmqeghfrfpduhkits.supabase.co/functions/v1/models";

  // Single source of truth for landing-page versions and starter token allowance.
  // Kept in sync with /version.json at build time by scripts/assemble-dist.mjs
  // and refreshed at runtime from /version.json.
  const OPENMI_CONFIG = {
    cliVersion: "0.3.28",
    androidVersion: "1.5.2",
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

  // Optional subtle light/dark theme toggle (light warm parchment is default)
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

  // Mobile navigation toggle (reuses .lp-nav without duplicate links)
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

  // Live Shared Free Pool Pill (fetches /functions/v1/models with clean fallback)
  function isFreePoolModel(m) {
    if (!m || typeof m !== "object") return false;
    if (m.free_unlimited === true) return true;
    const label = `${m.display_name || ""} ${m.label || ""}`.toLowerCase();
    return label.includes("openmi free");
  }

  function computeFreePoolPercentage(payload) {
    if (!payload) return null;

    if (!Array.isArray(payload) && typeof payload === "object") {
      const direct =
        payload.free_pool_availability_pct ??
        payload.availability_pct ??
        payload.capacity_pct;
      if (typeof direct === "number" && Number.isFinite(direct)) {
        return Math.max(0, Math.min(100, Math.round(direct)));
      }
    }

    const list = Array.isArray(payload)
      ? payload
      : Array.isArray(payload.models)
        ? payload.models
        : Array.isArray(payload.data)
          ? payload.data
          : null;

    if (!list) return null;

    const freeModels = list.filter(isFreePoolModel);
    if (freeModels.length === 0) return 0;

    for (const m of freeModels) {
      const direct =
        m.availability_pct ?? m.free_pool_availability_pct ?? m.capacity_pct;
      if (typeof direct === "number" && Number.isFinite(direct)) {
        return Math.max(0, Math.min(100, Math.round(direct)));
      }
    }

    let totalSlots = 0;
    let activeSlots = 0;

    for (const m of freeModels) {
      const pool = Array.isArray(m.free_pool_models)
        ? m.free_pool_models.filter((item) => item && typeof item.id === "string" && item.id.trim())
        : [];
      if (pool.length > 0) {
        const hasExplicitFlags = pool.some((item) => typeof item.active === "boolean");
        totalSlots += pool.length;
        activeSlots += hasExplicitFlags
          ? pool.filter((item) => item.active === true).length
          : pool.length;
      } else {
        totalSlots += 1;
        activeSlots += 1;
      }
    }

    if (totalSlots === 0) return 0;
    return Math.max(0, Math.min(100, Math.round((activeSlots / totalSlots) * 100)));
  }

  async function fetchFreePoolAvailability(endpoint = MODELS_STATUS_ENDPOINT) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 7000) : null;
    try {
      const res = await fetch(endpoint, {
        cache: "no-store",
        signal: controller ? controller.signal : undefined,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const pct = computeFreePoolPercentage(data);
      if (pct === null) throw new Error("Unrecognized payload");
      return { ok: true, pct };
    } catch (_) {
      return { ok: false, pct: null };
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  function renderPoolPill(state) {
    const pillDot = document.getElementById("starter-pool-dot");
    const pillText = document.getElementById("starter-pool-text");
    if (!pillDot || !pillText) return;

    pillDot.classList.remove("is-live", "is-degraded", "is-offline", "is-loading");
    if (state.status === "loading") {
      pillDot.classList.add("is-loading");
      pillText.textContent = "Free pool: checking…";
    } else if (state.status === "unavailable") {
      pillDot.classList.add("is-offline");
      pillText.textContent = "Free pool status";
    } else {
      pillText.textContent = `Free pool: ${state.pct}% available`;
      if (state.pct >= 70) {
        pillDot.classList.add("is-live");
      } else if (state.pct > 0) {
        pillDot.classList.add("is-degraded");
      } else {
        pillDot.classList.add("is-offline");
      }
    }
  }

  async function initFreePoolPill() {
    renderPoolPill({ status: "loading" });
    const result = await fetchFreePoolAvailability();
    if (result.ok) {
      renderPoolPill({ status: "live", pct: result.pct });
    } else {
      renderPoolPill({ status: "unavailable" });
    }
  }

  window.OpenmiFreePool = {
    endpoint: MODELS_STATUS_ENDPOINT,
    fetchAvailability: fetchFreePoolAvailability,
    refresh: initFreePoolPill,
  };

  syncVersions();
  initFreePoolPill();
})();
