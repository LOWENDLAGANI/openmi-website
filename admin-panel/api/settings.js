import { providerModelsUrl, requestProviderModels } from "./_provider-probe.js";
import { handleDiscounts } from "./_discounts.js";
import { getSupabaseConfig, maskApiKey, readBody, requireAdminAuth, sendJson, supabaseFetch } from "./_supabase.js";

const DEFAULT_PAYMENT_LINK = "https://sociabuzz.com/minetallestmc/tribe";

const DEFAULT_MODELS = [
  { id: "openmi-default", label: "Openmi Default", context_window: 128000, credit_cost: 3, token_multiplier: 1.0, paid_only: false, ultra_only: false, supports_vision: true },
  { id: "openai/gpt-4o-mini", label: "GPT-4o Mini", context_window: 128000, credit_cost: 2, token_multiplier: 1.0, paid_only: false, ultra_only: false, supports_vision: true },
  { id: "openai/gpt-4o", label: "GPT-4o", context_window: 128000, credit_cost: 3, token_multiplier: 8.0, paid_only: true, ultra_only: false, supports_vision: true },
  { id: "anthropic/claude-3.5-sonnet", label: "Claude 3.5 Sonnet", context_window: 200000, credit_cost: 3, token_multiplier: 10.0, paid_only: true, ultra_only: false, supports_vision: true },
];

async function fetchRow() {
  const rows = await supabaseFetch("/rest/v1/app_settings?id=eq.1&select=*");
  if (Array.isArray(rows) && rows.length > 0) return rows[0];
  const inserted = await supabaseFetch("/rest/v1/app_settings", {
    method: "POST",
    headers: { Prefer: "return=representation,resolution=merge-duplicates" },
    body: JSON.stringify({ id: 1 }),
  });
  return Array.isArray(inserted) ? inserted[0] : inserted;
}

const MAX_MODEL_FALLBACKS = 10;
const MAX_FREE_POOL_MODELS = 20;

function normalizeFreePoolModels(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list) {
    if (out.length >= MAX_FREE_POOL_MODELS) break;
    if (typeof raw === "string") {
      const id = raw.trim().slice(0, 160);
      if (id) out.push({ id, label: "", active: false, note: "" });
      continue;
    }
    if (!raw || typeof raw !== "object") continue;
    const id = typeof raw.id === "string" ? raw.id.trim().slice(0, 160) : "";
    if (!id) continue;
    const label = typeof raw.label === "string" ? raw.label.trim().slice(0, 100) : "";
    const note = typeof raw.note === "string" ? raw.note.trim().slice(0, 80) : "";
    out.push({
      id,
      ...(label ? { label } : {}),
      ...(raw.active === true ? { active: true } : {}),
      ...(note ? { note } : {}),
    });
  }
  return out;
}

