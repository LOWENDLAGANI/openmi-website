import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = "https://umjlmqeghfrfpduhkits.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_5VfWWlMRio4X-dCfq8IZnw_oYPbh6db";
const PROVIDERS_ENDPOINT = `${SUPABASE_URL}/functions/v1/providers`;

const PRESETS = {
  gemini: { label: "Google Gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai", exampleModel: "gemini-3.8-flash" },
  groq: { label: "Groq", base_url: "https://api.groq.com/openai/v1", exampleModel: "openai/gpt-oss-120b" },
  openrouter: { label: "OpenRouter", base_url: "https://openrouter.ai/api/v1", exampleModel: "openrouter/free" },
  mistral: { label: "Mistral", base_url: "https://api.mistral.ai/v1", exampleModel: "mistral-small-latest" },
  cerebras: { label: "Cerebras", base_url: "https://api.cerebras.ai/v1", exampleModel: "gpt-oss-120b" },
  sambanova: { label: "SambaNova", base_url: "https://api.sambanova.ai/v1", exampleModel: "gpt-oss-120b" },
  openai: { label: "OpenAI", base_url: "https://api.openai.com/v1", exampleModel: "gpt-4o" },
  deepseek: { label: "DeepSeek", base_url: "https://api.deepseek.com/v1", exampleModel: "deepseek-chat" },
  custom: { label: "Custom Provider", base_url: "", exampleModel: "model-id" },
};

const DEFAULT_FREE_API_PRESETS = [
  { id: "gemini", label: "Google Gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai", default_model: "gemini-3.8-flash", context_window: 1000000, key_url: "https://aistudio.google.com/apikey", hint: "Free tier via Google AI Studio (1M context)" },
  { id: "groq", label: "Groq", base_url: "https://api.groq.com/openai/v1", default_model: "openai/gpt-oss-120b", context_window: 32768, key_url: "https://console.groq.com/keys", hint: "Ultra-fast free tier (GPT-OSS 120B)" },
  { id: "openrouter", label: "OpenRouter", base_url: "https://openrouter.ai/api/v1", default_model: "openrouter/free", context_window: 128000, key_url: "https://openrouter.ai/keys", hint: "Free community models router" },
  { id: "cerebras", label: "Cerebras", base_url: "https://api.cerebras.ai/v1", default_model: "gpt-oss-120b", context_window: 65536, key_url: "https://cloud.cerebras.ai", hint: "High-speed free inference tier (GPT-OSS 120B)" },
  { id: "sambanova", label: "SambaNova", base_url: "https://api.sambanova.ai/v1", default_model: "gpt-oss-120b", context_window: 16384, key_url: "https://cloud.sambanova.ai/apis", hint: "Free developer tier (GPT-OSS 120B)" },
];

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

const $ = (id) => document.getElementById(id);

let currentSession = null;
let savedProviders = [];
let freeApiPresets = DEFAULT_FREE_API_PRESETS;
let activeTab = "byok"; // "byok" | "free-api"

