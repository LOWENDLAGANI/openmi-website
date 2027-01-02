(() => {
  const SUPABASE_URL = "https://umjlmqeghfrfpduhkits.supabase.co";
  const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_5VfWWlMRio4X-dCfq8IZnw_oYPbh6db";
  const MODELS_ENDPOINT = `${SUPABASE_URL}/functions/v1/models`;
  const MODELS_CONFIG_ENDPOINT = `${SUPABASE_URL}/rest/v1/rpc/get_models_page_config`;
  const MODEL_POLICIES_ENDPOINT = `${SUPABASE_URL}/rest/v1/rpc/get_model_agent_policies`;
  const PROXY_MODELS_ENDPOINT = `${SUPABASE_URL}/rest/v1/proxy_models?select=model_id,display_name,description,category,context_window,prompt_price_per_1m,completion_price_per_1m,sort_order&is_enabled=eq.true&order=sort_order.asc,display_name.asc`;
  const POLL_INTERVAL_MS = 30000;

  const $ = (id) => document.getElementById(id);

  const state = {
    models: [],
    apiModels: [],
    apiModelsLoaded: false,
    mainAgentOnlyIds: new Set(),
    freePoolMeterVisible: true,
    tier: "all",
    isFetching: false,
    pollTimer: null,
  };

  function escapeHtml(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function isOpenmiFreeModel(m) {
    if (!m || typeof m !== "object") return false;
    if (m.free_unlimited === true) return true;
    const label = `${m.display_name || ""} ${m.label || ""}`.toLowerCase();
    return label.includes("openmi free");
  }

  function normalizeModelName(m) {
    if (isOpenmiFreeModel(m)) return "Openmi Free";
    const raw = String(m.display_name || m.label || m.id || "").trim();
    return raw.replace(/\bgpt\b/gi, "GPT");
  }

  function getPublicModelId(m) {
    if (isOpenmiFreeModel(m)) return "openmi-free";
    return String(m.id || "").trim();
  }

  function inferProvider(m) {
    if (isOpenmiFreeModel(m)) return "Openmi";
    const clean = String(m.id || "").trim();
    if (!clean) return "Openmi";
    if (clean.includes("/")) {
      const prefix = clean.split("/")[0].toLowerCase();
      const map = {
        openai: "OpenAI",
        anthropic: "Anthropic",
        google: "Google",
        deepseek: "DeepSeek",
        "meta-llama": "Meta",
        meta: "Meta",
        mistralai: "Mistral",
        mistral: "Mistral",
        qwen: "Qwen",
        xai: "xAI",
        "x-ai": "xAI",
        cohere: "Cohere",
        perplexity: "Perplexity",
        moonshotai: "Moonshot",
        minimax: "MiniMax",
        "z-ai": "Z.ai",
        zhipu: "Zhipu",
        groq: "Groq",
        nvidia: "NVIDIA",
      };
      return map[prefix] || prefix.charAt(0).toUpperCase() + prefix.slice(1);
    }
    const lower = clean.toLowerCase();
    if (lower.startsWith("openmi")) return "Openmi";
    if (lower.startsWith("gpt-") || lower.startsWith("o1") || lower.startsWith("o3") || lower.startsWith("o4")) return "OpenAI";
    if (lower.startsWith("claude")) return "Anthropic";
    if (lower.startsWith("gemini")) return "Google";
    if (lower.startsWith("deepseek")) return "DeepSeek";
    if (lower.startsWith("qwen")) return "Qwen";
    if (lower.startsWith("llama")) return "Meta";
    if (lower.startsWith("mistral") || lower.startsWith("codestral") || lower.startsWith("devstral")) return "Mistral";
    if (lower.startsWith("grok")) return "xAI";
    if (lower.startsWith("glm")) return "Zhipu";
    if (lower.startsWith("kimi") || lower.startsWith("moonshot")) return "Moonshot";
    if (lower.startsWith("minimax")) return "MiniMax";
    return "Openmi";
  }

  function getTierMeta(m) {
    if (isOpenmiFreeModel(m)) {
      return { filterKey: "free", label: "Free", cls: "is-free", rank: 0 };
    }
    if (m.ultra_only || m.paid_only) {
      return { filterKey: "pro", label: "Pro", cls: "is-pro", rank: 2 };
    }
    if (Number(m.token_multiplier) === 0) {
      return { filterKey: "free", label: "Free", cls: "is-free", rank: 0 };
    }
    return { filterKey: "free", label: "Starter", cls: "is-starter", rank: 1 };
  }

  function formatContext(n) {
    const v = Number(n) || 128000;
    if (v >= 1000000) {
      const m = parseFloat((v / 1000000).toFixed(2));
      return `${m}M`;
    }
    if (v >= 1000) {
      return `${Math.round(v / 1000)}K`;
    }
    return String(v);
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

    const freeModels = list.filter(isOpenmiFreeModel);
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

  function renderPoolStrip(poolState) {
    const dot = $("pool-dot");
    const bar = $("pool-bar-fill");
    const track = $("pool-bar-track");
    const pctEl = $("pool-pct");
    const badge = $("pool-badge");
    if (!dot || !bar || !track || !pctEl || !badge) return;

    dot.classList.remove("is-loading", "is-available", "is-busy", "is-limited", "is-unavailable");
    bar.classList.remove("is-busy", "is-limited", "is-unavailable");
    badge.classList.remove("is-available", "is-busy", "is-limited", "is-hidden");
    pctEl.classList.remove("is-muted");

    if (poolState.status === "loading") {
      dot.classList.add("is-loading");
      pctEl.classList.add("is-muted");
      pctEl.textContent = "Checking...";
      bar.style.width = "0%";
      track.removeAttribute("aria-valuenow");
      badge.classList.add("is-hidden");
      return;
    }

    if (poolState.status === "unavailable") {
      dot.classList.add("is-unavailable");
      bar.classList.add("is-unavailable");
      pctEl.classList.add("is-muted");
      pctEl.textContent = "Unavailable";
      bar.style.width = "0%";
      track.removeAttribute("aria-valuenow");
      badge.classList.add("is-hidden");
      return;
    }

    const pct = poolState.pct;
    pctEl.textContent = `${pct}%`;
    bar.style.width = `${pct}%`;
    track.setAttribute("aria-valuenow", String(pct));

    if (pct >= 70) {
      dot.classList.add("is-available");
      badge.classList.add("is-available");
      badge.textContent = "Available";
    } else if (pct >= 30) {
      dot.classList.add("is-busy");
      bar.classList.add("is-busy");
      badge.classList.add("is-busy");
      badge.textContent = "Busy";
    } else {
      dot.classList.add("is-limited");
      bar.classList.add("is-limited");
      badge.classList.add("is-limited");
      badge.textContent = "Limited";
    }
  }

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

  const COPY_ICON = `<svg class="model-id-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2"/></svg>`;
  const CHECK_ICON = `<svg class="model-id-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5L6.5 11.5L12.5 4.5"/></svg>`;
  const VISION_ICON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8s-2.5 4.5-6.5 4.5S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="1.8"/></svg>`;

  function bindCopyButtons(container) {
    container.querySelectorAll("[data-copy-id]").forEach((btn) => {
      let timer = null;
      btn.addEventListener("click", async () => {
        const value = btn.getAttribute("data-copy-id") || "";
        if (!value) return;
        try {
          await copyText(value);
          window.openmiTrackFeature?.("models_copy_id", { model_id: value });
          btn.classList.add("is-copied");
          btn.innerHTML = `<span class="model-id-code">${escapeHtml(value)}</span>${CHECK_ICON}<span class="model-id-feedback">Copied</span>`;
          clearTimeout(timer);
          timer = setTimeout(() => {
            btn.classList.remove("is-copied");
            btn.innerHTML = `<span class="model-id-code">${escapeHtml(value)}</span>${COPY_ICON}`;
          }, 1500);
        } catch (_) {}
      });
    });
  }

  function getFilteredModels() {
    if (state.tier === "api") {
      return state.apiModels.map((m, idx) => ({
        model: {
          id: m.model_id,
          display_name: m.display_name,
          description: m.description,
          category: m.category,
          context_window: m.context_window,
          prompt_price_per_1m: m.prompt_price_per_1m,
          completion_price_per_1m: m.completion_price_per_1m,
          _isApiProxy: true,
        },
        idx,
        tier: { filterKey: "api", label: "API", cls: "is-pro", rank: 0 },
      }));
    }

    const indexed = state.models.map((m, idx) => ({
      model: m,
      idx,
      tier: getTierMeta(m),
    }));

    const filtered =
      state.tier === "all"
        ? indexed
        : indexed.filter((item) => item.tier.filterKey === state.tier);

    filtered.sort((a, b) => a.tier.rank - b.tier.rank || a.idx - b.idx);
    return filtered;
  }

  function formatApiPriceMeta(m) {
    const p = m.prompt_price_per_1m;
    const c = m.completion_price_per_1m;
    const hasP = p !== null && p !== undefined && Number.isFinite(Number(p));
    const hasC = c !== null && c !== undefined && Number.isFinite(Number(c));
    if (hasP && hasC) {
      return `$${Number(p).toFixed(2)} / $${Number(c).toFixed(2)} per 1M`;
    }
    return "";
  }

  function renderModels() {
    const loadingEl = $("models-loading");
    const errorEl = $("models-error");
    const emptyEl = $("models-empty");
    const rowsEl = $("models-rows");
    if (!rowsEl) return;

    loadingEl.classList.add("is-hidden");
    errorEl.classList.add("is-hidden");

    const items = getFilteredModels();

    if (items.length === 0) {
      rowsEl.classList.add("is-hidden");
      if (emptyEl) {
        const p = emptyEl.querySelector("p");
        if (p) {
          p.textContent =
            state.tier === "api"
              ? "No API proxy models published yet."
              : "No models in this tier.";
        }
        emptyEl.classList.remove("is-hidden");
      }
      return;
    }

    emptyEl.classList.add("is-hidden");
    rowsEl.classList.remove("is-hidden");

    rowsEl.innerHTML = items
      .map(({ model: m, tier }) => {
        const name = normalizeModelName(m);
        const provider = inferProvider(m);
        const publicId = getPublicModelId(m);
        const contextStr = formatContext(m.context_window);
        const visionTag =
          m.supports_vision === true
            ? `<span class="vision-tag" title="Vision input supported">${VISION_ICON}Vision</span>`
            : "";
        const mainAgentOnlyTag =
          !m._isApiProxy && (m.main_agent_only === true || state.mainAgentOnlyIds.has(m.id))
            ? `<span class="vision-tag" title="Swarm, subagents, and auxiliary agents are disabled for this model — main agent only">Main agent only</span>`
            : "";

        const metaParts = [];
        if (m._isApiProxy) {
          if (m.category && m.category !== "general") {
            metaParts.push(`<span class="provider-tag">${escapeHtml(m.category)}</span>`);
          } else {
            metaParts.push(`<span class="provider-tag">${escapeHtml(provider)}</span>`);
          }
          const priceStr = formatApiPriceMeta(m);
          if (priceStr) {
            metaParts.push(`<span class="provider-tag">${escapeHtml(priceStr)}</span>`);
          }
          if (m.description) {
            metaParts.push(`<span class="provider-tag">${escapeHtml(m.description)}</span>`);
          }
        } else {
          metaParts.push(`<span class="provider-tag">${escapeHtml(provider)}</span>`);
        }

        return `
          <div class="model-row">
            <div class="model-identity">
              <div class="model-name-line">
                <span class="model-name">${escapeHtml(name)}</span>
                <span class="tier-badge ${tier.cls}">${escapeHtml(tier.label)}</span>
                ${visionTag}
                ${mainAgentOnlyTag}
              </div>
              <div class="model-meta-line">
                ${metaParts.join(" · ")}
              </div>
            </div>
            <div class="model-id-cell">
              <button
                type="button"
                class="model-id-btn"
                data-copy-id="${escapeHtml(publicId)}"
                aria-label="Copy model ID ${escapeHtml(publicId)}"
              >
                <span class="model-id-code">${escapeHtml(publicId)}</span>
                ${COPY_ICON}
              </button>
            </div>
            <div class="model-spec-cell">
              <span class="mobile-spec-label">Context</span>${escapeHtml(contextStr)}
            </div>
          </div>
        `;
      })
      .join("");

    bindCopyButtons(rowsEl);
  }

  async function fetchApiProxyModels(signal) {
    try {
      const resp = await fetch(PROXY_MODELS_ENDPOINT, {
        method: "GET",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          apikey: SUPABASE_PUBLISHABLE_KEY,
        },
        signal,
      });
      if (!resp.ok) return;
      const rows = await resp.json();
      if (Array.isArray(rows)) {
        state.apiModels = rows;
        state.apiModelsLoaded = true;
      }
    } catch (_) {
      // Non-blocking: never break Openmi Cloud models catalog
    }
  }

  function applyPoolStripVisibility(visible) {
    state.freePoolMeterVisible = visible !== false;
    const strip = $("pool-strip");
    const lead = $("models-lead");
    if (strip) {
      strip.classList.toggle("is-hidden", !state.freePoolMeterVisible);
      strip.setAttribute("aria-hidden", String(!state.freePoolMeterVisible));
    }
    if (lead) {
      lead.textContent = state.freePoolMeterVisible
        ? "Live catalog & free pool."
        : "Live catalog.";
    }
  }

  async function fetchModelsPageConfig(signal) {
    try {
      const resp = await fetch(MODELS_CONFIG_ENDPOINT, {
        method: "POST",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          apikey: SUPABASE_PUBLISHABLE_KEY,
        },
        body: "{}",
        signal,
      });
      if (!resp.ok) return;
      const data = await resp.json();
      if (data && typeof data.free_pool_meter_visible === "boolean") {
        applyPoolStripVisibility(data.free_pool_meter_visible);
      }
    } catch (_) {
      // Non-blocking: default to showing the Free Pool meter if config RPC is unavailable
    }
  }

  async function fetchModelAgentPolicies(signal) {
    try {
      const resp = await fetch(MODEL_POLICIES_ENDPOINT, {
        method: "POST",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          apikey: SUPABASE_PUBLISHABLE_KEY,
        },
        body: "{}",
        signal,
      });
      if (!resp.ok) return;
      const data = await resp.json();
      const ids = Array.isArray(data?.main_agent_only_models) ? data.main_agent_only_models : [];
      state.mainAgentOnlyIds = new Set(ids.filter((id) => typeof id === "string" && id.trim()));
    } catch (_) {
      // Non-blocking: fall back to per-model `main_agent_only` field when RPC is unavailable
    }
  }

  async function fetchModels() {
    if (state.isFetching) return;
    state.isFetching = true;

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 8000) : null;

    try {
      const [resp] = await Promise.all([
        fetch(MODELS_ENDPOINT, {
          method: "GET",
          cache: "no-store",
          headers: { Accept: "application/json" },
          signal: controller ? controller.signal : undefined,
        }),
        fetchApiProxyModels(controller ? controller.signal : undefined),
        fetchModelsPageConfig(controller ? controller.signal : undefined),
        fetchModelAgentPolicies(controller ? controller.signal : undefined),
      ]);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload = await resp.json();
      if (
        payload &&
        typeof payload === "object" &&
        !Array.isArray(payload) &&
        typeof payload.free_pool_meter_visible === "boolean"
      ) {
        applyPoolStripVisibility(payload.free_pool_meter_visible);
      }
      const list = Array.isArray(payload)
        ? payload
        : Array.isArray(payload?.models)
          ? payload.models
          : Array.isArray(payload?.data)
            ? payload.data
            : null;
      if (!list) throw new Error("Invalid catalog response");

      state.models = list;
      const pct = computeFreePoolPercentage(payload);
      if (pct !== null) {
        renderPoolStrip({ status: "live", pct });
      } else {
        renderPoolStrip({ status: "unavailable" });
      }
      renderModels();
    } catch (_) {
      renderPoolStrip({ status: "unavailable" });
      if (state.tier === "api" && state.apiModelsLoaded) {
        renderModels();
      } else if (state.models.length === 0) {
        $("models-loading")?.classList.add("is-hidden");
        $("models-rows")?.classList.add("is-hidden");
        $("models-error")?.classList.remove("is-hidden");
      }
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      state.isFetching = false;
    }
  }

  function bindThemeToggle() {
    const THEME_STORAGE_KEY = "openmi_landing_theme";
    const themeBtn = $("lp-theme-toggle");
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
  }

  function bindNavToggle() {
    const header = $("lp-header");
    const menuBtn = $("lp-menu-toggle");
    const nav = $("lp-nav");
    if (!header || !menuBtn || !nav) return;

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

  function setActiveTier(tier) {
    state.tier = tier || "all";
    document.querySelectorAll("[data-tier]").forEach((b) => {
      const active = (b.getAttribute("data-tier") || "all") === state.tier;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-pressed", String(active));
    });
    if (state.tier === "api" ? state.apiModelsLoaded : state.models.length > 0) {
      renderModels();
    }
  }

  function bindControls() {
    document.querySelectorAll("[data-tier]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextTier = btn.getAttribute("data-tier") || "all";
        setActiveTier(nextTier);
        window.openmiTrackFeature?.(`models_tab_${nextTier}`);
        try {
          const nextHash = nextTier === "api" ? "#api" : "";
          history.replaceState(null, "", `${window.location.pathname}${window.location.search}${nextHash}`);
        } catch (_) {}
      });
    });

    const params = new URLSearchParams(window.location.search);
    const initialTier = (params.get("tier") || window.location.hash.replace(/^#/, "") || "").toLowerCase();
    if (["all", "free", "pro", "api"].includes(initialTier)) {
      setActiveTier(initialTier);
    }

    const retryBtn = $("models-retry-btn");
    if (retryBtn) {
      retryBtn.addEventListener("click", () => {
        $("models-error")?.classList.add("is-hidden");
        $("models-loading")?.classList.remove("is-hidden");
        renderPoolStrip({ status: "loading" });
        fetchModels();
      });
    }

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        fetchModels();
      }
    });
  }

  bindThemeToggle();
  bindNavToggle();
  bindControls();
  renderPoolStrip({ status: "loading" });
  fetchModels();

  state.pollTimer = setInterval(() => {
    if (document.visibilityState === "visible") {
      fetchModels();
    }
  }, POLL_INTERVAL_MS);
})();
