(() => {
  const SUPABASE_URL = "https://umjlmqeghfrfpduhkits.supabase.co";
  const MODELS_ENDPOINT = `${SUPABASE_URL}/functions/v1/models`;
  const POLL_INTERVAL_MS = 15000;
  const FREE_POOL_HISTORY_KEY = "openmi_free_seen_models_v1";

  const $ = (id) => document.getElementById(id);

  const state = {
    models: [],
    prevIds: null,
    prevFreeIds: null,
    prevSignature: "",
    newIds: new Set(),
    cycledFreeIds: new Set(),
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
    return "Openmi Cloud";
  }

  function isOpenmiFreeModel(m) {
    if (!m) return false;
    if (m.free_unlimited === true) return true;
    const name = `${m.display_name || ""} ${m.label || ""}`.toLowerCase();
    return name.includes("openmi free");
  }

  function formatUnderlyingModelName(id) {
    const raw = String(id || "").trim();
    if (!raw) return "Unknown model";
    const slug = raw.includes("/") ? raw.split("/").slice(1).join("/") : raw;
    const brandTokens = {
      deepseek: "DeepSeek",
      gpt: "GPT",
      claude: "Claude",
      gemini: "Gemini",
      qwen: "Qwen",
      llama: "Llama",
      mistral: "Mistral",
      codestral: "Codestral",
      devstral: "Devstral",
      grok: "Grok",
      glm: "GLM",
      kimi: "Kimi",
      minimax: "MiniMax",
      openmi: "Openmi",
      sonnet: "Sonnet",
      haiku: "Haiku",
      opus: "Opus",
      flash: "Flash",
      pro: "Pro",
      mini: "Mini",
      nano: "Nano",
      coder: "Coder",
      instruct: "Instruct",
      thinking: "Thinking",
      preview: "Preview",
      exp: "Exp",
    };

    return slug
      .split(/[-_]+/)
      .filter(Boolean)
      .map((part) => {
        const lower = part.toLowerCase();
        if (brandTokens[lower]) return brandTokens[lower];
        if (/^v\d+(\.\d+)?$/i.test(part)) return part.toUpperCase();
        if (/^[a-z]\d+$/i.test(part)) return part.toUpperCase();
        if (/^\d+(\.\d+)?[bmk]$/i.test(part)) return part.toUpperCase();
        if (/^\d/.test(part)) return part;
        return part.charAt(0).toUpperCase() + part.slice(1);
      })
      .join(" ");
  }

  function loadFreeHistory() {
    try {
      const raw = localStorage.getItem(FREE_POOL_HISTORY_KEY);
      const parsed = JSON.parse(raw || "[]");
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string" && x.trim()) : [];
    } catch (_) {
      return [];
    }
  }

  function recordFreeHistory(activeModels) {
    const activeIds = activeModels.map((m) => String(m.id || "").trim()).filter(Boolean);
    if (activeIds.length === 0) return loadFreeHistory();
    const existing = loadFreeHistory();
    const merged = [...activeIds, ...existing.filter((id) => !activeIds.includes(id))].slice(0, 8);
    try {
      localStorage.setItem(FREE_POOL_HISTORY_KEY, JSON.stringify(merged));
    } catch (_) {}
    return merged;
  }

  function getTierKey(m) {
    if (m.ultra_only || m.paid_only) return "paid";
    return "free";
  }

  function getTierMeta(m) {
    const key = getTierKey(m);
    if (key === "paid") return { key, label: "Pro", cls: "is-paid" };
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
    const visionCount = all.filter((m) => m.supports_vision === true).length;

    $("stat-total").textContent = String(all.length);
    $("stat-free").textContent = String(freeCount);
    $("stat-paid").textContent = String(paidCount);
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
            : `<p class="model-desc">Available on Openmi Cloud across Terminal CLI, Android, and Web.</p>`;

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

  function getOpenmiFreeEntries(models) {
    const freeModels = (Array.isArray(models) ? models : []).filter(isOpenmiFreeModel);
    const entries = [];
    for (const m of freeModels) {
      const pool = Array.isArray(m.free_pool_models)
        ? m.free_pool_models.filter((item) => item && typeof item.id === "string" && item.id.trim())
        : [];
      if (pool.length > 0) {
        const hasExplicitActive = pool.some((item) => item.active === true);
        pool.forEach((item, idx) => {
          const id = item.id.trim();
          entries.push({
            id,
            label: (item.label || "").trim() || formatUnderlyingModelName(id),
            note: (item.note || "").trim(),
            active: hasExplicitActive ? item.active === true : idx === 0,
            catalogAlias: m.display_name || m.label || "Openmi Free",
            context_window: m.context_window,
            token_multiplier: m.token_multiplier,
            free_unlimited: m.free_unlimited,
            supports_vision: m.supports_vision,
            requires_data_consent: m.requires_data_consent,
            fromAdminPool: true,
          });
        });
      } else {
        entries.push({
          id: m.id,
          label: formatUnderlyingModelName(m.id),
          note: "",
          active: true,
          catalogAlias: m.display_name || m.label || "Openmi Free",
          context_window: m.context_window,
          token_multiplier: m.token_multiplier,
          free_unlimited: m.free_unlimited,
          supports_vision: m.supports_vision,
          requires_data_consent: m.requires_data_consent,
          fromAdminPool: false,
        });
      }
    }
    return entries.sort((a, b) => Number(b.active) - Number(a.active));
  }

  function renderOpenmiFreeSection({ error = false } = {}) {
    const statusPill = $("openmi-free-status");
    const statusDot = $("openmi-free-dot");
    const statusText = $("openmi-free-status-text");
    const bodyEl = $("openmi-free-body");
    const historyEl = $("openmi-free-history");
    if (!bodyEl || !statusPill || !statusDot || !statusText) return;

    statusDot.classList.remove("is-syncing", "is-error", "is-paused");
    statusPill.classList.remove("is-offline");

    if (error && state.models.length === 0) {
      statusDot.classList.add("is-error");
      statusPill.classList.add("is-offline");
      statusText.textContent = "Unavailable";
      bodyEl.innerHTML = `
        <div class="openmi-free-empty">
          Could not check the active Openmi Free model right now. Use <strong>Refresh</strong> above to retry.
        </div>
      `;
      if (historyEl) historyEl.classList.add("is-hidden");
      return;
    }

    const entries = getOpenmiFreeEntries(state.models);
    const activeEntries = entries.filter((e) => e.active);
    const seenHistory = recordFreeHistory(activeEntries.length > 0 ? activeEntries : entries);
    const currentIdSet = new Set(entries.map((e) => String(e.id || "").trim()));
    const previousIds = seenHistory.filter((id) => !currentIdSet.has(id)).slice(0, 5);

    if (entries.length === 0) {
      statusDot.classList.add("is-paused");
      statusPill.classList.add("is-offline");
      statusText.textContent = "Currently paused";
      bodyEl.innerHTML = `
        <div class="openmi-free-empty">
          No active model is currently listed in the <strong>Openmi Free</strong> rotation. Check back shortly as models cycle back in.
        </div>
      `;
    } else {
      if (entries.length === 1) {
        statusText.textContent = "Active now · Live";
      } else if (activeEntries.length > 0) {
        statusText.textContent = `${activeEntries.length} active · ${entries.length} in pool · Live`;
      } else {
        statusText.textContent = `${entries.length} models in pool · Live`;
      }

      bodyEl.innerHTML = `
        <div class="openmi-free-active-list">
          ${entries
            .map((entry) => {
              const provider = inferProvider(entry.id);
              const isCycled = state.cycledFreeIds.has(entry.id);
              const statusBadge = entry.active
                ? `<span class="tier-badge is-free">Active now</span>`
                : `<span class="openmi-free-standby-badge">In rotation</span>`;
              const visionBadge =
                entry.supports_vision === true
                  ? `<span class="cap-badge" title="Supports image / vision input">Vision</span>`
                  : "";
              const consentBadge = entry.requires_data_consent
                ? `<span class="openmi-free-consent-badge" title="Requires opting into data consent before use">Data consent</span>`
                : "";
              const cycledBadge = isCycled
                ? `<span class="new-badge">Just cycled</span>`
                : "";
              const noteHtml = entry.note
                ? `<p class="openmi-free-model-note">${escapeHtml(entry.note)}</p>`
                : "";
              const roleLabel = entry.active
                ? `Powering ${entry.catalogAlias}`
                : `${entry.catalogAlias} pool`;

              return `
                <article class="openmi-free-model-card${entry.active ? "" : " is-standby"}${isCycled ? " is-cycled" : ""}">
                  <div class="openmi-free-model-top">
                    <div class="model-title-group">
                      <div class="openmi-free-model-provider">${escapeHtml(provider)} · ${escapeHtml(roleLabel)}</div>
                      <h3 class="openmi-free-model-name">${escapeHtml(entry.label)}</h3>
                    </div>
                    <div class="openmi-free-model-badges">
                      ${cycledBadge}
                      ${statusBadge}
                      <span class="cap-badge" title="No token balance deducted">Unlimited</span>
                      ${visionBadge}
                      ${consentBadge}
                    </div>
                  </div>
                  <div class="model-id-row">
                    <span class="model-id-text" title="${escapeHtml(entry.id)}">${escapeHtml(entry.id)}</span>
                    <button type="button" class="model-copy-btn" data-copy-model="${escapeHtml(entry.id)}" aria-label="Copy model ID ${escapeHtml(entry.id)}">Copy ID</button>
                  </div>
                  ${noteHtml}
                  <div class="openmi-free-specs">
                    <div class="model-spec">
                      <span class="model-spec-label">Catalog Alias</span>
                      <span class="model-spec-val">${escapeHtml(entry.catalogAlias)}</span>
                    </div>
                    <div class="model-spec">
                      <span class="model-spec-label">Context Window</span>
                      <span class="model-spec-val">${escapeHtml(formatContext(entry.context_window))} tokens</span>
                    </div>
                    <div class="model-spec">
                      <span class="model-spec-label">Token Weight</span>
                      <span class="model-spec-val">${escapeHtml(formatMultiplier(entry.token_multiplier, entry.free_unlimited))}</span>
                    </div>
                  </div>
                </article>
              `;
            })
            .join("")}
        </div>
      `;
      bindCopyButtons(bodyEl);
    }

    if (historyEl) {
      if (previousIds.length > 0) {
        historyEl.innerHTML = `
          <span class="openmi-free-history-label">Previously cycled:</span>
          ${previousIds
            .map((id) => `<span class="openmi-free-history-chip" title="${escapeHtml(id)}">${escapeHtml(id)}</span>`)
            .join("")}
        `;
        historyEl.classList.remove("is-hidden");
      } else {
        historyEl.innerHTML = "";
        historyEl.classList.add("is-hidden");
      }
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
      const incomingFreeEntries = getOpenmiFreeEntries(data);
      const incomingActiveFree = incomingFreeEntries.filter((e) => e.active);
      const incomingFreeIds = new Set(incomingActiveFree.map((e) => e.id));

      if (state.prevIds !== null && changed) {
        const added = data.filter((m) => !state.prevIds.has(m.id));
        const removedCount = [...state.prevIds].filter((id) => !incomingIds.has(id)).length;
        state.newIds = new Set(added.map((m) => m.id));

        const newlyCycledFree =
          state.prevFreeIds !== null
            ? incomingActiveFree.filter((e) => !state.prevFreeIds.has(e.id))
            : [];
        state.cycledFreeIds = new Set(newlyCycledFree.map((e) => e.id));

        if (newlyCycledFree.length > 0) {
          const cycledNames = newlyCycledFree
            .map((e) => `${e.label} (${e.id})`)
            .join(", ");
          showUpdateBanner(`Openmi Free cycled to ${cycledNames}.`);
        } else if (added.length > 0 && removedCount > 0) {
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
      state.prevFreeIds = incomingFreeIds;
      state.prevSignature = signature;
      state.lastSyncedAt = Date.now();

      updateStats();
      if (changed || ($("models-loading") && !$("models-loading").classList.contains("is-hidden"))) {
        renderOpenmiFreeSection();
        renderModels();
      }
      updateStatusUI("live");
    } catch (err) {
      updateStatusUI("error", "Sync error");
      if (state.models.length === 0) {
        renderOpenmiFreeSection({ error: true });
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
