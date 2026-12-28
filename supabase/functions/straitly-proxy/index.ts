// OpenAI-compatible AI Credit Proxy forwarding requests to Straitly.ai.
// Exposed via Vercel rewrite at `/api/v1/chat/completions` (and `/api/v1/models`).
// Authenticates callers via `Authorization: Bearer opm_live_...` (SHA-256 lookup in `public.users`).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  API_KEY_PREFIX,
  calculateCreditCost,
  maxAffordableCompletionTokens,
  type ModelRatePerMillion,
  sha256Hex,
} from "../_shared/proxy_crypto.ts";

const DEFAULT_STRAITLY_BASE_URL = "https://api.straitly.ai/v1";

const PROXY_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-requested-with",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function openAiError(
  status: number,
  message: string,
  type: string,
  code: string | null = null,
  param: string | null = null,
): Response {
  return new Response(
    JSON.stringify({
      error: {
        message,
        type,
        param,
        code,
      },
    }),
    {
      status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        ...PROXY_CORS_HEADERS,
      },
    },
  );
}

function getStraitlyBaseUrl(): string {
  const configured = (Deno.env.get("STRAITLY_BASE_URL") ?? DEFAULT_STRAITLY_BASE_URL).trim();
  return configured.replace(/\/+$/, "");
}

