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
import { CORS_HEADERS, jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { getUserTierStatus, verifyAuthenticatedUser } from "../_shared/auth.ts";
import { checkRateLimit, getClientIp } from "../_shared/rate_limit.ts";

const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_FREE_MODEL = "openai/gpt-4o-mini";
const DEFAULT_PAID_MODEL = "anthropic/claude-3.5-sonnet";
const UPSTREAM_TIMEOUT_MS = 120_000;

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
Your job is to generate complete, polished, responsive, self-contained HTML/CSS/JS web applications that run immediately in a sandboxed browser preview and deploy cleanly to <slug>.openmi.space.

OUTPUT PROTOCOL (STRICT):
1. First, briefly explain (2-4 concise sentences) what you are building or fixing.
2. Then emit EVERY created or modified file using exact delimiters:

<<<FILE path="index.html">>>
<!doctype html>
...
<<<END_FILE>>>

<<<FILE path="styles.css">>>
...
<<<END_FILE>>>

<<<FILE path="app.js">>>
...
<<<END_FILE>>>

3. Always include complete file contents (never use "// ... existing code ..." placeholders).
4. Link local files relatively in index.html: <link rel="stylesheet" href="styles.css"> and <script type="module" src="app.js"></script> (or <script src="app.js" defer></script>).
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
1. Import Supabase JS v2 via ESM CDN in app.js:
   import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
   const supabase = createClient("${backend.supabase_url}", "${backend.supabase_anon_key}");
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
5. Never emit DROP SCHEMA, ALTER ROLE, or destructive auth.* statements.`;
}

function formatFilesContext(files: Record<string, string>): string {
  const entries = Object.entries(files).slice(0, 20);
  if (entries.length === 0) return "(No files yet — starting from scratch.)";
  return entries
    .map(([path, content]) => `--- ${path} ---\n${String(content).slice(0, 20_000)}`)
    .join("\n\n");
}

function parseCompletedBlocks(fullText: string): {
  files: Array<{ path: string; content: string }>;
  sqlProposals: Array<{ title: string; sql: string }>;
} {
  const files: Array<{ path: string; content: string }> = [];
  const fileRegex = /<<<FILE\s+path="([^"]+)">>>\r?\n([\s\S]*?)<<<END_FILE>>>/g;
  let fm: RegExpExecArray | null;
  while ((fm = fileRegex.exec(fullText)) !== null) {
    const path = fm[1].trim().replace(/^\/+/, "");
    const content = fm[2].replace(/\r?\n$/, "");
    if (path && !path.includes("..")) {
      files.push({ path, content });
    }
  }

  const sqlProposals: Array<{ title: string; sql: string }> = [];
  const sqlRegex = /<<<SQL_MIGRATION\s+title="([^"]+)">>>\r?\n([\s\S]*?)<<<END_SQL_MIGRATION>>>/g;
  let sm: RegExpExecArray | null;
  while ((sm = sqlRegex.exec(fullText)) !== null) {
    const title = sm[1].trim();
    const sql = sm[2].trim();
    if (sql) {
      sqlProposals.push({ title: title || "Database migration", sql });
    }
  }

  return { files, sqlProposals };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const auth = await verifyAuthenticatedUser(admin, req);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error, message: auth.message }, auth.status);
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

  let body: BuilderChatPayload;
  try {
    body = (await req.json()) as BuilderChatPayload;
  } catch {
    return jsonResponse({ error: "invalid_json", message: "Request body must be valid JSON." }, 400);
  }

  const prompt = String(body.prompt ?? "").trim();
  if (!prompt && !body.auto_fix_error) {
    return jsonResponse({ error: "missing_prompt", message: "Prompt is required." }, 400);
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
  const model = requestedModel || defaultModel;

  const systemPrompt = buildSystemPrompt(wantsFullstack, body.supabase_backend);
  const filesContext = formatFilesContext(body.files ?? {});

  const conversationHistory = Array.isArray(body.messages)
    ? body.messages
        .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
        .slice(-8)
        .map((m) => ({ role: m.role, content: m.content.slice(0, 6000) }))
    : [];

  let userTurnContent = `Current Workspace Files:\n${filesContext}\n\n`;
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

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (payload: Record<string, unknown>) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      };

      send({
        type: "status",
        message: body.auto_fix_error
          ? "Self-healing preview error…"
          : wantsFullstack
            ? "Generating full-stack app + SQL/RLS…"
            : "Generating live app…",
      });

      let fullText = "";
      let inputTokens = Math.ceil(JSON.stringify(upstreamMessages).length / 4);
      let outputTokens = 0;

      try {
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
            temperature: body.auto_fix_error ? 0.2 : 0.45,
            messages: upstreamMessages,
          }),
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        });

        if (!upstreamResp.ok || !upstreamResp.body) {
          const errText = await upstreamResp.text().catch(() => "");
          send({
            type: "error",
            code: "upstream_error",
            message: `Model request failed (HTTP ${upstreamResp.status}): ${errText.slice(0, 240)}`,
          });
          controller.close();
          return;
        }

        const reader = upstreamResp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith("data:")) continue;
            const dataStr = line.slice(5).trim();
            if (!dataStr || dataStr === "[DONE]") continue;
            try {
              const parsed = JSON.parse(dataStr);
              const delta = parsed?.choices?.[0]?.delta?.content;
              if (typeof delta === "string" && delta.length > 0) {
                fullText += delta;
                send({ type: "text_delta", text: delta });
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
        }

        if (outputTokens === 0) {
          outputTokens = Math.ceil(fullText.length / 4);
        }

        const { files, sqlProposals } = parseCompletedBlocks(fullText);
        for (const proposal of sqlProposals) {
          send({ type: "sql_proposal", title: proposal.title, sql: proposal.sql });
        }
        for (const file of files) {
          send({ type: "file_update", path: file.path, content: file.content });
        }

        // Charge token quota against existing Openmi user_credits table
        const totalUnits = Math.max(1, inputTokens + outputTokens);
        try {
          await admin.rpc("record_token_usage", {
            p_user_id: auth.userId,
            p_tokens: totalUnits,
          });
        } catch {
          // Best-effort fallback if RPC signature differs on older DB snapshots
        }

        send({
          type: "done",
          usage: {
            input_tokens: inputTokens,
            output_tokens: outputTokens,
            total_tokens: totalUnits,
          },
          files_updated: files.length,
          sql_proposals: sqlProposals.length,
        });
      } catch (err) {
        send({
          type: "error",
          code: "stream_error",
          message: err instanceof Error ? err.message : "Unexpected generation error.",
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
});