// Normalizes the catalog. `existing` is the currently stored catalog so a blank per-model
// `api_key` keeps the previously saved key (keys are never sent back to the browser).
function normalizeModels(list, existing = [], { validateUrls = false, allowEmpty = false } = {}) {
  if (!Array.isArray(list) || list.length === 0) return allowEmpty ? [] : DEFAULT_MODELS;
  const existingById = new Map(
    (Array.isArray(existing) ? existing : [])
      .filter((m) => m && typeof m.id === "string")
      .map((m) => [m.id.trim(), m]),
  );
  return list
    .filter((m) => m && typeof m.id === "string" && m.id.trim())
    .map((m) => {
      const id = m.id.trim();
      const prev = existingById.get(id);
      let apiKey = typeof m.api_key === "string" ? m.api_key.trim() : "";
      if (m.clear_api_key === true) apiKey = "";
      else if (!apiKey) apiKey = String(prev?.api_key || "");
      const baseUrl = typeof m.base_url === "string" ? m.base_url.trim().replace(/\/+$/, "") : "";
      if (validateUrls && baseUrl) {
        providerModelsUrl(baseUrl);
      }

      const prevFallbacks = Array.isArray(prev?.fallbacks) ? prev.fallbacks : [];
      const rawFallbacks = Array.isArray(m.fallbacks) ? m.fallbacks : [];
      const fallbacks = rawFallbacks
        .filter((fb) => fb && typeof fb.model === "string" && fb.model.trim())
        .slice(0, MAX_MODEL_FALLBACKS)
        .map((fb, fbIdx) => {
          const origIdx =
            typeof fb._orig_idx === "number" && Number.isInteger(fb._orig_idx) && fb._orig_idx >= 0
              ? fb._orig_idx
              : fbIdx;
          const prevFb = prevFallbacks[origIdx];
          let fbApiKey = typeof fb.api_key === "string" ? fb.api_key.trim() : "";
          if (fb.clear_api_key === true) fbApiKey = "";
          else if (!fbApiKey) fbApiKey = String(prevFb?.api_key || "");
          const fbBaseUrl =
            typeof fb.base_url === "string" ? fb.base_url.trim().replace(/\/+$/, "") : "";
          if (validateUrls && fbBaseUrl) {
            providerModelsUrl(fbBaseUrl);
          }
          return {
            model: fb.model.trim(),
            base_url: /^https?:\/\//i.test(fbBaseUrl) ? fbBaseUrl : "",
            api_key: fbApiKey,
          };
        });

      const supportsVision =
        typeof m.supports_vision === "boolean"
          ? m.supports_vision
          : m.supports_vision === null
            ? undefined
            : typeof prev?.supports_vision === "boolean"
              ? prev.supports_vision
              : undefined;

      const freePoolModels = Array.isArray(m.free_pool_models)
        ? normalizeFreePoolModels(m.free_pool_models)
        : Array.isArray(prev?.free_pool_models)
          ? normalizeFreePoolModels(prev.free_pool_models)
          : [];

      return {
        id,
        label: String(m.label || m.display_name || m.id).trim(),
        display_name: String(m.display_name || "").trim(),
        description: String(m.description || "").trim().slice(0, 140),
        base_url: /^https?:\/\//i.test(baseUrl) ? baseUrl : "",
        api_key: apiKey,
        fallbacks,
        ...(freePoolModels.length > 0 ? { free_pool_models: freePoolModels } : {}),
        ...(supportsVision !== undefined ? { supports_vision: supportsVision } : {}),
        _rest: m,
      };
    })
    .map(({ _rest: m, ...base }) => {
      const freeUnlimited = Boolean(m.free_unlimited);
      const rawTokenLimit = Number(m.secret_daily_token_limit);
      const rawReqLimit = Number(m.secret_daily_request_limit);
      return {
        ...base,
        context_window: Math.max(1000, Math.floor(Number(m.context_window) || 128000)),
        credit_cost:
          typeof m.credit_cost === "number" && Number.isFinite(m.credit_cost) && m.credit_cost >= 0
            ? Math.floor(m.credit_cost)
            : 3,
        token_multiplier:
          typeof m.token_multiplier === "number" && Number.isFinite(m.token_multiplier) && m.token_multiplier >= 0
            ? Number(m.token_multiplier)
            : 1.0,
        paid_only: Boolean(m.ultra_only) || Boolean(m.paid_only),
        ultra_only: Boolean(m.ultra_only),
        free_unlimited: freeUnlimited,
        requires_data_consent: Boolean(m.requires_data_consent),
        main_agent_only: Boolean(m.main_agent_only),
        secret_daily_token_limit:
          Number.isFinite(rawTokenLimit) && rawTokenLimit > 0 ? Math.floor(rawTokenLimit) : 0,
        secret_daily_request_limit:
          Number.isFinite(rawReqLimit) && rawReqLimit > 0 ? Math.floor(rawReqLimit) : 0,
      };
    });
}

// Public/admin-safe view of a model: secrets are replaced by `has_api_key` + masked preview.
function publicModel(m) {
  const { api_key, fallbacks, ...rest } = m;
  const key = String(api_key || "");
  const safeFallbacks = (Array.isArray(fallbacks) ? fallbacks : [])
    .slice(0, MAX_MODEL_FALLBACKS)
    .map((fb) => {
      const { api_key: fbKey, ...fbRest } = fb;
      const k = String(fbKey || "");
      return { ...fbRest, has_api_key: k.length > 0, api_key_masked: maskApiKey(k) };
    });
  return {
    ...rest,
    has_api_key: key.length > 0,
    api_key_masked: maskApiKey(key),
    fallbacks: safeFallbacks,
    free_pool_models: normalizeFreePoolModels(m.free_pool_models),
  };
}