function extractUpstreamCost(payload: unknown): number | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;
  const usage = obj.usage && typeof obj.usage === "object" ? (obj.usage as Record<string, unknown>) : null;
  const candidates = [usage?.cost, usage?.total_cost, obj.cost, obj.total_cost];
  for (const val of candidates) {
    const n = Number(val);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function estimatePromptTokens(messages: unknown): number {
  if (!Array.isArray(messages)) return 0;
  let chars = 0;
  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    const content = (msg as Record<string, unknown>).content;
    if (typeof content === "string") {
      chars += content.length;
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string") {
          chars += ((part as Record<string, unknown>).text as string).length;
        }
      }
    }
  }
  return Math.max(1, Math.ceil(chars / 4));
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: PROXY_CORS_HEADERS });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const straitlyApiKey = (Deno.env.get("STRAITLY_API_KEY") ?? "").trim();

  if (!supabaseUrl || !serviceRoleKey) {
    return openAiError(500, "Server configuration error.", "server_error", "missing_supabase_config");
  }
  if (!straitlyApiKey) {
    return openAiError(
      503,
      "Upstream provider is not configured yet.",
      "server_error",
      "missing_upstream_key",
    );
  }

  // 1. Validate Authorization: Bearer opm_live_...
  const authHeader = req.headers.get("Authorization") ?? "";
  const rawKey = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!rawKey || !rawKey.startsWith(API_KEY_PREFIX)) {
    return openAiError(
      401,
      "Invalid or missing API key. Expected Authorization: Bearer opm_live_...",
      "invalid_request_error",
      "invalid_api_key",
    );
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const startedAt = Date.now();

  // 2. Hash incoming key (SHA-256) and look up in `public.proxy_api_keys` (with legacy fallback)
  const keyHash = await sha256Hex(rawKey);
  let user: { id: string; email: string; credits_remaining: number } | null = null;
  let apiKeyMeta: { id: string | null; name: string | null; prefix: string | null } = {
    id: null,
    name: null,
    prefix: null,
  };

  const { data: keyRow, error: keyLookupError } = await admin
    .from("proxy_api_keys")
    .select("id, user_id, name, key_prefix, expires_at, revoked_at")
    .eq("key_hash", keyHash)
    .maybeSingle();

  if (keyLookupError) {
    console.error("[straitly-proxy] key lookup error:", keyLookupError.message);
    return openAiError(500, "Failed to verify API key.", "server_error", "lookup_failed");
  }

  if (keyRow) {
    if (keyRow.revoked_at) {
      return openAiError(401, "This API key has been revoked.", "invalid_request_error", "api_key_revoked");
    }
    if (keyRow.expires_at && Date.parse(keyRow.expires_at) <= Date.now()) {
      return openAiError(401, "This API key has expired.", "invalid_request_error", "api_key_expired");
    }
    const { data: owner, error: ownerErr } = await admin
      .from("users")
      .select("id, email, credits_remaining")
      .eq("id", keyRow.user_id)
      .maybeSingle();
    if (ownerErr) {
      console.error("[straitly-proxy] owner lookup error:", ownerErr.message);
      return openAiError(500, "Failed to verify account.", "server_error", "lookup_failed");
    }
    if (owner) {
      user = owner;
      apiKeyMeta = { id: keyRow.id, name: keyRow.name, prefix: keyRow.key_prefix };
    }
  } else {
    // Legacy single-key fallback
    const { data: legacyUser, error: lookupError } = await admin
      .from("users")
      .select("id, email, api_key_prefix, credits_remaining")
      .eq("api_key_hash", keyHash)
      .maybeSingle();

    if (lookupError) {
      console.error("[straitly-proxy] user lookup error:", lookupError.message);
      return openAiError(500, "Failed to verify API key.", "server_error", "lookup_failed");
    }
    if (legacyUser) {
      user = legacyUser;
      apiKeyMeta = { id: null, name: "Default Key", prefix: legacyUser.api_key_prefix ?? null };
    }
  }

  if (!user) {
    return openAiError(
      401,
      "Invalid API key.",
      "invalid_request_error",
      "invalid_api_key",
    );
  }

  const baseUrl = getStraitlyBaseUrl();
  const url = new URL(req.url);

  // GET /models for OpenAI-compatible clients: prefer curated enabled models from `public.proxy_models`
  if (req.method === "GET" && url.pathname.endsWith("/models")) {
    const { data: curatedModels } = await admin
      .from("proxy_models")
      .select("model_id, display_name, context_window, created_at")
      .eq("is_enabled", true)
      .order("sort_order", { ascending: true })
      .order("display_name", { ascending: true });

    if (Array.isArray(curatedModels) && curatedModels.length > 0) {
      return new Response(
        JSON.stringify({
          object: "list",
          data: curatedModels.map((m) => ({
            id: m.model_id,
            object: "model",
            created: m.created_at ? Math.floor(Date.parse(m.created_at) / 1000) : Math.floor(Date.now() / 1000),
            owned_by: "openmi",
            display_name: m.display_name,
            context_window: m.context_window,
          })),
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
            ...PROXY_CORS_HEADERS,
          },
        },
      );
    }

    const upstreamModels = await fetch(`${baseUrl}/models`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${straitlyApiKey}`,
        Accept: "application/json",
      },
    });
    const text = await upstreamModels.text();
    return new Response(text, {
      status: upstreamModels.status,
      headers: {
        "Content-Type": upstreamModels.headers.get("content-type") ?? "application/json",
        ...PROXY_CORS_HEADERS,
      },
    });
  }

  if (req.method !== "POST") {
    return openAiError(405, "Method not allowed. Use POST.", "invalid_request_error", "method_not_allowed");
  }

  // 3. Check balance before forwarding
  const creditsRemaining = Number(user.credits_remaining ?? 0);
  if (!Number.isFinite(creditsRemaining) || creditsRemaining <= 0) {
    return openAiError(
      402,
      "Your Openmi balance has run out. Please top up your credits to continue.",
      "insufficient_quota",
      "insufficient_balance",
      null,
    );
  }

  // 4. Parse incoming OpenAI chat completions payload
  let body: Record<string, unknown>;
  try {
    body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new Error("Body must be a JSON object");
    }
  } catch {
    return openAiError(400, "Invalid JSON request body.", "invalid_request_error", "invalid_json");
  }

  const isStreaming = body.stream === true;
  const requestedModel = typeof body.model === "string" && body.model.trim() ? body.model.trim() : "unknown";

  // Check if admin set custom per-1M rates in `public.proxy_models`
  let customRate: ModelRatePerMillion | null = null;
  try {
    const { data: modelRow } = await admin
      .from("proxy_models")
      .select("prompt_price_per_1m, completion_price_per_1m")
      .eq("model_id", requestedModel)
      .maybeSingle();
    if (
      modelRow &&
      modelRow.prompt_price_per_1m !== null &&
      modelRow.completion_price_per_1m !== null &&
      Number.isFinite(Number(modelRow.prompt_price_per_1m)) &&
      Number.isFinite(Number(modelRow.completion_price_per_1m))
    ) {
      customRate = {
        prompt: Number(modelRow.prompt_price_per_1m),
        completion: Number(modelRow.completion_price_per_1m),
      };
    }
  } catch {
    // Non-fatal: fall back to built-in model rate map
  }

  // 4b. Pre-flight prompt cost check + budget-based max_tokens cap
  const estimatedPromptTokens = estimatePromptTokens(body.messages);
  const budget = maxAffordableCompletionTokens({
    model: requestedModel,
    creditsRemaining,
    estimatedPromptTokens,
    customRate,
  });

  if (budget.maxTokens !== null && budget.maxTokens < 1) {
    return openAiError(
      402,
      "Your Openmi balance has run out. Please top up your credits to continue.",
      "insufficient_quota",
      "insufficient_balance",
      null,
    );
  }

  // Ask upstream for usage in the final SSE chunk when streaming
  const upstreamPayload: Record<string, unknown> = { ...body };
  if (budget.maxTokens !== null) {
    const callerMaxTokens = Number(upstreamPayload.max_tokens);
    const callerMaxCompTokens = Number(upstreamPayload.max_completion_tokens);
    if (Number.isFinite(callerMaxCompTokens) && callerMaxCompTokens > 0) {
      upstreamPayload.max_completion_tokens = Math.min(Math.floor(callerMaxCompTokens), budget.maxTokens);
    } else if (Number.isFinite(callerMaxTokens) && callerMaxTokens > 0) {
      upstreamPayload.max_tokens = Math.min(Math.floor(callerMaxTokens), budget.maxTokens);
    } else if (budget.maxTokens < 16384) {
      // Only inject max_tokens when remaining budget is tight, so large balances don't send oversized limits
      upstreamPayload.max_tokens = budget.maxTokens;
    }
  }

  if (isStreaming) {
    const existingStreamOpts =
      upstreamPayload.stream_options && typeof upstreamPayload.stream_options === "object"
        ? (upstreamPayload.stream_options as Record<string, unknown>)
        : {};
    upstreamPayload.stream_options = {
      ...existingStreamOpts,
      include_usage: true,
    };
  }

  // 5. Forward request to upstream with AbortController for mid-stream cutoff
  const upstreamAbort = new AbortController();
  let upstreamResp: Response;
  try {
    upstreamResp = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${straitlyApiKey}`,
      },
      body: JSON.stringify(upstreamPayload),
      signal: upstreamAbort.signal,
    });
  } catch (err) {
    console.error("[straitly-proxy] upstream fetch failed:", err);
    return openAiError(502, "Failed to reach upstream AI provider.", "api_error", "upstream_unreachable");
  }

  // Pass through upstream errors without deducting credits
  if (!upstreamResp.ok) {
    const errBody = await upstreamResp.text();
    return new Response(errBody, {
      status: upstreamResp.status,
      headers: {
        "Content-Type": upstreamResp.headers.get("content-type") ?? "application/json",
        "Cache-Control": "no-store",
        ...PROXY_CORS_HEADERS,
      },
    });
  }

  // 6a. Streaming (SSE) response handling with real-time balance auto-cutoff
  if (isStreaming && upstreamResp.body) {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let sseBuffer = "";
    let resolvedModel = requestedModel;
    let promptTokens = 0;
    let completionTokens = 0;
    let upstreamCost: number | null = null;
    let streamedChars = 0;
    let sawUsage = false;
    let cutoffTriggered = false;
    let usageRecorded = false;

    const recordUsageOnce = async (statusCode = 200) => {
      if (usageRecorded) return;
      usageRecorded = true;
      const finalPrompt = sawUsage ? promptTokens : estimatedPromptTokens;
      const finalCompletion = sawUsage
        ? completionTokens
        : streamedChars > 0
          ? Math.max(1, Math.ceil(streamedChars / 4))
          : 0;
      const costDeducted = calculateCreditCost({
        model: resolvedModel,
        promptTokens: finalPrompt,
        completionTokens: finalCompletion,
        upstreamCost,
        customRate,
      });
      const { error: deductErr } = await admin.rpc("deduct_proxy_credits", {
        p_user_id: user.id,
        p_model: resolvedModel,
        p_prompt_tokens: finalPrompt,
        p_completion_tokens: finalCompletion,
        p_cost: costDeducted,
        p_api_key_id: apiKeyMeta.id,
        p_api_key_name: apiKeyMeta.name,
        p_api_key_prefix: apiKeyMeta.prefix,
        p_status_code: statusCode,
        p_is_stream: true,
        p_latency_ms: Math.max(0, Date.now() - startedAt),
      });
      if (deductErr) {
        console.error("[straitly-proxy] stream deduct_proxy_credits error:", deductErr.message);
      }
    };

    const inspectLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) return;
      const dataStr = trimmed.slice(5).trim();
      if (!dataStr || dataStr === "[DONE]") return;
      try {
        const chunk = JSON.parse(dataStr) as Record<string, unknown>;
        if (typeof chunk.model === "string" && chunk.model.trim()) {
          resolvedModel = chunk.model.trim();
        }
        const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
        for (const choice of choices) {
          if (choice && typeof choice === "object") {
            const delta = (choice as Record<string, unknown>).delta;
            if (delta && typeof delta === "object") {
              const c = (delta as Record<string, unknown>).content;
              if (typeof c === "string") streamedChars += c.length;
              const r = (delta as Record<string, unknown>).reasoning_content;
              if (typeof r === "string") streamedChars += r.length;
              const tc = (delta as Record<string, unknown>).tool_calls;
              if (Array.isArray(tc)) streamedChars += JSON.stringify(tc).length;
            }
          }
        }
        if (chunk.usage && typeof chunk.usage === "object") {
          const u = chunk.usage as Record<string, unknown>;
          const p = Number(u.prompt_tokens ?? u.input_tokens ?? 0);
          const c = Number(u.completion_tokens ?? u.output_tokens ?? 0);
          if (Number.isFinite(p)) promptTokens = Math.max(promptTokens, Math.floor(p));
          if (Number.isFinite(c)) completionTokens = Math.max(completionTokens, Math.floor(c));
          sawUsage = true;
        }
        const cost = extractUpstreamCost(chunk);
        if (cost !== null) upstreamCost = cost;
      } catch {
        // Ignore partial or non-JSON SSE lines
      }
    };

    const transform = new TransformStream<Uint8Array, Uint8Array>({
      async transform(chunk, controller) {
        if (cutoffTriggered) return;

        sseBuffer += decoder.decode(chunk, { stream: true });
        const lines = sseBuffer.split("\n");
        sseBuffer = lines.pop() ?? "";
        for (const line of lines) {
          inspectLine(line);
        }

        const runningPrompt = sawUsage ? promptTokens : estimatedPromptTokens;
        const runningCompletion = sawUsage
          ? completionTokens
          : streamedChars > 0
            ? Math.ceil(streamedChars / 4)
            : 0;
        const runningCost = calculateCreditCost({
          model: resolvedModel,
          promptTokens: runningPrompt,
          completionTokens: runningCompletion,
          upstreamCost,
          customRate,
        });

        if (runningCost >= creditsRemaining) {
          cutoffTriggered = true;
          try {
            upstreamAbort.abort();
          } catch {
            // ignore abort error
          }
          const cutoffChunk = {
            id: `chatcmpl-cutoff-${Date.now()}`,
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: resolvedModel,
            choices: [
              {
                index: 0,
                delta: {
                  content:
                    "\n\n[Openmi: Balance exhausted — please top up your credits at https://www.openmi.space/dashboard#api-keys to continue.]",
                },
                finish_reason: "length",
              },
            ],
          };
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(cutoffChunk)}\n\ndata: [DONE]\n\n`));
          await recordUsageOnce(402);
          controller.terminate();
          return;
        }

        controller.enqueue(chunk);
      },
      async flush() {
        if (sseBuffer.trim()) {
          inspectLine(sseBuffer);
        }
        await recordUsageOnce(200);
      },
    });

    return new Response(upstreamResp.body.pipeThrough(transform), {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        ...PROXY_CORS_HEADERS,
      },
    });
  }

  // 6b. Standard JSON response handling
  const rawResponseText = await upstreamResp.text();
  try {
    const parsed = JSON.parse(rawResponseText) as Record<string, unknown>;
    const resolvedModel =
      typeof parsed.model === "string" && parsed.model.trim() ? parsed.model.trim() : requestedModel;
    const usage = parsed.usage && typeof parsed.usage === "object"
      ? (parsed.usage as Record<string, unknown>)
      : null;

    const promptTokens = usage
      ? Math.max(0, Math.floor(Number(usage.prompt_tokens ?? usage.input_tokens ?? 0)))
      : estimatedPromptTokens;
    const completionTokens = usage
      ? Math.max(0, Math.floor(Number(usage.completion_tokens ?? usage.output_tokens ?? 0)))
      : 0;
    const upstreamCost = extractUpstreamCost(parsed);

    const costDeducted = calculateCreditCost({
      model: resolvedModel,
      promptTokens,
      completionTokens,
      upstreamCost,
      customRate,
    });

    const { error: deductErr } = await admin.rpc("deduct_proxy_credits", {
      p_user_id: user.id,
      p_model: resolvedModel,
      p_prompt_tokens: promptTokens,
      p_completion_tokens: completionTokens,
      p_cost: costDeducted,
      p_api_key_id: apiKeyMeta.id,
      p_api_key_name: apiKeyMeta.name,
      p_api_key_prefix: apiKeyMeta.prefix,
      p_status_code: upstreamResp.status,
      p_is_stream: false,
      p_latency_ms: Math.max(0, Date.now() - startedAt),
    });
    if (deductErr) {
      console.error("[straitly-proxy] deduct_proxy_credits error:", deductErr.message);
    }
  } catch (err) {
    console.error("[straitly-proxy] failed to parse upstream JSON for usage logging:", err);
  }

  return new Response(rawResponseText, {
    status: upstreamResp.status,
    headers: {
      "Content-Type": upstreamResp.headers.get("content-type") ?? "application/json",
      "Cache-Control": "no-store",
      ...PROXY_CORS_HEADERS,
    },
  });
});
