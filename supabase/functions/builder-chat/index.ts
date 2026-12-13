// Supabase Edge Function: builder-chat
// Dedicated SSE endpoint for Openmi Prompt-to-Live-App Builder & Self-Healing Loop.
//
// POST /functions/v1/builder-chat
// Headers: Authorization: Bearer <supabase_access_token>
// Body: {
//   project_id?: string,
//   model?: string,
//   prompt: string,
//   messages?: Array<{ role: "user" | "assistant"; content: string }>,
//   files: Record<string, string>,
//   auto_fix_error?: { message: string; stack?: string; source?: string } | null,
//   supabase_backend?: {
//     project_ref: string;
//     supabase_url: string;
//     supabase_anon_key: string;
//     schema_snapshot?: unknown[];
//   } | null
// }
//
// Emits SSE events:
//   data: {"type":"status","message":"..."}
//   data: {"type":"text_delta","text":"..."}
//   data: {"type":"file_update","path":"index.html","content":"..."}
//   data: {"type":"sql_proposal","title":"...","sql":"..."}
//   data: {"type":"done","usage":{"input_tokens":...,"output_tokens":...}}
//   data: {"type":"error","code":"...","message":"..."}

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders, jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { getUserTierStatus, verifyAuthenticatedUser } from "../_shared/auth.ts";
import { checkRateLimit, getClientIp } from "../_shared/rate_limit.ts";
import { parseCompletedBlocks } from "../_shared/builder_protocol.ts";

const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_FREE_MODEL = "openai/gpt-4o-mini";
const DEFAULT_PAID_MODEL = "anthropic/claude-3.5-sonnet";
const UPSTREAM_TIMEOUT_MS = 120_000;

const MAX_REQUEST_BYTES = 1_500_000;
const MAX_PROMPT_CHARS = 16_000;
const MAX_FILES_COUNT = 50;
const MAX_SINGLE_FILE_CHARS = 100_000;
const MAX_TOTAL_FILES_CHARS = 450_000;
const CONTEXT_TOTAL_CHARS_BUDGET = 240_000;
const CONTEXT_SINGLE_FILE_CAP = 30_000;
const MAX_HISTORY_MESSAGE_CHARS = 6_000;

interface BuilderChatPayload {
  project_id?: string;
  model?: string;
  prompt?: string;
  messages?: Array<{ role: string; content: string }>;
  files?: Record<string, string>;
  auto_fix_error?: { message: string; stack?: string; source?: string } | null;
  supabase_backend?: {
    project_ref: string;
    supabase_url: string;
    supabase_anon_key: string;
    schema_snapshot?: unknown[];
  } | null;
}