function escapeHtml(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function showBanner(message, kind = "error") {
  const el = $("status-banner");
  if (!message) {
    el.className = "alert hidden";
    el.textContent = "";
    return;
  }
  el.textContent = message;
  el.className = `alert ${kind === "success" ? "alert-success" : "alert-error"}`;
}

const TRASH_ICON_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;

function addModelRow(model = { id: "", display_name: "", context_window: 128000 }) {
  const container = $("models-editor");
  const row = document.createElement("div");
  row.className = "model-row";
  const preset = PRESETS[$("preset-select").value] || PRESETS.custom;

  row.innerHTML = `
    <div class="model-row-field">
      <label>Model ID</label>
      <input type="text" class="mono model-id-input" placeholder="${escapeHtml(preset.exampleModel)}" value="${escapeHtml(model.id || "")}" />
    </div>
    <div class="model-row-field">
      <label>Display Name (optional)</label>
      <input type="text" class="model-name-input" placeholder="e.g. Claude Sonnet 4" value="${escapeHtml(model.display_name || "")}" />
    </div>
    <div class="model-row-bottom">
      <div class="model-row-field">
        <label>Context window (tokens)</label>
        <input type="number" class="mono model-ctx-input" min="1000" max="10000000" step="1000" placeholder="128000" value="${escapeHtml(model.context_window || 128000)}" />
      </div>
      <button type="button" class="btn btn-sm btn-secondary btn-remove-model" title="Remove model" aria-label="Remove model">${TRASH_ICON_SVG}</button>
    </div>
  `;

  row.querySelector(".btn-remove-model").addEventListener("click", () => {
    if (container.children.length > 1) {
      row.remove();
    } else {
      row.querySelector(".model-id-input").value = "";
      row.querySelector(".model-name-input").value = "";
    }
  });

  container.appendChild(row);
}

function collectModelsFromEditor() {
  const rows = [...$("models-editor").querySelectorAll(".model-row")];
  const models = [];
  for (const row of rows) {
    const id = row.querySelector(".model-id-input").value.trim();
    if (!id) continue;
    const displayName = row.querySelector(".model-name-input").value.trim();
    const ctxVal = Number(row.querySelector(".model-ctx-input").value);
    models.push({
      id,
      ...(displayName ? { display_name: displayName } : {}),
      context_window: Number.isFinite(ctxVal) && ctxVal >= 1000 ? Math.floor(ctxVal) : 128000,
    });
  }
  return models;
}

function resetForm() {
  $("edit-provider-id").value = "";
  $("form-heading").textContent = "Add Provider";
  $("btn-cancel-edit").classList.add("hidden");
  $("btn-save-provider").textContent = "Save Provider";
  $("preset-select").value = "openrouter";
  $("provider-name").value = PRESETS.openrouter.label;
  $("base-url").value = PRESETS.openrouter.base_url;
  $("api-key").value = "";
  $("api-key").required = true;
  $("api-key-hint-text").textContent = "Encrypted with AES-256-GCM at rest.";
  $("models-editor").innerHTML = "";
  addModelRow();
}

function startEditProvider(provider) {
  $("edit-provider-id").value = provider.id;
  $("form-heading").textContent = `Edit ${provider.name}`;
  $("btn-cancel-edit").classList.remove("hidden");
  $("btn-save-provider").textContent = "Update Provider";
  $("preset-select").value = provider.preset in PRESETS ? provider.preset : "custom";
  $("provider-name").value = provider.name || "";
  $("base-url").value = provider.base_url || "";
  $("api-key").value = "";
  $("api-key").required = false;
  $("api-key-hint-text").textContent = `Current key: ${provider.api_key_hint}. Leave blank to keep existing key, or paste a new key to rotate it.`;
  $("models-editor").innerHTML = "";
  const models = Array.isArray(provider.models) && provider.models.length > 0 ? provider.models : [{ id: "" }];
  for (const m of models) addModelRow(m);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function testProviderConnection(provider, btnEl, statusEl) {
  const rawBase = String(provider.base_url || "").trim().replace(/\/+$/, "");
  if (!rawBase || !/^https?:\/\//i.test(rawBase)) {
    statusEl.className = "provider-test-status is-error";
    statusEl.textContent = "Invalid base URL.";
    return;
  }
  btnEl.disabled = true;
  const origLabel = btnEl.textContent;
  btnEl.textContent = "Testing…";
  statusEl.className = "provider-test-status";
  statusEl.textContent = `Checking ${rawBase}/models…`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const resp = await fetch(`${rawBase}/models`, {
      method: "GET",
      signal: ctrl.signal,
    });
    if (resp.ok) {
      statusEl.className = "provider-test-status is-ok";
      statusEl.textContent = `Endpoint reachable (HTTP ${resp.status}). Ready to use in /model.`;
    } else if (resp.status === 401 || resp.status === 403) {
      statusEl.className = "provider-test-status is-ok";
      statusEl.textContent = `Endpoint reachable (HTTP ${resp.status} — API key is stored encrypted server-side and verified on first request).`;
    } else {
      statusEl.className = "provider-test-status is-error";
      statusEl.textContent = `Endpoint returned HTTP ${resp.status}. Double-check the Base URL.`;
    }
  } catch (err) {
    statusEl.className = "provider-test-status is-error";
    statusEl.textContent =
      err?.name === "AbortError"
        ? "Connection timed out after 8s. Check the Base URL."
        : "Browser request blocked (CORS or unreachable host). Verify the Base URL or test from Openmi CLI.";
  } finally {
    clearTimeout(timer);
    btnEl.disabled = false;
    btnEl.textContent = origLabel;
  }
}

function renderProviders() {
  const listEl = $("providers-list");
  $("provider-count").textContent = String(savedProviders.length);

  if (savedProviders.length === 0) {
    listEl.innerHTML = `<div class="empty-state">No BYOK providers saved yet.</div>`;
    return;
  }

  listEl.innerHTML = savedProviders
    .map((p) => {
      const pills = (Array.isArray(p.models) ? p.models : [])
        .map((m) => `<span class="model-pill" title="${escapeHtml(m.id)}">${escapeHtml(m.display_name || m.id)}</span>`)
        .join("");
      return `
        <article class="provider-item" data-id="${escapeHtml(p.id)}">
          <div class="provider-item-head">
            <div class="provider-title">
              <span>${escapeHtml(p.name)}</span>
              <span class="badge badge-free">${escapeHtml(p.preset || "custom")}</span>
            </div>
            <div class="provider-actions">
              <button type="button" class="btn btn-sm btn-secondary btn-test-provider">Test Connection</button>
              <button type="button" class="btn btn-sm btn-secondary btn-edit-provider">Edit</button>
              <button type="button" class="btn btn-sm btn-danger btn-delete-provider">Delete</button>
            </div>
          </div>
          <div class="provider-meta mono">${escapeHtml(p.base_url)} · Key: ${escapeHtml(p.api_key_hint)}</div>
          <div class="model-pills">${pills}</div>
          <div class="provider-test-status hidden" role="status"></div>
        </article>
      `;
    })
    .join("");

  for (const card of listEl.querySelectorAll(".provider-item")) {
    const id = card.getAttribute("data-id");
    const provider = savedProviders.find((p) => p.id === id);
    if (!provider) continue;

    const testBtn = card.querySelector(".btn-test-provider");
    const testStatus = card.querySelector(".provider-test-status");
    testBtn.addEventListener("click", () => {
      testStatus.classList.remove("hidden");
      testProviderConnection(provider, testBtn, testStatus);
    });

    card.querySelector(".btn-edit-provider").addEventListener("click", () => {
      showBanner("");
      startEditProvider(provider);
    });

    card.querySelector(".btn-delete-provider").addEventListener("click", async () => {
      if (!confirm(`Delete provider "${provider.name}" and remove its models from /model?`)) return;
      await deleteProvider(provider.id);
    });
  }
}

async function apiFetch(url, options = {}) {
  if (!currentSession?.access_token) {
    throw new Error("Please sign in first.");
  }
  const resp = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${currentSession.access_token}`,
      ...(options.headers || {}),
    },
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.message || data.error || `Request failed (HTTP ${resp.status})`);
  }
  return data;
}

async function loadProviders() {
  showBanner("");
  try {
    const data = await apiFetch(PROVIDERS_ENDPOINT, { method: "GET" });
    savedProviders = Array.isArray(data.providers) ? data.providers : [];
    if (Array.isArray(data.free_api_presets) && data.free_api_presets.length > 0) {
      const defaultsById = new Map(DEFAULT_FREE_API_PRESETS.map((p) => [p.id, p]));
      freeApiPresets = data.free_api_presets
        .filter((p) => p?.id !== "mistral")
        .map((p) => {
          if (p?.id === "cerebras" && p.default_model === "llama-3.3-70b") {
            return { ...p, ...defaultsById.get("cerebras") };
          }
          return p;
        });
    }
    renderProviders();
    renderFreeApiPanel();
  } catch (err) {
    showBanner(err instanceof Error ? err.message : String(err), "error");
  }
}

function getFreeApiChain() {
  return savedProviders
    .filter((p) => Boolean(p.is_free_api))
    .sort((a, b) => (a.free_api_priority ?? 100) - (b.free_api_priority ?? 100));
}

function setActiveTab(tab) {
  activeTab = tab === "free-api" ? "free-api" : "byok";
  const isFree = activeTab === "free-api";
  $("tab-byok-all")?.classList.toggle("is-active", !isFree);
  $("tab-byok-all")?.setAttribute("aria-selected", String(!isFree));
  $("tab-free-api")?.classList.toggle("is-active", isFree);
  $("tab-free-api")?.setAttribute("aria-selected", String(isFree));
  if (currentSession?.user) {
    $("byok-section")?.classList.toggle("hidden", isFree);
    $("free-api-section")?.classList.toggle("hidden", !isFree);
  }
}

function openFreeQuickForm(preset) {
  $("free-quick-preset").value = preset.id || "custom";
  $("free-api-quick-title").textContent = `Add ${preset.label} to Free API`;
  $("free-quick-name").value = preset.label || "";
  $("free-quick-base-url").value = preset.base_url || "";
  $("free-quick-model").value = preset.default_model || "";
  $("free-quick-ctx").value = String(preset.context_window || 32768);
  $("free-quick-key").value = "";
  const link = $("free-quick-key-link");
  if (preset.key_url) {
    link.href = preset.key_url;
    link.classList.remove("hidden");
  } else {
    link.classList.add("hidden");
  }
  $("free-api-quick-form").classList.remove("hidden");
  $("free-quick-key").focus();
}

async function reorderFreeApiChain(newIds) {
  showBanner("");
  try {
    const data = await apiFetch(PROVIDERS_ENDPOINT, {
      method: "PATCH",
      body: JSON.stringify({ reorder_free_api: newIds }),
    });
    if (Array.isArray(data.providers)) {
      savedProviders = data.providers;
      renderProviders();
      renderFreeApiPanel();
    } else {
      await loadProviders();
    }
  } catch (err) {
    showBanner(err instanceof Error ? err.message : String(err), "error");
  }
}

async function patchFreeApiProvider(payload, successMsg = "") {
  showBanner("");
  try {
    await apiFetch(PROVIDERS_ENDPOINT, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    if (successMsg) showBanner(successMsg, "success");
    await loadProviders();
  } catch (err) {
    showBanner(err instanceof Error ? err.message : String(err), "error");
  }
}

function renderFreeApiPanel() {
  const chain = getFreeApiChain();
  const enabledCount = chain.filter((p) => p.free_api_enabled !== false).length;
  const tabCount = $("free-api-tab-count");
  if (tabCount) tabCount.textContent = String(enabledCount);

  const chainEl = $("free-api-chain-list");
  if (chainEl) {
    if (chain.length === 0) {
      chainEl.innerHTML = `<div class="empty-state">No Free API providers configured yet. Pick a preset below (like Gemini, Groq, or OpenRouter) to build your automatic backup team.</div>`;
    } else {
      chainEl.innerHTML = chain
        .map((p, idx) => {
          const enabled = p.free_api_enabled !== false;
          const cooldownSecs = Number(p.cooldown_remaining_secs || 0);
          const statusClass = !enabled ? "" : cooldownSecs > 0 ? "is-cooldown" : "is-ready";
          const statusText = !enabled
            ? "Paused"
            : cooldownSecs > 0
              ? `Cooldown · ${cooldownSecs}s`
              : "Ready";
          const modelLabel = p.free_api_model || (Array.isArray(p.models) && p.models[0]?.id) || "default";
          const ctxLabel = `${Math.round((p.free_api_context_window || 32768) / 1000)}k ctx`;
          return `
            <div class="free-api-chain-item ${enabled ? "" : "is-disabled"}" data-id="${escapeHtml(p.id)}">
              <div style="display:flex;align-items:center;gap:12px;min-width:0;flex:1 1 240px;">
                <span class="free-api-rank">#${idx + 1}</span>
                <div style="min-width:0;">
                  <div class="provider-title">
                    <span>${escapeHtml(p.name)}</span>
                    <span class="free-api-status ${statusClass}">${escapeHtml(statusText)}</span>
                  </div>
                  <div class="provider-meta mono">${escapeHtml(modelLabel)} · ${escapeHtml(ctxLabel)} · Key: ${escapeHtml(p.api_key_hint)}</div>
                </div>
              </div>
              <div class="provider-actions">
                <button type="button" class="btn btn-sm btn-secondary btn-free-up" ${idx === 0 ? "disabled" : ""} title="Move up">↑</button>
                <button type="button" class="btn btn-sm btn-secondary btn-free-down" ${idx === chain.length - 1 ? "disabled" : ""} title="Move down">↓</button>
                ${cooldownSecs > 0 ? `<button type="button" class="btn btn-sm btn-secondary btn-free-reset-cd">Clear timeout</button>` : ""}
                <button type="button" class="btn btn-sm btn-secondary btn-free-toggle">${enabled ? "Disable" : "Enable"}</button>
                <button type="button" class="btn btn-sm btn-danger btn-free-remove">Remove</button>
              </div>
            </div>
          `;
        })
        .join("");

      const chainIds = chain.map((p) => p.id);
      chainEl.querySelectorAll(".free-api-chain-item").forEach((el, idx) => {
        const id = el.getAttribute("data-id");
        const prov = chain[idx];
        el.querySelector(".btn-free-up")?.addEventListener("click", () => {
          if (idx <= 0) return;
          const next = [...chainIds];
          [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
          reorderFreeApiChain(next);
        });
        el.querySelector(".btn-free-down")?.addEventListener("click", () => {
          if (idx >= chainIds.length - 1) return;
          const next = [...chainIds];
          [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
          reorderFreeApiChain(next);
        });
        el.querySelector(".btn-free-reset-cd")?.addEventListener("click", () => {
          patchFreeApiProvider({ id, clear_cooldown: true }, `Cleared cooldown for ${prov.name}.`);
        });
        el.querySelector(".btn-free-toggle")?.addEventListener("click", () => {
          const nextEnabled = prov.free_api_enabled === false;
          patchFreeApiProvider({ id, free_api_enabled: nextEnabled });
          window.openmiTrackByok?.(nextEnabled ? "enabled" : "disabled", prov.preset || "custom", "free_api");
        });
        el.querySelector(".btn-free-remove")?.addEventListener("click", () => {
          patchFreeApiProvider({ id, is_free_api: false }, `Removed ${prov.name} from Free API chain.`);
          window.openmiTrackByok?.("disabled", prov.preset || "custom", "free_api");
        });
      });
    }
  }

  const presetsGrid = $("free-api-presets-grid");
  if (presetsGrid) {
    presetsGrid.innerHTML = freeApiPresets
      .map((preset) => {
        const already = chain.some((p) => p.preset === preset.id);
        return `
          <div class="free-api-preset-card">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
              <strong style="font-size:13.5px;">${escapeHtml(preset.label)}</strong>
              ${already ? `<span class="free-api-status is-ready">In chain</span>` : ""}
            </div>
            <div class="field-hint">${escapeHtml(preset.hint || "")}</div>
            <div class="provider-meta mono">${escapeHtml(preset.default_model)} · ${Math.round((preset.context_window || 32768) / 1000)}k ctx</div>
            <div style="margin-top:4px;">
              <button type="button" class="btn btn-sm btn-secondary btn-pick-free-preset" data-preset="${escapeHtml(preset.id)}">
                ${already ? "+ Add another key" : "+ Add key"}
              </button>
            </div>
          </div>
        `;
      })
      .join("");

    presetsGrid.querySelectorAll(".btn-pick-free-preset").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = btn.getAttribute("data-preset");
        const preset = freeApiPresets.find((x) => x.id === pid);
        if (preset) openFreeQuickForm(preset);
      });
    });
  }

  const existingList = $("free-api-existing-list");
  const existingCard = $("free-api-existing-card");
  if (existingList && existingCard) {
    const others = savedProviders.filter((p) => !p.is_free_api);
    if (others.length === 0) {
      existingCard.classList.add("hidden");
    } else {
      existingCard.classList.remove("hidden");
      existingList.innerHTML = others
        .map((p) => {
          const firstModel = (Array.isArray(p.models) && p.models[0]?.id) || "";
          return `
            <div class="free-api-chain-item" data-id="${escapeHtml(p.id)}">
              <div>
                <div class="provider-title">${escapeHtml(p.name)}</div>
                <div class="provider-meta mono">${escapeHtml(firstModel || p.base_url)} · Key: ${escapeHtml(p.api_key_hint)}</div>
              </div>
              <button type="button" class="btn btn-sm btn-secondary btn-include-byok">+ Add to Free API</button>
            </div>
          `;
        })
        .join("");
      existingList.querySelectorAll(".btn-include-byok").forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.closest(".free-api-chain-item")?.getAttribute("data-id");
          const prov = others.find((x) => x.id === id);
          if (!prov) return;
          const firstModel = (Array.isArray(prov.models) && prov.models[0]?.id) || "";
          const ctx = (Array.isArray(prov.models) && prov.models[0]?.context_window) || 32768;
          patchFreeApiProvider(
            {
              id: prov.id,
              is_free_api: true,
              free_api_enabled: true,
              free_api_priority: chain.length + 1,
              free_api_model: firstModel,
              free_api_context_window: ctx,
            },
            `Added ${prov.name} to your Free API failover chain!`,
          );
          window.openmiTrackByok?.("enabled", prov.preset || "custom", "free_api");
        });
      });
    }
  }
}

async function handleFreeQuickSubmit(ev) {
  ev.preventDefault();
  showBanner("");
  const preset = $("free-quick-preset").value || "custom";
  const name = $("free-quick-name").value.trim();
  const baseUrl = $("free-quick-base-url").value.trim();
  const model = $("free-quick-model").value.trim();
  const ctxVal = Number($("free-quick-ctx").value);
  const apiKey = $("free-quick-key").value.trim();

  if (!name || !baseUrl || !model || !apiKey) {
    showBanner("Name, Base URL, Model ID, and API Key are all required.", "error");
    return;
  }

  const saveBtn = $("btn-save-free-quick");
  saveBtn.disabled = true;
  try {
    const ctx = Number.isFinite(ctxVal) && ctxVal >= 4096 ? Math.floor(ctxVal) : 32768;
    await apiFetch(PROVIDERS_ENDPOINT, {
      method: "POST",
      body: JSON.stringify({
        preset,
        name,
        base_url: baseUrl,
        api_key: apiKey,
        models: [{ id: model, context_window: ctx }],
        is_free_api: true,
        free_api_enabled: true,
        free_api_priority: getFreeApiChain().length + 1,
        free_api_model: model,
        free_api_context_window: ctx,
      }),
    });
    window.openmiTrackByok?.("added", preset, "free_api", { model_id: model });
    $("free-api-quick-form").classList.add("hidden");
    $("free-quick-key").value = "";
    showBanner(`Added ${name} to Free API! Select "Free API (Auto)" in /model to use it.`, "success");
    await loadProviders();
  } catch (err) {
    showBanner(err instanceof Error ? err.message : String(err), "error");
  } finally {
    saveBtn.disabled = false;
  }
}

async function deleteProvider(id) {
  showBanner("");
  const existing = savedProviders.find((p) => p.id === id);
  try {
    await apiFetch(`${PROVIDERS_ENDPOINT}?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    window.openmiTrackByok?.(
      "deleted",
      existing?.preset || "custom",
      existing?.is_free_api ? "free_api" : "byok",
    );
    if ($("edit-provider-id").value === id) resetForm();
    showBanner("Provider removed. Run /model in Openmi to refresh.", "success");
    await loadProviders();
  } catch (err) {
    showBanner(err instanceof Error ? err.message : String(err), "error");
  }
}

