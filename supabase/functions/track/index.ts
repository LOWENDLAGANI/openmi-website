// Supabase Edge Function: track
// Lightweight privacy-friendly funnel analytics ingestion.
// Accepts: POST { event, path, referrer, session_id, props }
// Allowed funnel events:
//   page_view, download_click, signup_start, signup_done,
//   first_message_sent, checkout_click, payment_done

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { checkRateLimit, getClientIp } from "../_shared/rate_limit.ts";

const ALLOWED_EVENTS = new Set([
  "page_view",
  "download_click",
  "signup_start",
  "signup_done",
  "first_message_sent",
  "checkout_click",
  "payment_done",
]);

const MAX_BODY_BYTES = 4096; // 4 KB
const MAX_PROPS_KEYS = 20;
const MAX_PROPS_KEY_LENGTH = 64;
const MAX_PROPS_BYTES = 2048; // 2 KB serialized
const TRACK_RATE_LIMIT = 60;
const TRACK_RATE_WINDOW_SEC = 60;

async function readBoundedBodyText(req: Request, maxBytes: number): Promise<string | null> {
  const contentLengthHeader = req.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return null;
    }
  }

  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

function validateProps(raw: unknown): Record<string, unknown> | null {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_PROPS_KEYS) return null;
  for (const [key] of entries) {
    if (key.length === 0 || key.length > MAX_PROPS_KEY_LENGTH) return null;
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(raw);
  } catch {
    return null;
  }
  if (new TextEncoder().encode(serialized).byteLength > MAX_PROPS_BYTES) {
    return null;
  }
  return raw as Record<string, unknown>;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return optionsResponse(req);
  if (req.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405, undefined, req);

  const clientIp = getClientIp(req);
  const rl = await checkRateLimit("track", clientIp, TRACK_RATE_LIMIT, TRACK_RATE_WINDOW_SEC);
  if (!rl.allowed) {
    return jsonResponse(
      {
        error: rl.unavailable ? "rate_limit_unavailable" : "rate_limited",
        retry_after: rl.retryAfterSec,
      },
      rl.unavailable ? 503 : 429,
      { "Retry-After": String(rl.retryAfterSec) },
      req,
    );
  }

  const rawText = await readBoundedBodyText(req, MAX_BODY_BYTES);
  if (rawText === null) {
    return jsonResponse({ error: "payload_too_large" }, 413, undefined, req);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ error: "invalid_json" }, 400, undefined, req);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400, undefined, req);
  }

  const event = typeof body.event === "string" ? body.event.trim().toLowerCase() : "";
  if (!ALLOWED_EVENTS.has(event)) {
    return jsonResponse({ error: "unsupported_event" }, 400, undefined, req);
  }

  const props = validateProps(body.props);
  if (props === null) {
    return jsonResponse({ error: "invalid_props" }, 400, undefined, req);
  }

  const path = typeof body.path === "string" ? body.path.slice(0, 256) : "/";
  const referrer = typeof body.referrer === "string" ? body.referrer.slice(0, 512) : "";
  const sessionId = typeof body.session_id === "string" ? body.session_id.slice(0, 64) : "";

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "server_misconfigured" }, 500, undefined, req);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { error } = await admin.from("analytics_events").insert({
    event,
    path,
    referrer,
    session_id: sessionId,
    props,
  });

  if (error) {
    return jsonResponse({ error: "insert_failed" }, 500, undefined, req);
  }
  return jsonResponse({ ok: true }, 202, undefined, req);
});
