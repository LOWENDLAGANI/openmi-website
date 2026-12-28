// Shared crypto, API key generation, and model pricing helpers for the Straitly.ai proxy.

export const API_KEY_PREFIX = "opm_live_";

/**
 * Computes lowercase hex SHA-256 digest of a UTF-8 string.
 */
export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Constant-time string comparison to prevent timing attacks on secret headers.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

/**
 * Generates a new cryptographically random `opm_live_...` API key,
 * returning the full raw key (to show once), its SHA-256 hash (to store),
 * and its short display prefix (e.g. `opm_live_ab12`).
 */
export async function generateProxyApiKey(): Promise<{
  rawKey: string;
  keyHash: string;
  keyPrefix: string;
}> {
  const randomBytes = new Uint8Array(24);
  crypto.getRandomValues(randomBytes);
  const token = Array.from(randomBytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const rawKey = `${API_KEY_PREFIX}${token}`;
  const keyHash = await sha256Hex(rawKey);
  const keyPrefix = `${API_KEY_PREFIX}${token.slice(0, 4)}`;
  return { rawKey, keyHash, keyPrefix };
}

export interface ModelRatePerMillion {
  prompt: number;
  completion: number;
}

// Default per-1M-token USD rates (used when Straitly.ai does not return an explicit cost field).
// Can be overridden or extended via the `MODEL_PRICING_JSON` env var:
// e.g. {"my-model":{"prompt":0.5,"completion":1.5}}
const DEFAULT_MODEL_RATES: Record<string, ModelRatePerMillion> = {
  "gpt-4o": { prompt: 2.5, completion: 10.0 },
  "gpt-4o-mini": { prompt: 0.15, completion: 0.6 },
  "gpt-4.1": { prompt: 2.0, completion: 8.0 },
  "gpt-4.1-mini": { prompt: 0.4, completion: 1.6 },
  "gpt-4.1-nano": { prompt: 0.1, completion: 0.4 },
  "o3-mini": { prompt: 1.1, completion: 4.4 },
  "claude-3-5-sonnet": { prompt: 3.0, completion: 15.0 },
  "claude-3-7-sonnet": { prompt: 3.0, completion: 15.0 },
  "claude-sonnet-4": { prompt: 3.0, completion: 15.0 },
  "claude-opus-4": { prompt: 15.0, completion: 75.0 },
  "claude-3-5-haiku": { prompt: 0.8, completion: 4.0 },
  "gemini-2.5-pro": { prompt: 1.25, completion: 10.0 },
  "gemini-2.5-flash": { prompt: 0.15, completion: 0.6 },
  "deepseek-chat": { prompt: 0.27, completion: 1.1 },
  "deepseek-reasoner": { prompt: 0.55, completion: 2.19 },
  "qwen-2.5-coder": { prompt: 0.2, completion: 0.6 },
};

const FALLBACK_RATE: ModelRatePerMillion = {
  prompt: 0.5,
  completion: 1.5,
};

function loadCustomModelRates(): Record<string, ModelRatePerMillion> {
  const raw = (Deno.env.get("MODEL_PRICING_JSON") ?? "").trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, ModelRatePerMillion> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (val && typeof val === "object") {
        const p = Number((val as Record<string, unknown>).prompt);
        const c = Number((val as Record<string, unknown>).completion);
        if (Number.isFinite(p) && p >= 0 && Number.isFinite(c) && c >= 0) {
          out[key.toLowerCase()] = { prompt: p, completion: c };
        }
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function resolveModelRate(model: string): ModelRatePerMillion {
  const normalized = (model || "").trim().toLowerCase();
  const customRates = loadCustomModelRates();

  if (customRates[normalized]) return customRates[normalized];
  if (DEFAULT_MODEL_RATES[normalized]) return DEFAULT_MODEL_RATES[normalized];

  // Match provider-prefixed or dated model names (e.g. "openai/gpt-4o-mini-2024-07-18")
  const stripped = normalized.includes("/") ? normalized.split("/").pop() ?? normalized : normalized;
  if (customRates[stripped]) return customRates[stripped];
  if (DEFAULT_MODEL_RATES[stripped]) return DEFAULT_MODEL_RATES[stripped];

  for (const [key, rate] of Object.entries(customRates)) {
    if (stripped.startsWith(key)) return rate;
  }
  for (const [key, rate] of Object.entries(DEFAULT_MODEL_RATES)) {
    if (stripped.startsWith(key)) return rate;
  }

  const defaultPrompt = Number(Deno.env.get("DEFAULT_PROMPT_RATE_PER_1M"));
  const defaultCompletion = Number(Deno.env.get("DEFAULT_COMPLETION_RATE_PER_1M"));
  return {
    prompt: Number.isFinite(defaultPrompt) && defaultPrompt >= 0 ? defaultPrompt : FALLBACK_RATE.prompt,
    completion:
      Number.isFinite(defaultCompletion) && defaultCompletion >= 0
        ? defaultCompletion
        : FALLBACK_RATE.completion,
  };
}

export function getCreditMarkup(): number {
  const parsed = Number(Deno.env.get("CREDIT_MARKUP") ?? "1.3");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1.3;
}

/**
 * Calculates final credit deduction (rounded to 6 decimal places).
 * Uses upstream cost directly when returned; otherwise computes from custom DB rate or model pricing map.
 */
export function calculateCreditCost(params: {
  model: string;
  promptTokens: number;
  completionTokens: number;
  upstreamCost?: number | null;
  customRate?: ModelRatePerMillion | null;
}): number {
  const markup = getCreditMarkup();
  const promptTokens = Math.max(0, Math.floor(params.promptTokens || 0));
  const completionTokens = Math.max(0, Math.floor(params.completionTokens || 0));

  let baseCost: number;
  if (typeof params.upstreamCost === "number" && Number.isFinite(params.upstreamCost) && params.upstreamCost > 0) {
    baseCost = params.upstreamCost;
  } else {
    const rate = params.customRate ?? resolveModelRate(params.model);
    baseCost = (promptTokens / 1_000_000) * rate.prompt + (completionTokens / 1_000_000) * rate.completion;
  }

  const finalCost = baseCost * markup;
  return Math.round(finalCost * 1_000_000) / 1_000_000;
}

/**
 * Estimates maximum completion tokens affordable given remaining balance and prompt token estimate.
 * Returns null if completion rate is 0 (free model), or 0 if balance cannot even cover prompt + 1 token.
 */
export function maxAffordableCompletionTokens(params: {
  model: string;
  creditsRemaining: number;
  estimatedPromptTokens: number;
  customRate?: ModelRatePerMillion | null;
}): { estimatedPromptCost: number; maxTokens: number | null } {
  const markup = getCreditMarkup();
  const rate = params.customRate ?? resolveModelRate(params.model);
  const promptTokens = Math.max(0, Math.floor(params.estimatedPromptTokens || 0));
  const estimatedPromptCost = ((promptTokens / 1_000_000) * rate.prompt) * markup;

  const remainingForCompletion = params.creditsRemaining - estimatedPromptCost;
  if (remainingForCompletion <= 0) {
    return { estimatedPromptCost, maxTokens: 0 };
  }

  const billedCompletionPerToken = (rate.completion * markup) / 1_000_000;
  if (!Number.isFinite(billedCompletionPerToken) || billedCompletionPerToken <= 0) {
    return { estimatedPromptCost, maxTokens: null };
  }

  return {
    estimatedPromptCost,
    maxTokens: Math.floor(remainingForCompletion / billedCompletionPerToken),
  };
}