function formatSettings(row, supabaseUrl) {
  const apiKey = String(row?.llm_api_key || "");
  return {
    supabase_url: supabaseUrl,
    ai_enabled: row?.ai_enabled !== false,
    captcha_enabled: row?.captcha_enabled !== false,
    llm_base_url: row?.llm_base_url || "https://openrouter.ai/api/v1",
    has_api_key: apiKey.trim().length > 0,
    llm_api_key_masked: maskApiKey(apiKey),
    llm_default_model: row?.llm_default_model || "openai/gpt-4o-mini",
    credit_cost: typeof row?.credit_cost === "number" ? row.credit_cost : 3,
    free_starter_quota: typeof row?.free_starter_quota === "number" ? row.free_starter_quota : 2000000,
    starter_max_claims_per_device:
      typeof row?.starter_max_claims_per_device === "number" ? row.starter_max_claims_per_device : 1,
    starter_max_claims_per_ip:
      typeof row?.starter_max_claims_per_ip === "number" ? row.starter_max_claims_per_ip : 2,
    starter_max_claims_per_subnet:
      typeof row?.starter_max_claims_per_subnet === "number" ? row.starter_max_claims_per_subnet : 5,
    starter_ip_window_hours:
      typeof row?.starter_ip_window_hours === "number" ? row.starter_ip_window_hours : 168,
    starter_require_turnstile: row?.starter_require_turnstile !== false,
    starter_block_disposable_emails: row?.starter_block_disposable_emails !== false,
    pass_15_quota: typeof row?.pass_15_quota === "number" ? row.pass_15_quota : 25000000,
    pass_30_quota: typeof row?.pass_30_quota === "number" ? row.pass_30_quota : 50000000,
    ultra_30_quota: typeof row?.ultra_30_quota === "number" ? row.ultra_30_quota : 200000000,
    coin_quota_units: typeof row?.coin_quota_units === "number" ? row.coin_quota_units : 1000000,
    default_token_multiplier:
      typeof row?.default_token_multiplier === "number" ? row.default_token_multiplier : 1.0,
    cogs_usd_per_million_units:
      typeof row?.cogs_usd_per_million_units === "number" ? Number(row.cogs_usd_per_million_units) : 0.5,
    myr_per_usd: typeof row?.myr_per_usd === "number" ? Number(row.myr_per_usd) : 4.45,
    pass_duration_minutes: typeof row?.pass_duration_minutes === "number" ? row.pass_duration_minutes : 60,
    free_rpm: typeof row?.free_rpm === "number" ? row.free_rpm : 30,
    paid_rpm: typeof row?.paid_rpm === "number" ? row.paid_rpm : 60,
    free_burst_10s: typeof row?.free_burst_10s === "number" ? row.free_burst_10s : 10,
    paid_burst_10s: typeof row?.paid_burst_10s === "number" ? row.paid_burst_10s : 20,
    free_tpm: typeof row?.free_tpm === "number" ? row.free_tpm : 400000,
    paid_tpm: typeof row?.paid_tpm === "number" ? row.paid_tpm : 1000000,
    free_max_concurrency: typeof row?.free_max_concurrency === "number" ? row.free_max_concurrency : 3,
    paid_max_concurrency: typeof row?.paid_max_concurrency === "number" ? row.paid_max_concurrency : 6,
    free_max_input_tokens: typeof row?.free_max_input_tokens === "number" ? row.free_max_input_tokens : 100000,
    paid_max_input_tokens: typeof row?.paid_max_input_tokens === "number" ? row.paid_max_input_tokens : 180000,
    free_max_output_tokens: typeof row?.free_max_output_tokens === "number" ? row.free_max_output_tokens : 8192,
    paid_max_output_tokens: typeof row?.paid_max_output_tokens === "number" ? row.paid_max_output_tokens : 16384,
    free_thinking_enabled: row?.free_thinking_enabled !== false,
    paid_thinking_enabled: row?.paid_thinking_enabled !== false,
    ultra_thinking_enabled: row?.ultra_thinking_enabled !== false,
    ip_chat_rpm: typeof row?.ip_chat_rpm === "number" ? row.ip_chat_rpm : 90,
    global_chat_rpm: typeof row?.global_chat_rpm === "number" ? row.global_chat_rpm : 600,
    global_daily_token_limit:
      typeof row?.global_daily_token_limit === "number" ? row.global_daily_token_limit : 20000000,
    queue_enabled: row?.queue_enabled !== false,
    queue_default_provider_concurrency:
      typeof row?.queue_default_provider_concurrency === "number" ? row.queue_default_provider_concurrency : 25,
    queue_free_reserved_pct:
      typeof row?.queue_free_reserved_pct === "number" ? row.queue_free_reserved_pct : 20,
    queue_sse_wait_secs:
      typeof row?.queue_sse_wait_secs === "number" ? row.queue_sse_wait_secs : 25,
    queue_max_depth:
      typeof row?.queue_max_depth === "number" ? row.queue_max_depth : 250,
    queue_provider_overrides:
      row?.queue_provider_overrides && typeof row.queue_provider_overrides === "object" && !Array.isArray(row.queue_provider_overrides)
        ? row.queue_provider_overrides
        : {},
    payment_link: row?.payment_link || DEFAULT_PAYMENT_LINK,
    topup_paused: Boolean(row?.topup_paused),
    paygate_enabled: Boolean(row?.paygate_enabled),
    referral_enabled: row?.referral_enabled !== false,
    referral_inviter_coins: Number(row?.referral_inviter_coins ?? 3),
    referral_invitee_coins: Number(row?.referral_invitee_coins ?? 3),
    pass_15_coin_cost: typeof row?.pass_15_coin_cost === "number" && row.pass_15_coin_cost > 0 ? row.pass_15_coin_cost : 15,
    pass_30_coin_cost: typeof row?.pass_30_coin_cost === "number" && row.pass_30_coin_cost > 0 ? row.pass_30_coin_cost : 29,
    ultra_30_coin_cost: typeof row?.ultra_30_coin_cost === "number" && row.ultra_30_coin_cost > 0 ? row.ultra_30_coin_cost : 89,
    sponsor_7d_price_myr: Number(row?.sponsor_7d_price_myr ?? 25),
    sponsor_14d_price_myr: Number(row?.sponsor_14d_price_myr ?? 45),
    sponsor_30d_price_myr: Number(row?.sponsor_30d_price_myr ?? 80),
    min_app_version: String(row?.min_app_version || "").trim(),
    force_update: Boolean(row?.force_update),
    min_cli_version: String(row?.min_cli_version || "").trim(),
    cli_force_update: Boolean(row?.cli_force_update),
    min_desktop_version: String(row?.min_desktop_version || "").trim(),
    desktop_force_update: Boolean(row?.desktop_force_update),
    version_block_message: String(row?.version_block_message || "").trim(),
    ...(() => {
      const total =
        typeof row?.free_pool_total_tokens === "number" && Number.isFinite(row.free_pool_total_tokens)
          ? Math.max(0, Math.floor(row.free_pool_total_tokens))
          : 100000000;
      const remaining =
        typeof row?.free_pool_remaining_tokens === "number" && Number.isFinite(row.free_pool_remaining_tokens)
          ? Math.max(0, Math.floor(row.free_pool_remaining_tokens))
          : 100000000;
      const pct =
        total <= 0 || remaining <= 0
          ? 0
          : Math.max(0, Math.min(100, Math.round((remaining / total) * 100)));
      return {
        free_pool_total_tokens: total,
        free_pool_remaining_tokens: remaining,
        free_pool_availability_pct: pct,
        free_pool_meter_visible: row?.free_pool_meter_visible !== false,
      };
    })(),
    models: normalizeModels(row?.models, row?.models).map(publicModel),
    chat_models: normalizeModels(row?.chat_models, row?.chat_models, { allowEmpty: true }).map(publicModel),
    updated_at: row?.updated_at || null,
  };
}