function buildSystemPrompt(
  isFullstack: boolean,
  backend: BuilderChatPayload["supabase_backend"],
): string {
  const base = `You are Openmi Builder, an expert prompt-to-live-app web engineer.
Your job is to generate complete, polished, responsive HTML/CSS/JS web applications that run immediately in a sandboxed browser preview and deploy cleanly to <slug>.openmi.space.

WORKSPACE CAPABILITIES (MULTI-PAGE & MULTI-FILE, UP TO 50 FILES):
- Openmi Builder supports up to 50 files per project, including multiple HTML pages (e.g., index.html, about.html, pricing.html, contact.html, dashboard.html, docs/guide.html), shared or per-page CSS (styles.css, css/dashboard.css), and modular ES JavaScript files (app.js, js/nav.js, js/data.js).
- When the user asks for multiple pages or sections that belong on separate routes (e.g. Home, About, Pricing, Contact, Dashboard, Blog), ALWAYS create separate .html files for each page with working relative links (href="index.html", href="about.html", etc.), plus shared CSS and modular JS files. Do NOT cram multi-page websites into a single HTML file unless explicitly requested.
- Relative links between .html pages, relative CSS/JS references (<link rel="stylesheet" href="styles.css">, <script type="module" src="app.js"></script>), and local ES module imports (import { initNav } from "./js/nav.js") work seamlessly in both Live Preview and published <slug>.openmi.space sites.
- For follow-up edits on an existing project, emit only the files you created or modified.

OUTPUT PROTOCOL (STRICT):
1. First, briefly explain (2-4 concise sentences) what you are building or fixing.
2. Then emit EVERY created or modified file using exact delimiters. Emit as many <<<FILE ...>>> blocks as needed (up to 50 files):

<<<FILE path="index.html">>>
<!doctype html>
...
<<<END_FILE>>>

<<<FILE path="about.html">>>
<!doctype html>
...
<<<END_FILE>>>

<<<FILE path="styles.css">>>
...
<<<END_FILE>>>

<<<FILE path="js/nav.js">>>
...
<<<END_FILE>>>

<<<FILE path="app.js">>>
...
<<<END_FILE>>>

3. Always include complete file contents inside every <<<FILE ...>>> block (never use "// ... existing code ..." placeholders).
4. Link local files relatively across pages (e.g. <link rel="stylesheet" href="styles.css"> and <script type="module" src="app.js"></script>, or ../styles.css from nested folders).
5. Design with high visual craft: responsive layouts, clean typography, accessible contrast, smooth micro-interactions, and zero broken image URLs (prefer crisp inline SVGs or CSS gradients).
6. Never use alert(), confirm(), or prompt() — build clean in-page toasts/modals instead.
7. Never write document.cookie for openmi.space or access window.parent.`;

  if (!isFullstack || !backend) {
    return `${base}

MODE: STATIC FRONTEND (Free & Paid)
- Persist lightweight app state in localStorage where helpful.
- Do not hardcode fake backend URLs that fail with CORS/network errors.`;
  }

  const schemaText = JSON.stringify(backend.schema_snapshot ?? [], null, 2).slice(0, 8000);
  return `${base}

MODE: FULL-STACK SUPABASE (Paid Pass — Bring Your Own Supabase)
The user has connected their OWN Supabase project via Composio OAuth:
- SUPABASE_URL: ${backend.supabase_url}
- SUPABASE_ANON_KEY: ${backend.supabase_anon_key}
- Current Schema Snapshot:
${schemaText}

FULL-STACK REQUIREMENTS:
1. Import Supabase JS v2 via ESM CDN (either in a shared module like js/supabaseClient.js imported across pages, or in app.js):
   import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
   export const supabase = createClient("${backend.supabase_url}", "${backend.supabase_anon_key}");
2. Wire real Supabase Auth (Sign Up, Sign In, Sign Out, onAuthStateChange) whenever user-specific data is involved.
3. Whenever new tables or columns are needed, emit a Postgres SQL migration block BEFORE the files using:

<<<SQL_MIGRATION title="Short descriptive title">>>
CREATE TABLE IF NOT EXISTS public.example (...);
ALTER TABLE public.example ENABLE ROW LEVEL SECURITY;
CREATE POLICY "example_owner_all" ON public.example
  FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);
<<<END_SQL_MIGRATION>>>

4. EVERY newly created table MUST include \`ALTER TABLE ... ENABLE ROW LEVEL SECURITY;\` and explicit \`CREATE POLICY\` statements.
5. Never emit DROP SCHEMA, DROP TABLE, TRUNCATE, DELETE, UPDATE, GRANT, REVOKE, SECURITY DEFINER, or destructive auth.* statements.`;
}

