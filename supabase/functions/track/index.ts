// Supabase Edge Function: track
// Lightweight privacy-friendly funnel analytics ingestion.
// Accepts: POST { event, path, referrer, session_id, props }
// Allowed funnel events:
//   page_view, download_click, signup_start, signup_done,
//   first_message_sent, checkout_click, payment_done, error_report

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
  "error_report",
]);

const MAX_BODY_BYTES = 4096; // 4 KB
const MAX_PROPS_KEYS = 20;
const MAX_PROPS_KEY_LENGTH = 64;
const MAX_PROPS_BYTES = 2048; // 2 KB serialized
const TRACK_RATE_LIMIT = 60;
const TRACK_RATE_WINDOW_SEC = 60;
const ERROR_REPORT_RATE_LIMIT = 10;
const ERROR_REPORT_RATE_WINDOW_SEC = 60 * 60;
const MAX_ERROR_MESSAGE_LENGTH = 1400;
const MAX_ERROR_PROPS_BYTES = 3500;
const ALLOWED_ERROR_REPORT_PLATFORMS = new Set(["website", "cli", "android"]);

function cleanReportText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  const cleaned = value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]")
    .replace(/\b(?:sk|pk|sb_secret|sb_publishable)_[A-Za-z0-9_-]{8,}\b/gi, "[redacted key]")
    .replace(/\b(password|token|api[_-]?key)\s*([=:])\s*[^\s,;]+/gi, "$1$2[redacted]")
    .trim();
  return new TextDecoder().decode(new TextEncoder().encode(cleaned).slice(0, maxLength));
}

async function notifyErrorReport(report: {
  platform: string;
  message: string;
  path: string;
  context: string;
  app_version: string;
  created_at: string;
}): Promise<boolean> {
  const apiKey = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
  const recipient = (Deno.env.get("ERROR_REPORT_EMAIL") ?? "").trim();
  if (!apiKey || !recipient) return false;

  const from = (Deno.env.get("ERROR_REPORT_FROM_EMAIL") ?? "Openmi <hello@openmi.space>")
    .replace(/[\r\n]/g, "")
    .trim();
  const text = [
    `Platform: ${report.platform}`,
    `Page: ${report.path || "Not provided"}`,
    `Context: ${report.context || "Not provided"}`,
    `Version: ${report.app_version || "Not provided"}`,
    `Received: ${report.created_at}`,
    "",
    "Error:",
    report.message,
  ].join("\n");

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [recipient],
        subject: `[Openmi] ${report.platform} error report`,
        text,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      console.error("[track] Error report email rejected:", response.status);
      return false;
    }
    return true;
  } catch (error) {
    console.error("[track] Error report email failed:", error);
    return false;
  }
}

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

function validateProps(raw: unknown, maxBytes = MAX_PROPS_BYTES): Record<string, unknown> | null {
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
  if (new TextEncoder().encode(serialized).byteLength > maxBytes) {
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

  const rawBody = await readBoundedBodyText(req, MAX_BODY_BYTES);
  if (rawBody === null) {
    return jsonResponse({ error: "payload_too_large" }, 413, undefined, req);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ error: "invalid_json" }, 400, undefined, req);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400, undefined, req);
  }

  const event = typeof body.event === "string" ? body.event.trim().toLowerCase() : "";
  const isErrorReport = event === "error_report";
  if (isErrorReport) {
    const reportLimit = await checkRateLimit(
      "error-report",
      clientIp,
      ERROR_REPORT_RATE_LIMIT,
      ERROR_REPORT_RATE_WINDOW_SEC,
    );
    if (!reportLimit.allowed) {
      return jsonResponse(
        {
          error: reportLimit.unavailable ? "rate_limit_unavailable" : "rate_limited",
          retry_after: reportLimit.retryAfterSec,
        },
        reportLimit.unavailable ? 503 : 429,
        { "Retry-After": String(reportLimit.retryAfterSec) },
        req,
      );
    }
  }

  if (!ALLOWED_EVENTS.has(event)) {
    return jsonResponse({ error: "unsupported_event" }, 400, undefined, req);
  }

  const props = validateProps(
    body.props,
    isErrorReport ? MAX_ERROR_PROPS_BYTES : MAX_PROPS_BYTES,
  );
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

  if (isErrorReport) {
    const platform = typeof props.platform === "string" ? props.platform.trim().toLowerCase() : "";
    const message = cleanReportText(props.message, MAX_ERROR_MESSAGE_LENGTH);
    if (!ALLOWED_ERROR_REPORT_PLATFORMS.has(platform) || !message) {
      return jsonResponse({ error: "invalid_error_report" }, 400, undefined, req);
    }

    const report = {
      platform,
      message,
      path: path === "/" ? "" : path.split(/[?#]/, 1)[0].slice(0, 256),
      context: cleanReportText(props.context, MAX_PROPS_KEY_LENGTH * 4),
      app_version: cleanReportText(props.app_version, 40),
      created_at: new Date().toISOString(),
    };
    const { data, error } = await admin.from("error_reports").insert(report).select("id").single();
    if (error || !data?.id) {
      console.error("[track] Could not store error report:", error);
      return jsonResponse({ error: "report_storage_failed" }, 500, undefined, req);
    }

    const notified = await notifyErrorReport(report);
    if (notified) {
      const { error: updateError } = await admin
        .from("error_reports")
        .update({ notification_sent: true })
        .eq("id", data.id);
      if (updateError) {
        console.error("[track] Could not record error notification status:", updateError);
      }
    }
    return jsonResponse({ ok: true, notified }, 202, undefined, req);
  }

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