export default async function handler(req, res) {
  // Pricing discounts live behind /api/settings?resource=discounts so the admin project
  // stays within Vercel's 12-Serverless-Function limit (helper modules start with "_").
  let resource = String(req.query?.resource || "").trim();
  if (!resource && req.url) {
    try {
      resource = new URL(req.url, "http://localhost").searchParams.get("resource") || "";
    } catch {
      resource = "";
    }
  }
  if (resource === "discounts") {
    return handleDiscounts(req, res);
  }

  try {
    if (!(await requireAdminAuth(req, res))) return;
    const { url: supabaseUrl } = getSupabaseConfig();

    if (req.method === "GET") {
      const row = await fetchRow();
      return sendJson(res, 200, formatSettings(row, supabaseUrl));
    }

    if (req.method === "POST" || req.method === "PATCH") {
      const body = await readBody(req);

      if (body.action === "test_llm") {
        const row = await fetchRow();
        const savedBaseUrl = String(row?.llm_base_url || "https://openrouter.ai/api/v1").replace(
          /\/+$/,
          "",
        );
        const requestedBaseUrl = typeof body.llm_base_url === "string" && body.llm_base_url.trim()
          ? body.llm_base_url.trim().replace(/\/+$/, "")
          : savedBaseUrl;
        if (!/^https:\/\//i.test(requestedBaseUrl)) {
          return sendJson(res, 400, { ok: false, error: "llm_base_url must be an https:// URL." });
        }
        let probeUrl;
        try {
          probeUrl = providerModelsUrl(requestedBaseUrl);
        } catch (err) {
          if (err.status !== 400) throw err;
          return sendJson(res, 400, { ok: false, error: err.message });
        }
        const suppliedKey = typeof body.llm_api_key === "string" ? body.llm_api_key.trim() : "";
        // Never transmit the stored API key to a different (unsaved) host to prevent key exfiltration.
        if (!suppliedKey && requestedBaseUrl !== savedBaseUrl) {
          return sendJson(res, 400, {
            ok: false,
            error: "Provide an API key (or save the base URL first) when testing a different host.",
          });
        }
        const key = suppliedKey || String(row?.llm_api_key || "").trim();
        if (!key) {
          return sendJson(res, 400, { ok: false, error: "No API key configured to test." });
        }
        const t0 = Date.now();
        let probe;
        try {
          probe = await requestProviderModels(probeUrl, key, 10000);
        } catch (err) {
          if (err.status !== 400) throw err;
          return sendJson(res, 400, { ok: false, error: err.message });
        }
        const latencyMs = Date.now() - t0;
        if (!probe.ok) {
          const errText = (await probe.text().catch(() => "")).slice(0, 240);
          return sendJson(res, 200, {
            ok: false,
            status: probe.status,
            latency_ms: latencyMs,
            error: errText || probe.statusText,
          });
        }
        await probe.body?.cancel().catch(() => {});
        return sendJson(res, 200, { ok: true, status: probe.status, latency_ms: latencyMs });
      }

      if (body.action === "adjust_free_pool") {
        const rpcPayload = {
          p_delta: 0,
          p_set_remaining: null,
          p_set_total: null,
          p_refill: Boolean(body.refill),
        };
        if (body.delta !== undefined && body.delta !== null && body.delta !== "") {
          const d = Number(body.delta);
          if (!Number.isFinite(d)) {
            return sendJson(res, 400, { error: "delta must be a finite number" });
          }
          rpcPayload.p_delta = Math.trunc(d);
        }
        if (body.set_remaining !== undefined && body.set_remaining !== null && body.set_remaining !== "") {
          const r = Number(body.set_remaining);
          if (!Number.isFinite(r) || r < 0) {
            return sendJson(res, 400, { error: "set_remaining must be >= 0" });
          }
          rpcPayload.p_set_remaining = Math.floor(r);
        }
        if (body.set_total !== undefined && body.set_total !== null && body.set_total !== "") {
          const t = Number(body.set_total);
          if (!Number.isFinite(t) || t < 0) {
            return sendJson(res, 400, { error: "set_total must be >= 0" });
          }
          rpcPayload.p_set_total = Math.floor(t);
        }
        await supabaseFetch("/rest/v1/rpc/adjust_free_pool_tokens", {
          method: "POST",
          body: JSON.stringify(rpcPayload),
        });
        const row = await fetchRow();
        return sendJson(res, 200, formatSettings(row, supabaseUrl));
      }

      const patch = { updated_at: new Date().toISOString() };
      if (typeof body.ai_enabled === "boolean") patch.ai_enabled = body.ai_enabled;
      if (typeof body.captcha_enabled === "boolean") patch.captcha_enabled = body.captcha_enabled;
      if (typeof body.free_pool_meter_visible === "boolean") {
        patch.free_pool_meter_visible = body.free_pool_meter_visible;
      }
      if (typeof body.starter_require_turnstile === "boolean") {
        patch.starter_require_turnstile = body.starter_require_turnstile;
      }
      if (typeof body.starter_block_disposable_emails === "boolean") {
        patch.starter_block_disposable_emails = body.starter_block_disposable_emails;
      }
      for (const key of [
        "starter_max_claims_per_device",
        "starter_max_claims_per_ip",
        "starter_max_claims_per_subnet",
        "starter_ip_window_hours",
      ]) {
        if (body[key] !== undefined) {
          const v = Math.floor(Number(body[key]) || 0);
          if (v < 1) return sendJson(res, 400, { error: `${key} must be >= 1` });
          patch[key] = v;
        }
      }
      if (typeof body.topup_paused === "boolean") patch.topup_paused = body.topup_paused;
      if (typeof body.paygate_enabled === "boolean") {
        patch.paygate_enabled = body.paygate_enabled;
      }
      if (typeof body.referral_enabled === "boolean") patch.referral_enabled = body.referral_enabled;
      if (body.referral_inviter_coins !== undefined) {
        patch.referral_inviter_coins = Math.max(0, Math.floor(Number(body.referral_inviter_coins) || 0));
      }
      if (body.referral_invitee_coins !== undefined) {
        patch.referral_invitee_coins = Math.max(0, Math.floor(Number(body.referral_invitee_coins) || 0));
      }
      if (body.pass_15_coin_cost !== undefined) {
        const v = Math.floor(Number(body.pass_15_coin_cost) || 0);
        if (v < 1) return sendJson(res, 400, { error: "pass_15_coin_cost must be >= 1" });
        patch.pass_15_coin_cost = v;
      }
      if (body.pass_30_coin_cost !== undefined) {
        const v = Math.floor(Number(body.pass_30_coin_cost) || 0);
        if (v < 1) return sendJson(res, 400, { error: "pass_30_coin_cost must be >= 1" });
        patch.pass_30_coin_cost = v;
      }
      for (const key of ["sponsor_7d_price_myr", "sponsor_14d_price_myr", "sponsor_30d_price_myr"]) {
        if (body[key] !== undefined) {
          const v = Math.round(Number(body[key]) * 100) / 100;
          if (!Number.isFinite(v) || v <= 0) return sendJson(res, 400, { error: `${key} must be > 0` });
          patch[key] = v;
        }
      }
      if (typeof body.llm_base_url === "string" && body.llm_base_url.trim()) {
        const candidateUrl = body.llm_base_url.trim().replace(/\/+$/, "");
        try {
          providerModelsUrl(candidateUrl);
        } catch (err) {
          if (err.status !== 400) throw err;
          return sendJson(res, 400, { error: err.message });
        }
        patch.llm_base_url = candidateUrl;
      }
      if (body.clear_api_key === true) {
        patch.llm_api_key = "";
      } else if (typeof body.llm_api_key === "string" && body.llm_api_key.trim()) {
        patch.llm_api_key = body.llm_api_key.trim();
      }
      if (typeof body.llm_default_model === "string" && body.llm_default_model.trim()) {
        patch.llm_default_model = body.llm_default_model.trim();
      }
      if (typeof body.payment_link === "string" && /^https?:\/\//i.test(body.payment_link.trim())) {
        patch.payment_link = body.payment_link.trim();
      }
      if (body.credit_cost !== undefined) {
        const cost = Number(body.credit_cost);
        if (!Number.isFinite(cost) || cost < 0) {
          return sendJson(res, 400, { error: "credit_cost must be >= 0" });
        }
        patch.credit_cost = Math.floor(cost);
      }
      for (const key of [
        "free_starter_quota",
        "pass_15_quota",
        "pass_30_quota",
        "ultra_30_quota",
      ]) {
        if (body[key] !== undefined) {
          const v = Number(body[key]);
          if (!Number.isFinite(v) || v < 0) {
            return sendJson(res, 400, { error: `${key} must be >= 0` });
          }
          patch[key] = Math.floor(v);
        }
      }
      if (body.ultra_30_coin_cost !== undefined) {
        const v = Math.floor(Number(body.ultra_30_coin_cost) || 0);
        if (v < 1) return sendJson(res, 400, { error: "ultra_30_coin_cost must be >= 1" });
        patch.ultra_30_coin_cost = v;
      }
      if (body.cogs_usd_per_million_units !== undefined) {
        const v = Number(body.cogs_usd_per_million_units);
        if (!Number.isFinite(v) || v < 0) {
          return sendJson(res, 400, { error: "cogs_usd_per_million_units must be >= 0" });
        }
        patch.cogs_usd_per_million_units = Math.round(v * 10000) / 10000;
      }
      if (body.myr_per_usd !== undefined) {
        const v = Number(body.myr_per_usd);
        if (!Number.isFinite(v) || v <= 0) {
          return sendJson(res, 400, { error: "myr_per_usd must be > 0" });
        }
        patch.myr_per_usd = Math.round(v * 10000) / 10000;
      }
      if (body.coin_quota_units !== undefined) {
        const v = Number(body.coin_quota_units);
        if (!Number.isFinite(v) || v < 1) {
          return sendJson(res, 400, { error: "coin_quota_units must be >= 1" });
        }
        patch.coin_quota_units = Math.floor(v);
      }
      if (body.default_token_multiplier !== undefined) {
        const v = Number(body.default_token_multiplier);
        if (!Number.isFinite(v) || v < 0) {
          return sendJson(res, 400, { error: "default_token_multiplier must be >= 0" });
        }
        patch.default_token_multiplier = Math.round(v * 100) / 100;
      }
      if (body.pass_duration_minutes !== undefined) {
        const v = Number(body.pass_duration_minutes);
        if (!Number.isFinite(v) || v < 1) {
          return sendJson(res, 400, { error: "pass_duration_minutes must be >= 1" });
        }
        patch.pass_duration_minutes = Math.floor(v);
      }
      const nonNegIntFields = [
        "free_rpm",
        "paid_rpm",
        "free_burst_10s",
        "paid_burst_10s",
        "free_tpm",
        "paid_tpm",
        "free_max_input_tokens",
        "paid_max_input_tokens",
        "ip_chat_rpm",
        "global_chat_rpm",
        "global_daily_token_limit",
      ];
      for (const field of nonNegIntFields) {
        if (body[field] !== undefined) {
          const v = Number(body[field]);
          if (!Number.isFinite(v) || v < 0) {
            return sendJson(res, 400, { error: `${field} must be >= 0` });
          }
          patch[field] = Math.floor(v);
        }
      }
      for (const field of ["free_max_concurrency", "paid_max_concurrency"]) {
        if (body[field] !== undefined) {
          const v = Number(body[field]);
          if (!Number.isFinite(v) || v < 1) {
            return sendJson(res, 400, { error: `${field} must be >= 1` });
          }
          patch[field] = Math.floor(v);
        }
      }
      for (const field of ["free_max_output_tokens", "paid_max_output_tokens"]) {
        if (body[field] !== undefined) {
          const v = Number(body[field]);
          if (!Number.isFinite(v) || v < 256) {
            return sendJson(res, 400, { error: `${field} must be >= 256` });
          }
          patch[field] = Math.floor(v);
        }
      }
      for (const field of ["free_thinking_enabled", "paid_thinking_enabled", "ultra_thinking_enabled"]) {
        if (typeof body[field] === "boolean") {
          patch[field] = body[field];
        }
      }
      if (body.queue_enabled !== undefined) {
        patch.queue_enabled = Boolean(body.queue_enabled);
      }
      const queueRanges = [
        ["queue_default_provider_concurrency", 1, 1000],
        ["queue_free_reserved_pct", 0, 80],
        ["queue_sse_wait_secs", 5, 90],
        ["queue_max_depth", 10, 5000],
      ];
      for (const [field, minVal, maxVal] of queueRanges) {
        if (body[field] !== undefined) {
          const v = Number(body[field]);
          if (!Number.isFinite(v) || v < minVal || v > maxVal) {
            return sendJson(res, 400, { error: `${field} must be between ${minVal} and ${maxVal}` });
          }
          patch[field] = Math.floor(v);
        }
      }
      if (body.queue_provider_overrides !== undefined) {
        let rawOverrides = body.queue_provider_overrides;
        if (typeof rawOverrides === "string") {
          const trimmed = rawOverrides.trim();
          if (!trimmed) {
            rawOverrides = {};
          } else {
            try {
              rawOverrides = JSON.parse(trimmed);
            } catch {
              return sendJson(res, 400, { error: "queue_provider_overrides must be valid JSON" });
            }
          }
        }
        if (!rawOverrides || typeof rawOverrides !== "object" || Array.isArray(rawOverrides)) {
          return sendJson(res, 400, { error: "queue_provider_overrides must be a JSON object" });
        }
        const cleanedOverrides = {};
        for (const [k, v] of Object.entries(rawOverrides)) {
          const cleanKey = String(k || "").trim().toLowerCase();
          const numVal = Number(v);
          if (!cleanKey || !Number.isFinite(numVal) || numVal < 1 || numVal > 1000) {
            return sendJson(res, 400, {
              error: `queue_provider_overrides entry "${k}" must map to a number between 1 and 1000`,
            });
          }
          cleanedOverrides[cleanKey] = Math.floor(numVal);
        }
        patch.queue_provider_overrides = cleanedOverrides;
      }
      const semverPattern = /^v?\d+(\.\d+){1,3}(-[0-9A-Za-z.-]+)?$/;
      for (const verKey of ["min_app_version", "min_cli_version", "min_desktop_version"]) {
        if (body[verKey] !== undefined) {
          const cleaned = String(body[verKey] || "").trim().replace(/^v/i, "").slice(0, 40);
          if (cleaned && !semverPattern.test(cleaned)) {
            return sendJson(res, 400, {
              error: `${verKey} must be a valid semver version like 2.0.4 (or empty to clear).`,
            });
          }
          patch[verKey] = cleaned;
        }
      }
      if (typeof body.force_update === "boolean") {
        patch.force_update = body.force_update;
      }
      if (typeof body.cli_force_update === "boolean") {
        patch.cli_force_update = body.cli_force_update;
      }
      if (typeof body.desktop_force_update === "boolean") {
        patch.desktop_force_update = body.desktop_force_update;
      }
      if (body.version_block_message !== undefined) {
        patch.version_block_message = String(body.version_block_message || "").trim().slice(0, 300);
      }

      if (Array.isArray(body.models) || Array.isArray(body.chat_models)) {
        const current = await fetchRow();
        if (Array.isArray(body.models)) {
          const cleaned = normalizeModels(body.models, current?.models, { validateUrls: true });
          if (cleaned.length === 0) {
            return sendJson(res, 400, { error: "At least one model is required." });
          }
          patch.models = cleaned;
        }
        if (Array.isArray(body.chat_models)) {
          patch.chat_models = normalizeModels(body.chat_models, current?.chat_models, {
            validateUrls: true,
            allowEmpty: true,
          });
        }
      }

      const updated = await supabaseFetch("/rest/v1/app_settings?id=eq.1", {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(patch),
      });
      const row = Array.isArray(updated) && updated.length > 0 ? updated[0] : await fetchRow();
      return sendJson(res, 200, formatSettings(row, supabaseUrl));
    }

    return sendJson(res, 405, { error: "Method not allowed" });
  } catch (err) {
    return sendJson(res, err.status || 500, { error: err.message || "Internal server error" });
  }
}
