(() => {
  const REF_STORAGE_KEY = "openmi_pending_ref_code";
  const MODELS_STATUS_ENDPOINT = "https://umjlmqeghfrfpduhkits.supabase.co/functions/v1/models";
  const DEFAULT_CLI_VERSION = "0.3.28";
  const DEFAULT_ANDROID_VERSION = "1.5.1";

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

  // Mobile navigation drawer
  const menuBtn = document.getElementById("lp-menu-toggle");
  const drawer = document.getElementById("lp-mobile-drawer");
  if (menuBtn && drawer) {
    const closeDrawer = () => {
      drawer.setAttribute("hidden", "");
      menuBtn.setAttribute("aria-expanded", "false");
    };
    menuBtn.addEventListener("click", () => {
      const isOpen = !drawer.hasAttribute("hidden");
      if (isOpen) {
        closeDrawer();
      } else {
        drawer.removeAttribute("hidden");
        menuBtn.setAttribute("aria-expanded", "true");
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !drawer.hasAttribute("hidden")) {
        closeDrawer();
        menuBtn.focus();
      }
    });
  }

  // Product showcase tabs (click + keyboard navigation)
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

  // One-click copy for install commands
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

  // Sync platform versions strictly onto platform cards/rows from /version.json
  function formatVersion(v, fallback) {
    const clean = String(v || fallback).trim().replace(/^v/i, "");
    return `v${clean || fallback}`;
  }

  function syncVersions() {
    if (typeof fetch !== "function") return;
    fetch("/version.json", { cache: "no-cache" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data) return;
        const cliLabel = formatVersion(data.cli || data.version, DEFAULT_CLI_VERSION);
        const androidLabel = formatVersion(data.android, DEFAULT_ANDROID_VERSION);
        document.querySelectorAll("[data-openmi-version]").forEach((el) => {
          el.textContent = cliLabel;
        });
        document.querySelectorAll("[data-openmi-android-version]").forEach((el) => {
          el.textContent = androidLabel;
        });
      })
      .catch(() => {});
  }

  // Shared Free Pool Availability Meter (live /functions/v1/models)
  function isFreePoolModel(m) {
    if (!m || typeof m !== "object") return false;
    if (m.free_unlimited === true) return true;
    const label = `${m.display_name || ""} ${m.label || ""}`.toLowerCase();
    return label.includes("openmi free");
  }

  function computeFreePoolPercentage(payload) {
    if (!payload) return null;

    // Support explicit availability percentage if the backend exposes one directly.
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

  function renderPoolMeter(state) {
    const dot = document.getElementById("pool-status-dot");
    const valueEl = document.getElementById("pool-status-value");
    const barEl = document.getElementById("pool-bar-fill");
    const trackEl = document.getElementById("pool-bar-track");
    const pillDot = document.getElementById("starter-pool-dot");
    const pillText = document.getElementById("starter-pool-text");

    if (pillDot && pillText) {
      pillDot.classList.remove("is-live", "is-degraded", "is-offline", "is-loading");
      if (state.status === "loading") {
        pillDot.classList.add("is-loading");
        pillText.textContent = "Free pool: …";
      } else if (state.status === "unavailable") {
        pillDot.classList.add("is-offline");
        pillText.textContent = "Free pool";
      } else {
        pillText.textContent = `Free pool: ${state.pct}%`;
        if (state.pct >= 70) {
          pillDot.classList.add("is-live");
        } else if (state.pct > 0) {
          pillDot.classList.add("is-degraded");
        } else {
          pillDot.classList.add("is-offline");
        }
      }
    }

    if (!dot || !valueEl || !barEl || !trackEl) return;

    dot.classList.remove("is-live", "is-degraded", "is-offline", "is-loading");
    barEl.classList.remove("is-degraded", "is-offline");
    valueEl.classList.remove("is-muted");

    if (state.status === "loading") {
      dot.classList.add("is-loading");
      valueEl.classList.add("is-muted");
      valueEl.textContent = "Checking live capacity...";
      barEl.style.width = "0%";
      trackEl.removeAttribute("aria-valuenow");
      return;
    }

    if (state.status === "unavailable") {
      dot.classList.add("is-offline");
      barEl.classList.add("is-offline");
      valueEl.classList.add("is-muted");
      valueEl.textContent = "Status temporarily unavailable";
      barEl.style.width = "0%";
      trackEl.removeAttribute("aria-valuenow");
      return;
    }

    const pct = state.pct;
    valueEl.textContent = `${pct}% available`;
    barEl.style.width = `${pct}%`;
    trackEl.setAttribute("aria-valuenow", String(pct));

    if (pct >= 70) {
      dot.classList.add("is-live");
    } else if (pct > 0) {
      dot.classList.add("is-degraded");
      barEl.classList.add("is-degraded");
    } else {
      dot.classList.add("is-offline");
      barEl.classList.add("is-offline");
    }
  }

  async function initFreePoolMeter() {
    renderPoolMeter({ status: "loading" });
    const result = await fetchFreePoolAvailability();
    if (result.ok) {
      renderPoolMeter({ status: "live", pct: result.pct });
    } else {
      renderPoolMeter({ status: "unavailable" });
    }
  }

  window.OpenmiFreePool = {
    endpoint: MODELS_STATUS_ENDPOINT,
    fetchAvailability: fetchFreePoolAvailability,
    refresh: initFreePoolMeter,
  };

  syncVersions();
  initFreePoolMeter();
})();