async function handleFormSubmit(ev) {
  ev.preventDefault();
  showBanner("");

  const editId = $("edit-provider-id").value.trim();
  const preset = $("preset-select").value;
  const name = $("provider-name").value.trim();
  const baseUrl = $("base-url").value.trim();
  const apiKey = $("api-key").value.trim();
  const models = collectModelsFromEditor();

  if (!name) {
    showBanner("Display Name is required.", "error");
    $("provider-name")?.focus();
    return;
  }
  if (!baseUrl || !/^https?:\/\/.+/i.test(baseUrl)) {
    showBanner("Enter a valid Base URL starting with https:// (e.g. https://openrouter.ai/api/v1).", "error");
    $("base-url")?.focus();
    return;
  }
  if (!editId && !apiKey) {
    showBanner("API Key is required when adding a new provider.", "error");
    $("api-key")?.focus();
    return;
  }
  if (models.length === 0) {
    showBanner("Add at least one Model ID so it appears in /model.", "error");
    $("models-editor")?.querySelector(".model-id-input")?.focus();
    return;
  }

  const saveBtn = $("btn-save-provider");
  saveBtn.disabled = true;
  try {
    if (editId) {
      await apiFetch(PROVIDERS_ENDPOINT, {
        method: "PATCH",
        body: JSON.stringify({
          id: editId,
          preset,
          name,
          base_url: baseUrl,
          ...(apiKey ? { api_key: apiKey } : {}),
          models,
        }),
      });
      window.openmiTrackByok?.("updated", preset, "byok", { model_count: models.length });
      showBanner("Provider updated! Run /model in Openmi to use your models.", "success");
    } else {
      await apiFetch(PROVIDERS_ENDPOINT, {
        method: "POST",
        body: JSON.stringify({
          preset,
          name,
          base_url: baseUrl,
          api_key: apiKey,
          models,
        }),
      });
      window.openmiTrackByok?.("added", preset, "byok", { model_count: models.length });
      showBanner("Provider saved! Run /model in Openmi to select your custom models.", "success");
    }
    resetForm();
    await loadProviders();
  } catch (err) {
    showBanner(err instanceof Error ? err.message : String(err), "error");
  } finally {
    saveBtn.disabled = false;
  }
}

