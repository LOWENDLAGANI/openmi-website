(() => {
  const SUPABASE_URL = "https://umjlmqeghfrfpduhkits.supabase.co";
  const MODELS_ENDPOINT = `${SUPABASE_URL}/functions/v1/models`;
  const POLL_INTERVAL_MS = 15000;

  const $ = (id) => document.getElementById(id);

  const state = {
    models: [],
    prevIds: null,
    prevSignature: "",
    newIds: new Set(),
    search: "",
    tier: "all",
    visionOnly: false,
    sort: "default",
    view: "cards",
    isFetching: false,
    lastSyncedAt: null,
    pollTimer: null,
    clockTimer: null,
    bannerTimer: null,
  };

  function escapeHtml(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function inferProvider(id) {
    const clean = String(id || "").trim();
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
    if (clean.toLowerCase().startsWith("openmi")) return "Openmi";
    if (clean.toLowerCase().startsWith("gpt-")) return "OpenAI";
    if (clean.toLowerCase().startsWith("claude")) return "Anthropic";
    if (clean.toLowerCase().startsWith("gemini")) return "Google";
    return "Openmi Cloud";
  }

  function getTierKey(m) {
    if (m.ultra_only) return "ultra";
    if (m.paid_only) return "paid";
    return "free";
  }

  function getTierMeta(m) {
    const key = getTierKey(m);
    if (key === "ultra") return { key, label: "Ultra", cls: "is-ultra" };
    if (key === "paid") return { key, label: "Paid / Ultra", cls: "is-paid" };
    return { key, label: "Free", cls: "is-free" };
  }

  function formatContext(n) {
    const v = Number(n) || 128000;
    if (v >= 1000000) {
      const m = v / 1000000;
      return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
    }
    if (v >= 1000) {
      const k = Math.round(v / 1000);
      return `${k}K`;
    }
    return String(v);
  }

  function formatMultiplier(n, freeUnlimited) {
    if (freeUnlimited) return "Free (0×)";
    const v = Number(n);
    if (!Number.isFinite(v)) return "1×";
    const rounded = Math.round(v * 100) / 100;
    return `${rounded}×`;
  }

  function formatRelativeTime(ts) {
    if (!ts) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 5) return "just now";
    if (diffSec < 60) return `${diffSec}s ago`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m ago`;
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function updateStatusUI(mode, detail) {
    const dot = $("live-dot");
    const text = $("live-status-text");
    const time = $("live-sync-time");
    const btn = $("refresh-models-btn");
    if (!dot || !text || !time) return;

    dot.classList.remove("is-syncing", "is-error", "is-paused");
    if (btn) btn.classList.toggle("is-spinning", mode === "syncing");

    if (mode === "syncing") {
      dot.classList.add("is-syncing");
      text.textContent = "Syncing…";
    } else if (mode === "error") {
      dot.classList.add("is-error");
      text.textContent = detail || "Reconnecting…";
    } else if (mode === "paused") {
      dot.classList.add("is-paused");
      text.textContent = "Live paused";
    } else {
      text.textContent = "Live";
    }

    time.textContent = state.lastSyncedAt ? `· synced ${formatRelativeTime(state.lastSyncedAt)}` : "";
  }

  function showUpdateBanner(msg) {
    const banner = $("update-banner");
    const text = $("update-banner-text");
    if (!banner || !text) return;
    text.textContent = msg;
    banner.classList.add("is-visible");
    clearTimeout(state.bannerTimer);
    state.bannerTimer = setTimeout(() => {
      banner.classList.remove("is-visible");
    }, 9000);
  }

  function updateStats() {
    const all = state.models;
    const freeCount = all.filter((m) => getTierKey(m) === "free").length;
    const paidCount = all.filter((m) => getTierKey(m) === "paid").length;
    const ultraCount = all.filter((m) => getTierKey(m) === "ultra").length;
    const visionCount = all.filter((m) => m.supports_vision === true).length;

    $("stat-total").textContent = String(all.length);
    $("stat-free").textContent = String(freeCount);
    $("stat-paid").textContent = String(paidCount);
    $("stat-ultra").textContent = String(ultraCount);
    $("stat-vision").textContent = String(visionCount);
  }

  function getFilteredModels() {
    const q = state.search.trim().toLowerCase();
    let list = state.models.filter((m) => {
      if (state.tier !== "all" && getTierKey(m) !== state.tier) return false;
      if (state.visionOnly && m.supports_vision !== true) return false;
      if (q) {
        const hay = `${m.id} ${m.display_name || ""} ${m.label || ""} ${m.description || ""} ${inferProvider(m.id)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (state.sort === "multiplier_asc") {
      list = [...list].sort((a, b) => Number(a.token_multiplier ?? 1) - Number(b.token_multiplier ?? 1));
    } else if (state.sort === "context_desc") {
      list = [...list].sort((a, b) => (Number(b.context_window) || 0) - (Number(a.context_window) || 0));
    } else if (state.sort === "name_asc") {
      list = [...list].sort((a, b) => {
        const na = (a.display_name || a.label || a.id).toLowerCase();
        const nb = (b.display_name || b.label || b.id).toLowerCase();
        return na.localeCompare(nb);
      });
    }

    return list;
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

  function bindCopyButtons(container) {
    container.querySelectorAll("[data-copy-model]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-copy-model") || "";
        if (!id) return;
        try {
          await copyText(id);
          const orig = btn.textContent;
          btn.textContent = "Copied";
          btn.classList.add("is-copied");
          setTimeout(() => {
            btn.textContent = orig;
            btn.classList.remove("is-copied");
          }, 1600);
        } catch (_) {}
      });
    });
  }

  function renderModels() {
    const loadingEl = $("models-loading");
    const errorEl = $("models-error");
    const emptyEl = $("models-empty");
    const cardsEl = $("models-cards");
    const tableWrapEl = $("models-table-wrap");
    const tbodyEl = $("models-tbody");

    loadingEl.classList.add("is-hidden");
    errorEl.classList.add("is-hidden");

    const list = getFilteredModels();

    if (list.length === 0) {
      cardsEl.classList.add("is-hidden");
      tableWrapEl.classList.add("is-hidden");
      emptyEl.classList.remove("is-hidden");
      return;
    }

    emptyEl.classList.add("is-hidden");

    if (state.view === "cards") {
      tableWrapEl.classList.add("is-hidden");
      cardsEl.classList.remove("is-hidden");
      cardsEl.innerHTML = list
        .map((m) => {
          const name = m.display_name || m.label || m.id;
          const provider = inferProvider(m.id);
          const tier = getTierMeta(m);
          const isNew = state.newIds.has(m.id);
          const visionBadge =
            m.supports_vision === true
              ? `<span class="cap-badge" title="Supports image / vision input">Vision</span>`
              : "";
          const freeUnlimitedBadge = m.free_unlimited
            ? `<span class="cap-badge" title="No token balance deducted">Unlimited</span>`
            : "";
          const newBadge = isNew ? `<span class="new-badge">New</span>` : "";
          const descHtml = m.description
            ? `<p class="model-desc">${escapeHtml(m.description)}</p>`
            : `<p class="model-desc">Available on Openmi Cloud across Desktop, Terminal CLI, Android, and Web.</p>`;

          return `
            <article class="model-card${isNew ? " is-new" : ""}">
              <div class="model-card-top">
                <div class="model-title-group">
                  <div class="model-provider">${escapeHtml(provider)}</div>
                  <h2 class="model-name">${escapeHtml(name)}</h2>
                </div>
                <div class="model-badges">
                  ${newBadge}
                  ${freeUnlimitedBadge}
                  ${visionBadge}
                  <span class="tier-badge ${tier.cls}">${escapeHtml(tier.label)}</span>
                </div>
              </div>
              <div class="model-id-row">
                <span class="model-id-text" title="${escapeHtml(m.id)}">${escapeHtml(m.id)}</span>
                <button type="button" class="model-copy-btn" data-copy-model="${escapeHtml(m.id)}" aria-label="Copy model ID ${escapeHtml(m.id)}">Copy ID</button>
              </div>
              ${descHtml}
              <div class="model-specs">
                <div class="model-spec">
                  <span class="model-spec-label">Context Window</span>
                  <span class="model-spec-val">${escapeHtml(formatContext(m.context_window))} tokens</span>
                </div>
                <div class="model-spec">
                  <span class="model-spec-label">Token Weight</span>
                  <span class="model-spec-val">${escapeHtml(formatMultiplier(m.token_multiplier, m.free_unlimited))}</span>
                </div>
              </div>
            </article>
          `;
        })
        .join("");
      bindCopyButtons(cardsEl);
    } else {
      cardsEl.classList.add("is-hidden");
      tableWrapEl.classList.remove("is-hidden");
      tbodyEl.innerHTML = list
        .map((m) => {
          const name = m.display_name || m.label || m.id;
          const provider = inferProvider(m.id);
          const tier = getTierMeta(m);
          const isNew = state.newIds.has(m.id);
          const newBadge = isNew ? `<span class="new-badge">New</span>` : "";
          const freeUnlimitedBadge = m.free_unlimited
            ? `<span class="cap-badge" title="No token balance deducted">Unlimited</span>`
            : "";
          const capText =
            m.supports_vision === true
              ? `<span class="cap-badge">Vision</span>`
              : m.supports_vision === false
                ? `<span style="color:var(--ink-muted);font-size:12px;">Text</span>`
                : `<span style="color:var(--ink-muted);font-size:12px;">Standard</span>`;

          return `
            <tr class="${isNew ? "is-new" : ""}">
              <td>
                <div class="table-model-name">
                  <span>${escapeHtml(name)}</span>
                  ${newBadge}
                  ${freeUnlimitedBadge}
                </div>
                <div class="table-model-desc">${escapeHtml(provider)}${m.description ? ` · ${escapeHtml(m.description)}` : ""}</div>
              </td>
              <td>
                <div style="display:inline-flex;align-items:center;gap:8px;max-width:260px;">
                  <code class="mono" style="font-size:12px;color:var(--ink-secondary);word-break:break-all;">${escapeHtml(m.id)}</code>
                  <button type="button" class="model-copy-btn" data-copy-model="${escapeHtml(m.id)}">Copy</button>
                </div>
              </td>
              <td><span class="tier-badge ${tier.cls}">${escapeHtml(tier.label)}</span></td>
              <td class="mono">${escapeHtml(formatContext(m.context_window))}</td>
              <td class="mono"><strong>${escapeHtml(formatMultiplier(m.token_multiplier, m.free_unlimited))}</strong></td>
              <td>${capText}</td>
            </tr>
          `;
        })
        .join("");
      bindCopyButtons(tbodyEl);
    }
  }

  async function fetchModels({ manual = false } = {}) {
    if (state.isFetching) return;
    state.isFetching = true;
    if (manual || state.models.length === 0) {
      updateStatusUI("syncing");
    }

    try {
      const resp = await fetch(MODELS_ENDPOINT, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const data = await resp.json();
      if (!Array.isArray(data)) {
        throw new Error("Invalid catalog response");
      }

      const signature = JSON.stringify(data);
      const changed = signature !== state.prevSignature;
      const incomingIds = new Set(data.map((m) => m.id));

      if (state.prevIds !== null && changed) {
        const added = data.filter((m) => !state.prevIds.has(m.id));
        const removedCount = [...state.prevIds].filter((id) => !incomingIds.has(id)).length;
        state.newIds = new Set(added.map((m) => m.id));

        if (added.length > 0 && removedCount > 0) {
          showUpdateBanner(`Live update: +${added.length} model${added.length > 1 ? "s" : ""} added, ${removedCount} removed.`);
        } else if (added.length > 0) {
          const names = added.slice(0, 2).map((m) => m.display_name || m.label || m.id).join(", ");
          const extra = added.length > 2 ? ` +${added.length - 2} more` : "";
          showUpdateBanner(`New model${added.length > 1 ? "s" : ""} live: ${names}${extra}`);
        } else if (removedCount > 0) {
          showUpdateBanner(`Live update: ${removedCount} model${removedCount > 1 ? "s" : ""} removed from catalog.`);
        } else {
          showUpdateBanner("Live update: model catalog details updated.");
        }
      }

      state.models = data;
      state.prevIds = incomingIds;
      state.prevSignature = signature;
      state.lastSyncedAt = Date.now();

      updateStats();
      if (changed || $("models-loading") && !$("models-loading").classList.contains("is-hidden")) {
        renderModels();
      }
      updateStatusUI("live");
    } catch (err) {
      updateStatusUI("error", "Sync error");
      if (state.models.length === 0) {
        $("models-loading").classList.add("is-hidden");
        $("models-error-text").textContent = `Could not load live models (${err.message || "network error"}).`;
        $("models-error").classList.remove("is-hidden");
      }
    } finally {
      state.isFetching = false;
    }
  }

  function startPolling() {
    clearInterval(state.pollTimer);
    state.pollTimer = setInterval(() => {
      if (document.visibilityState === "visible") {
        fetchModels();
      }
    }, POLL_INTERVAL_MS);

    clearInterval(state.clockTimer);
    state.clockTimer = setInterval(() => {
      if (state.lastSyncedAt && !state.isFetching && document.visibilityState === "visible") {
        const time = $("live-sync-time");
        if (time) time.textContent = `· synced ${formatRelativeTime(state.lastSyncedAt)}`;
      }
    }, 5000);
  }

  function bindControls() {
    const searchInput = $("models-search");
    if (searchInput) {
      searchInput.addEventListener("input", () => {
        state.search = searchInput.value;
        renderModels();
      });
    }

    document.querySelectorAll("[data-tier]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.tier = btn.getAttribute("data-tier") || "all";
        document.querySelectorAll("[data-tier]").forEach((b) => {
          const active = b === btn;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-pressed", String(active));
        });
        renderModels();
      });
    });

    const visionBtn = $("filter-vision-btn");
    if (visionBtn) {
      visionBtn.addEventListener("click", () => {
        state.visionOnly = !state.visionOnly;
        visionBtn.classList.toggle("is-vision-active", state.visionOnly);
        visionBtn.setAttribute("aria-pressed", String(state.visionOnly));
        renderModels();
      });
    }

    const sortSelect = $("models-sort");
    if (sortSelect) {
      sortSelect.addEventListener("change", () => {
        state.sort = sortSelect.value;
        renderModels();
      });
    }

    document.querySelectorAll("[data-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.view = btn.getAttribute("data-view") || "cards";
        document.querySelectorAll("[data-view]").forEach((b) => {
          const active = b === btn;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-pressed", String(active));
        });
        renderModels();
      });
    });

    const refreshBtn = $("refresh-models-btn");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", () => fetchModels({ manual: true }));
    }

    const retryBtn = $("models-retry-btn");
    if (retryBtn) {
      retryBtn.addEventListener("click", () => fetchModels({ manual: true }));
    }

    const resetBtn = $("models-reset-filters-btn");
    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        state.search = "";
        state.tier = "all";
        state.visionOnly = false;
        if (searchInput) searchInput.value = "";
        document.querySelectorAll("[data-tier]").forEach((b) => {
          const active = b.getAttribute("data-tier") === "all";
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-pressed", String(active));
        });
        if (visionBtn) {
          visionBtn.classList.remove("is-vision-active");
          visionBtn.setAttribute("aria-pressed", "false");
        }
        renderModels();
      });
    }

    const dismissBtn = $("update-banner-dismiss");
    if (dismissBtn) {
      dismissBtn.addEventListener("click", () => {
        $("update-banner")?.classList.remove("is-visible");
      });
    }

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        fetchModels();
      } else {
        updateStatusUI("paused");
      }
    });
  }

  function init() {
    bindControls();
    fetchModels();
    startPolling();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