function formatFilesContext(files: Record<string, string>): {
  text: string;
  truncated: boolean;
  omittedFiles: string[];
  truncatedFiles: string[];
} {
  const priorityOrder = new Map<string, number>([
    ["index.html", 0],
    ["styles.css", 1],
    ["app.js", 2],
  ]);

  const sortedEntries = Object.entries(files).sort(([a], [b]) => {
    const pa = priorityOrder.get(a) ?? 99;
    const pb = priorityOrder.get(b) ?? 99;
    if (pa !== pb) return pa - pb;
    return a.localeCompare(b);
  });

  if (sortedEntries.length === 0) {
    return {
      text: "(No files yet — starting from scratch.)",
      truncated: false,
      omittedFiles: [],
      truncatedFiles: [],
    };
  }

  const included = sortedEntries.slice(0, MAX_FILES_COUNT);
  const omittedFiles = sortedEntries.slice(MAX_FILES_COUNT).map(([path]) => path);
  const truncatedFiles: string[] = [];
  const chunks: string[] = [];
  let remainingBudget = CONTEXT_TOTAL_CHARS_BUDGET;

  for (const [path, rawContent] of included) {
    const content = String(rawContent ?? "");
    if (remainingBudget <= 0) {
      omittedFiles.push(path);
      continue;
    }

    const maxChars = Math.min(CONTEXT_SINGLE_FILE_CAP, remainingBudget);
    let body = content;
    let fileNotice = "";
    if (content.length > maxChars) {
      body = content.slice(0, maxChars);
      truncatedFiles.push(path);
      fileNotice = `\n[TRUNCATED: "${path}" truncated from ${content.length} to ${maxChars} chars]`;
    }

    chunks.push(`--- ${path} ---\n${body}${fileNotice}`);
    remainingBudget -= body.length;
  }

  let text = chunks.join("\n\n");
  const truncated = truncatedFiles.length > 0 || omittedFiles.length > 0;

  if (omittedFiles.length > 0) {
    text += `\n\n[TRUNCATED CONTEXT: ${omittedFiles.length} additional file(s) omitted due to context budget: ${omittedFiles.join(", ")}]`;
  }
  if (truncatedFiles.length > 0) {
    text += `\n[TRUNCATED FILES NOTICE: Avoid overwriting unmodified sections blindly for truncated files: ${truncatedFiles.join(", ")}]`;
  }

  return { text, truncated, omittedFiles, truncatedFiles };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return optionsResponse(req);
  if (req.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);

  const declaredLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) {
    return jsonResponse(
      { error: "payload_too_large", message: "Request body exceeds maximum allowed size (1.5 MB)." },
      413,
    );
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const auth = await verifyAuthenticatedUser(admin, req);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error, message: auth.message }, auth.status);
  }

  let rawBodyText: string;
  try {
    rawBodyText = await req.text();
  } catch {
    return jsonResponse({ error: "invalid_body", message: "Could not read request body." }, 400);
  }

  if (new TextEncoder().encode(rawBodyText).length > MAX_REQUEST_BYTES) {
    return jsonResponse(
      { error: "payload_too_large", message: "Request body exceeds maximum allowed size (1.5 MB)." },
      413,
    );
  }

  let body: BuilderChatPayload;
  try {
    body = JSON.parse(rawBodyText) as BuilderChatPayload;
  } catch {
    return jsonResponse({ error: "invalid_json", message: "Request body must be valid JSON." }, 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse({ error: "invalid_json", message: "Request body must be a JSON object." }, 400);
  }

  const prompt = String(body.prompt ?? "").trim();
  if (!prompt && !body.auto_fix_error) {
    return jsonResponse({ error: "missing_prompt", message: "Prompt is required." }, 400);
  }
  if (prompt.length > MAX_PROMPT_CHARS) {
    return jsonResponse(
      {
        error: "prompt_too_long",
        message: `Prompt exceeds the ${MAX_PROMPT_CHARS.toLocaleString()} character limit.`,
      },
      400,
    );
  }

  if (body.files !== undefined) {
    if (!body.files || typeof body.files !== "object" || Array.isArray(body.files)) {
      return jsonResponse({ error: "invalid_files", message: "files must be an object map." }, 400);
    }
    const entries = Object.entries(body.files);
    if (entries.length > MAX_FILES_COUNT) {
      return jsonResponse(
        { error: "files_too_large", message: `Project exceeds ${MAX_FILES_COUNT} file limit.` },
        413,
      );
    }
    let totalFileChars = 0;
    for (const [path, val] of entries) {
      const content = String(val ?? "");
      if (content.length > MAX_SINGLE_FILE_CHARS) {
        return jsonResponse(
          {
            error: "files_too_large",
            message: `File "${path}" exceeds the ${MAX_SINGLE_FILE_CHARS.toLocaleString()} character limit.`,
          },
          413,
        );
      }
      totalFileChars += content.length;
    }
    if (totalFileChars > MAX_TOTAL_FILES_CHARS) {
      return jsonResponse(
        {
          error: "files_too_large",
          message: `Combined workspace files exceed the ${MAX_TOTAL_FILES_CHARS.toLocaleString()} character limit.`,
        },
        413,
      );
    }
  }

  const tier = await getUserTierStatus(admin, auth.userId);
  if (tier.quotaRemaining <= 0) {
    return jsonResponse(
      {
        error: "quota_exhausted",
        message: "Your token quota is exhausted. Upgrade to a Paid Pass at /pay to continue building.",
        upgrade_url: "/pay",
      },
      402,
    );
  }

  // Upstash rate limiting (user + IP)
  const ip = getClientIp(req);
  const userRl = await checkRateLimit("chat_user", auth.userId, tier.isPaid ? 30 : 12, 60);
  if (!userRl.allowed) {
    return jsonResponse(
      { error: "rate_limited", message: `Too many requests. Retry in ${userRl.retryAfterSec}s.` },
      429,
      { "Retry-After": String(userRl.retryAfterSec) },
    );
  }
  const ipRl = await checkRateLimit("chat_ip", ip, 40, 60);
  if (!ipRl.allowed) {
    return jsonResponse(
      { error: "rate_limited", message: `IP rate limit exceeded. Retry in ${ipRl.retryAfterSec}s.` },
      429,
      { "Retry-After": String(ipRl.retryAfterSec) },
    );
  }

  // Enforce paid gate if full-stack Supabase backend is requested
  const wantsFullstack = Boolean(body.supabase_backend?.supabase_url);
  if (wantsFullstack && !tier.isPaid) {
    return jsonResponse(
      {
        error: "paid_pass_required",
        message: "Full-stack Supabase generation requires an active Openmi Paid Pass (RM14.99 / RM29 / Ultra).",
        upgrade_url: "/pay",
      },
      402,
    );
  }

  // Resolve LLM provider & API key from app_settings (llm_* columns from admin-panel) or env
  const { data: settings } = await admin
    .from("app_settings")
    .select("*")
    .eq("id", 1)
    .maybeSingle();

  if (settings?.ai_enabled === false) {
    return jsonResponse(
      { error: "ai_paused", message: "Openmi AI generation is temporarily paused for maintenance." },
      503,
    );
  }

  const apiKey =
    (settings?.llm_api_key as string | undefined)?.trim() ||
    (settings?.provider_api_key as string | undefined)?.trim() ||
    (Deno.env.get("OPENROUTER_API_KEY") ?? "").trim() ||
    (Deno.env.get("OPENAI_API_KEY") ?? "").trim();

  if (!apiKey) {
    return jsonResponse(
      { error: "provider_unconfigured", message: "LLM provider API key is not configured on the server." },
      503,
    );
  }

  const baseUrl = (
    (settings?.llm_base_url as string | undefined)?.trim() ||
    (settings?.provider_base_url as string | undefined)?.trim() ||
    (Deno.env.get("OPENMI_LLM_BASE_URL") ?? "").trim() ||
    DEFAULT_BASE_URL
  ).replace(/\/+$/, "");

  const requestedModel = String(body.model ?? "").trim();
  const defaultModel =
    (settings?.llm_default_model as string | undefined)?.trim() ||
    (settings?.default_model as string | undefined)?.trim() ||
    (tier.isPaid ? DEFAULT_PAID_MODEL : DEFAULT_FREE_MODEL);

  let model = defaultModel;
  if (requestedModel) {
    const catalog = Array.isArray(settings?.models)
      ? (settings.models as Array<{
          id?: string;
          enabled?: boolean;
          paid_only?: boolean;
          ultra_only?: boolean;
        }>)
      : [];

    if (catalog.length > 0) {
      const entry = catalog.find(
        (m) => m && typeof m.id === "string" && m.id.trim() === requestedModel && m.enabled !== false,
      );
      if (!entry) {
        return jsonResponse(
          { error: "invalid_model", message: `Model "${requestedModel}" is not available in the Openmi catalog.` },
          400,
        );
      }
      if (entry.ultra_only && !tier.isUltra) {
        return jsonResponse(
          {
            error: "ultra_required",
            message: `Model "${requestedModel}" requires an Ultra Pass.`,
            upgrade_url: "/pay",
          },
          402,
        );
      }
      if (entry.paid_only && !tier.isPaid) {
        return jsonResponse(
          {
            error: "paid_required",
            message: `Model "${requestedModel}" requires an active Paid Pass.`,
            upgrade_url: "/pay",
          },
          402,
        );
      }
      model = entry.id!.trim();
    } else {
      // Fallback when catalog is empty: only allow the server's default or built-in tier models
      const allowedDefaults = new Set(
        tier.isPaid
          ? [defaultModel, DEFAULT_FREE_MODEL, DEFAULT_PAID_MODEL]
          : [defaultModel, DEFAULT_FREE_MODEL],
      );
      if (!allowedDefaults.has(requestedModel)) {
        return jsonResponse(
          {
            error: "invalid_model",
            message: `Model "${requestedModel}" is not permitted for your current plan.`,
            upgrade_url: "/pay",
          },
          403,
        );
      }
      model = requestedModel;
    }
  }

  const systemPrompt = buildSystemPrompt(wantsFullstack, body.supabase_backend);
  const filesContext = formatFilesContext(body.files ?? {});

  const conversationHistory = Array.isArray(body.messages)
    ? body.messages
        .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
        .slice(-8)
        .map((m) => ({
          role: m.role,
          content:
            m.content.length > MAX_HISTORY_MESSAGE_CHARS
              ? `${m.content.slice(0, MAX_HISTORY_MESSAGE_CHARS)}… [truncated]`
              : m.content,
        }))
    : [];

  let userTurnContent = `Current Workspace Files:\n${filesContext.text}\n\n`;
  if (body.auto_fix_error) {
    userTurnContent +=
      `AUTO-FIX REQUEST: The live preview threw a runtime/SQL error.\n` +
      `Error: ${body.auto_fix_error.message}\n` +
      (body.auto_fix_error.source ? `Source: ${body.auto_fix_error.source}\n` : "") +
      (body.auto_fix_error.stack ? `Stack:\n${body.auto_fix_error.stack.slice(0, 2000)}\n` : "") +
      `\nFix the root cause completely and emit the updated files using the <<<FILE ...>>> protocol.`;
  } else {
    userTurnContent += `User Request:\n${prompt}`;
  }

  const upstreamMessages = [
    { role: "system", content: systemPrompt },
    ...conversationHistory,
    { role: "user", content: userTurnContent },
  ];

  const waitUntilSafe = (promise: Promise<unknown>) => {
    try {
      (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } })
        .EdgeRuntime?.waitUntil?.(promise);
    } catch {
      // ignore if EdgeRuntime.waitUntil is unavailable
    }
  };

  const upstreamAbort = new AbortController();
  let clientDisconnected = Boolean(req.signal?.aborted);
  if (clientDisconnected) {
    upstreamAbort.abort(new Error("Client disconnected."));
  }
  const onReqAbort = () => {
    clientDisconnected = true;
    upstreamAbort.abort(new Error("Client disconnected."));
  };
  req.signal?.addEventListener("abort", onReqAbort, { once: true });

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    cancel() {
      clientDisconnected = true;
      upstreamAbort.abort(new Error("Stream canceled by client."));
    },
    async start(controller) {
      let fetchDispatched = false;
      let upstreamStarted = false;
      let charged = false;
      let fullText = "";
      let finishReason: string | null = null;
      let inputTokens = Math.ceil(JSON.stringify(upstreamMessages).length / 4);
      let outputTokens = 0;

      const timeoutId = setTimeout(() => {
        upstreamAbort.abort(new Error("Upstream model request timed out."));
      }, UPSTREAM_TIMEOUT_MS);

      const send = (payload: Record<string, unknown>): boolean => {
        if (clientDisconnected) return false;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          return true;
        } catch {
          clientDisconnected = true;
          upstreamAbort.abort(new Error("Client stream closed."));
          return false;
        }
      };

      const chargeTokenUsageOnce = async (): Promise<{ totalUnits: number; outputTokens: number } | null> => {
        if (charged) return null;
        charged = true;

        const billedOutputTokens = outputTokens > 0 ? outputTokens : Math.ceil(fullText.length / 4);
        const totalUnits = Math.max(1, inputTokens + billedOutputTokens);

        try {
          const { error: rpcErr } = await admin.rpc("record_token_usage", {
            p_user_id: auth.userId,
            p_tokens: totalUnits,
            p_multiplier: 1.0,
            p_allow_wallet: true,
            p_model_id: model,
            p_paid_only: wantsFullstack,
          });

          if (rpcErr) {
            console.error("[builder-chat] record_token_usage RPC error:", rpcErr.message);
            const { data: creditRow, error: readErr } = await admin
              .from("user_credits")
              .select("pass_quota_remaining, quota_wallet, daily_quota_used, total_tokens_used")
              .eq("user_id", auth.userId)
              .maybeSingle();

            if (readErr) {
              console.error("[builder-chat] fallback credit read error:", readErr.message);
            } else if (creditRow) {
              let remainingToCharge = totalUnits;
              let nextPassRem = Math.max(0, Number(creditRow.pass_quota_remaining ?? 0));
              let nextWallet = Math.max(0, Number(creditRow.quota_wallet ?? 0));

              if (tier.isPaid && nextPassRem > 0) {
                const fromPass = Math.min(nextPassRem, remainingToCharge);
                nextPassRem -= fromPass;
                remainingToCharge -= fromPass;
              }
              if (remainingToCharge > 0) {
                nextWallet = Math.max(0, nextWallet - remainingToCharge);
              }

              const { error: updErr } = await admin
                .from("user_credits")
                .update({
                  pass_quota_remaining: nextPassRem,
                  quota_wallet: nextWallet,
                  daily_quota_used: Number(creditRow.daily_quota_used ?? 0) + totalUnits,
                  total_tokens_used: Number(creditRow.total_tokens_used ?? 0) + totalUnits,
                  updated_at: new Date().toISOString(),
                })
                .eq("user_id", auth.userId);

              if (updErr) {
                console.error("[builder-chat] fallback credit update error:", updErr.message);
              }
            }
          }
        } catch (chargeErr) {
          console.error(
            "[builder-chat] token charge error:",
            chargeErr instanceof Error ? chargeErr.message : String(chargeErr),
          );
        }

        return { totalUnits, outputTokens: billedOutputTokens };
      };

      try {
        if (clientDisconnected) {
          return;
        }

        send({
          type: "status",
          message: body.auto_fix_error
            ? "Self-healing preview error…"
            : wantsFullstack
              ? "Generating full-stack app + SQL/RLS…"
              : "Generating live app…",
        });

        if (filesContext.truncated) {
          const parts: string[] = [];
          if (filesContext.truncatedFiles.length > 0) {
            parts.push(`truncated: ${filesContext.truncatedFiles.join(", ")}`);
          }
          if (filesContext.omittedFiles.length > 0) {
            parts.push(`omitted: ${filesContext.omittedFiles.join(", ")}`);
          }
          send({
            type: "status",
            message: `Context budget reached (${parts.join("; ")}).`,
          });
        }

        if (clientDisconnected) {
          return;
        }

        const rawMaxOut = tier.isPaid
          ? Number(settings?.paid_max_output_tokens)
          : Number(settings?.free_max_output_tokens);
        const maxTokens =
          Number.isFinite(rawMaxOut) && rawMaxOut >= 1024
            ? Math.min(32_768, Math.floor(rawMaxOut))
            : tier.isPaid
              ? 16_384
              : 12_288;

        fetchDispatched = true;
        const upstreamResp = await fetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": "https://www.openmi.space",
            "X-Title": "Openmi Builder",
          },
          body: JSON.stringify({
            model,
            stream: true,
            max_tokens: maxTokens,
            temperature: body.auto_fix_error ? 0.2 : 0.45,
            messages: upstreamMessages,
          }),
          signal: upstreamAbort.signal,
        });

        if (!upstreamResp.ok || !upstreamResp.body) {
          fetchDispatched = false;
          const errText = await upstreamResp.text().catch(() => "");
          send({
            type: "error",
            code: "upstream_error",
            message: `Model request failed (HTTP ${upstreamResp.status}): ${errText.slice(0, 240)}`,
          });
          return;
        }

        upstreamStarted = true;
        const reader = upstreamResp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        try {
          while (true) {
            if (clientDisconnected) break;
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";

            for (const rawLine of lines) {
              if (clientDisconnected) break;
              const line = rawLine.trim();
              if (!line.startsWith("data:")) continue;
              const dataStr = line.slice(5).trim();
              if (!dataStr || dataStr === "[DONE]") continue;
              try {
                const parsed = JSON.parse(dataStr);
                const choice = parsed?.choices?.[0];
                if (typeof choice?.finish_reason === "string" && choice.finish_reason.trim()) {
                  finishReason = choice.finish_reason.trim();
                }
                const delta = choice?.delta?.content;
                if (typeof delta === "string" && delta.length > 0) {
                  fullText += delta;
                  if (!send({ type: "text_delta", text: delta })) {
                    break;
                  }
                }
                if (parsed?.usage) {
                  if (typeof parsed.usage.prompt_tokens === "number") {
                    inputTokens = parsed.usage.prompt_tokens;
                  }
                  if (typeof parsed.usage.completion_tokens === "number") {
                    outputTokens = parsed.usage.completion_tokens;
                  }
                }
              } catch {
                // ignore malformed SSE chunks
              }
            }
            if (clientDisconnected) break;
          }
        } finally {
          try {
            await reader.cancel();
          } catch {
            // ignore
          }
          try {
            reader.releaseLock();
          } catch {
            // ignore
          }
        }

        if (!clientDisconnected) {
          const { files, sqlProposals, unclosedFilePaths } = parseCompletedBlocks(fullText);
          const truncated = finishReason === "length" || unclosedFilePaths.length > 0;

          for (const proposal of sqlProposals) {
            if (!send({ type: "sql_proposal", title: proposal.title, sql: proposal.sql })) break;
          }
          for (const file of files) {
            if (!send({ type: "file_update", path: file.path, content: file.content })) break;
          }
          if (truncated) {
            send({
              type: "warning",
              code: "output_truncated",
              truncated_files: unclosedFilePaths,
              message:
                unclosedFilePaths.length > 0
                  ? `Generation hit the output token limit before finishing ${unclosedFilePaths.join(", ")}. Reply "continue" to finish generating the remaining files.`
                  : `Generation hit the output token limit. Reply "continue" if any pages or files are still missing.`,
            });
          }

          const billed = await chargeTokenUsageOnce();
          send({
            type: "done",
            usage: {
              input_tokens: inputTokens,
              output_tokens: billed?.outputTokens ?? (outputTokens || Math.ceil(fullText.length / 4)),
              total_tokens: billed?.totalUnits ?? Math.max(1, inputTokens + Math.ceil(fullText.length / 4)),
            },
            files_updated: files.length,
            sql_proposals: sqlProposals.length,
            truncated,
            finish_reason: finishReason,
            truncated_files: unclosedFilePaths,
          });
        }
      } catch (err) {
        if (!clientDisconnected) {
          send({
            type: "error",
            code: "stream_error",
            message: err instanceof Error ? err.message : "Unexpected generation error.",
          });
        }
      } finally {
        clearTimeout(timeoutId);
        req.signal?.removeEventListener("abort", onReqAbort);

        if (!charged && (upstreamStarted || (fetchDispatched && clientDisconnected))) {
          const chargePromise = chargeTokenUsageOnce();
          waitUntilSafe(chargePromise);
          await chargePromise;
        }

        if (!clientDisconnected) {
          try {
            controller.close();
          } catch {
            // ignore if already closed
          }
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      ...getCorsHeaders(req),
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
});