function applySession(session) {
  currentSession = session;
  if (session?.user) {
    $("sidebar-account").classList.remove("hidden");
    $("sidebar-signin-btn").classList.add("hidden");
    $("sidebar-email").textContent = session.user.email || session.user.id;
    $("signed-out-section").classList.add("hidden");
    $("byok-mode-bar")?.classList.remove("hidden");
    setActiveTab(activeTab);
    loadProviders();
  } else {
    $("sidebar-account").classList.add("hidden");
    $("sidebar-signin-btn").classList.remove("hidden");
    $("signed-out-section").classList.remove("hidden");
    $("byok-mode-bar")?.classList.add("hidden");
    $("byok-section").classList.add("hidden");
    $("free-api-section")?.classList.add("hidden");
  }
}

$("preset-select").addEventListener("change", () => {
  const key = $("preset-select").value;
  const preset = PRESETS[key] || PRESETS.custom;
  if (!$("edit-provider-id").value) {
    $("provider-name").value = preset.label;
    if (preset.base_url) $("base-url").value = preset.base_url;
  } else if (preset.base_url) {
    $("base-url").value = preset.base_url;
  }
  for (const input of $("models-editor").querySelectorAll(".model-id-input")) {
    input.placeholder = preset.exampleModel;
  }
});

$("tab-byok-all")?.addEventListener("click", () => {
  setActiveTab("byok");
  window.openmiTrackFeature?.("byok_manage");
});
$("tab-free-api")?.addEventListener("click", () => {
  setActiveTab("free-api");
  window.openmiTrackFeature?.("free_api_failover");
});
$("btn-cancel-free-quick")?.addEventListener("click", () => {
  $("free-api-quick-form").classList.add("hidden");
});
$("free-api-quick-form")?.addEventListener("submit", handleFreeQuickSubmit);
$("btn-add-model-row").addEventListener("click", () => addModelRow());
$("btn-cancel-edit").addEventListener("click", () => {
  showBanner("");
  resetForm();
});
$("provider-form").addEventListener("submit", handleFormSubmit);
$("btn-refresh").addEventListener("click", () => {
  if (currentSession) loadProviders();
});
$("btn-signout").addEventListener("click", async () => {
  await supabase.auth.signOut();
  applySession(null);
});

resetForm();
supabase.auth.getSession().then(({ data }) => applySession(data.session));
supabase.auth.onAuthStateChange((_event, session) => applySession(session));
