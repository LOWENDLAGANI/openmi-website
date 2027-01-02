// Supabase Edge Function: track
// Lightweight privacy-friendly multi-platform analytics & error report ingestion.
// Accepts: POST { event, path, referrer, session_id, visitor_id, platform, os,
//   device_type, browser, app_version, arch, country, region, utm_source,
//   utm_medium, utm_campaign, model_id, model_tier, feature, props }
// Optional Authorization: Bearer <supabase-jwt> links signed-in users (user_id + plan_tier)
// without ever trusting client-supplied user IDs or storing raw IP addresses.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { checkRateLimit, getClientIp } from "../_shared/rate_limit.ts";
import {
  canonicalizeEmail,
  extractClientIp,
  extractIpSubnet,
  sha256Hex,
} from "../_shared/anti_abuse.ts";

const ALLOWED_EVENTS = new Set([
  "page_view",
  "app_open",
  "session_start",
  "session_end",
  "heartbeat",
  "download_click",
  "signup_start",
  "signup_done",
  "signup_fingerprint",
  "login_done",
  "first_message_sent",
  "model_used",
  "turn_completed",
  "byok_configured",
  "feature_used",
  "quota_hit",
  "quota_action",
  "refill_started",
  "refill_done",
  "refill_blocked",
  "onboarding_step",
  "queue_wait",
  "checkout_click",
  "payment_done",
  "error_report",
]);

const ALLOWED_PLATFORMS = new Set(["web", "android", "desktop", "cli", "termux", "unknown"]);
const ALLOWED_OS = new Set(["android", "ios", "windows", "macos", "linux", "termux", "chromeos", "unknown"]);
const ALLOWED_DEVICE_TYPES = new Set(["mobile", "tablet", "desktop", "terminal", "unknown"]);
const ALLOWED_BROWSERS = new Set(["chrome", "safari", "firefox", "edge", "opera", "webview", "app", "cli", "other", "unknown"]);
const ALLOWED_MODEL_TIERS = new Set(["free_pool", "paid", "ultra", "free_api", "byok", "local", "unknown"]);
const ALLOWED_MODEL_SOURCES = new Set(["cloud", "byok", "free_api", "local", "idle", "unknown"]);
const KNOWN_BYOK_PROVIDERS = new Set([
  "openai",
  "anthropic",
  "gemini",
  "openrouter",
  "groq",
  "deepseek",
  "mistral",
  "cerebras",
  "sambanova",
  "ollama",
  "custom",
]);

const MAX_BODY_BYTES = 4096; // 4 KB
const MAX_PROPS_KEYS = 24;
const MAX_PROPS_KEY_LENGTH = 64;
const MAX_PROPS_BYTES = 2048; // 2 KB serialized
const TRACK_RATE_LIMIT = 120;
const TRACK_RATE_WINDOW_SEC = 60;
const ERROR_REPORT_RATE_LIMIT = 10;
const ERROR_REPORT_RATE_WINDOW_SEC = 60 * 60;
const ERROR_REPORT_DAILY_CAP = 30;
const MAX_ERROR_MESSAGE_LENGTH = 1400;
const MAX_ERROR_PROPS_BYTES = 3500;
const ALLOWED_ERROR_REPORT_PLATFORMS = new Set(["website", "cli", "android", "desktop"]);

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

const ALWAYS_REPORT_BUG_PATTERNS = [
  /\bcontent\s+must\s+be\s+a\s+string\b/i,
  /\bis\s+not\s+in\s+the\s+configured\s+model\s+catalog\b/i,
  /\bupstream\s+provider\s+returned\s+an?\s+empty\s+response\b/i,
  /\bpermission\s+denial\b[\s\S]*\bandroid\.permission\.camera\b/i,
];

const NON_BUG_ERROR_PATTERNS = [
  /\b(quota\s*(exhausted|exceeded|depleted|reached|limit|used|denied)|out of quota|no quota|insufficient\s*(quota|credits?|balance|coins?|tokens?|funds?)|not enough\s*(credits?|coins?|quota|balance)|daily\s*(token\s*)?limit|monthly\s*limit|usage\s*limit|token\s*limit|starter[_\s-]?quota|claim[_\s-]?starter|free\s*tier|paid[_\s-]?only|ultra[_\s-]?only|upgrade\s*(required|to\s+|your\s+plan)|plan\s*(required|limit)|pass\s*expired|subscription\s*expired|payment\s*required|http\s*402)\b/i,
  /\b(rate[_\s-]?limit(?:ed|ing)?|too many requests|slow[_\s-]?down|queue[_\s-]?timeout|queue wait timed out|concurrency[_\s-]?limit|high traffic|try again in\s+\d|cooldown|http\s*429)\b/i,
  /\b(not[_\s-]?signed[_\s-]?in|please sign in|sign in to|log in to|login\s*(required|denied|expired)|session\s*(has\s*)?expired|invalid\s*(login|credentials?|email|password|otp|code|token|voucher|discount)|wrong\s*password|incorrect\s*password|email not confirmed|already\s*(registered|exists)|account\s*(already|banned|suspended|disabled|locked)|user\s*banned|banned|suspended|unauthorized|forbidden|access\s*denied|admin access denied|passphrase|oauth[_\s-]?state[_\s-]?expired|data\s*consent|consent\s*required|accept[_\s-]?data[_\s-]?consent|version[_\s-]?outdated|update\s*required|minimum required version|outdated\s*(version|client|app|cli)|device\s*code\s*expired|authorization\s*denied|http\s*(401|403|426))\b/i,
  /\b(aborted|aborterror|user\s*cancell?ed|cancell?ed\s*by\s*user|request\s*(was\s*)?aborted|rejected\s*by\s*user|permission\s*denied\s*by\s*user|nothing to undo|no assistant messages|leave shell mode|unknown command|doesn't support images|does not support images|enter a valid|enter a url|please enter|is required|required field|must be at least|voucher\s*expired|discount\s*expired|file\s*too\s*large|image\s*too\s*large|payload\s*too\s*large|http\s*413|no internet|offline|you are offline)\b/i,
  // Auth cooldowns, input validation, duplicate account linking, and /verify code errors.
  /\b(for security purposes,\s*you can only request this after|unable to validate email address(?::\s*invalid format)?|identity is already linked to another user|code is invalid,?\s*already used,?\s*or expired|base url must be a valid https url|bootstrap url must (?:use https|not contain credentials)|invalid bootstrap url)\b/i,
  // Third-party BYOK mistakes, upstream model unavailability, and Free API pool cooldowns.
  /\b(?:byok|custom)\s+provider\b[\s\S]*?(?:(?:http\s*|status(?:\s+code)?\s*|\()(?:404|503)\b|\b(?:404\s+page\s+not\s+found|not\s+found|does\s+not\s+exist|is\s+not\s+recognized|model_unavailable|no\s+compatible\s+model\s+available|temporarily\s+unavailable)\b)/i,
  /\b(?:404\s+page\s+not\s+found|model_unavailable|the\s+model\s+is\s+temporarily\s+unavailable|no\s+compatible\s+model\s+available|no\s+available\s+auto\s+model\s+responded|all\s+free\s+api\s+providers\s+are\s+on\s+a\s+(?:\d+-?minute\s+)?timeout)\b|\b(?:the\s+)?model\s+["'`]?[^\s"'`,:;]+["'`]?\s+(?:does\s+not\s+exist|is\s+not\s+recognized)\b/i,
  // Transient DNS/offline network drops, GitHub update-check blips, browser noise, and diagnostic test errors.
  /\b(?:dns\s+error:\s*failed\s+to\s+lookup\s+address\s+information|no\s+address\s+associated\s+with\s+hostname|name\s+or\s+service\s+not\s+known|unable\s+to\s+resolve\s+host|failed\s+to\s+connect\s+to|error\s+reading\s+a\s+body\s+from\s+connection|software\s+caused\s+connection\s+abort|sockettimeoutexception|(?:connect|connection|read|write|request|network|socket)\s+timed?\s*out|github\s+releases(?:\s+is)?\s+temporarily\s+unavailable|download\s+server\s+temporarily\s+unavailable|skipped\s+view\s*transition\s+due\s+to\s+document\s+being\s+hidden|failed\s+to\s+fetch|networkerror\s+when\s+attempting\s+to\s+fetch\s+resource)\b/i,
  /\bupdate\s+check\s+failed:[\s\S]*?(?:\b(?:503|504)\b|\btimed?\s*out\b|\btimeout\b|\bsoftware\s+caused\s+connection\s+abort\b|\btemporarily\s+unavailable\b)/i,
  /\bdiagnostics\b[\s\S]*?\btest\s+error\b|\btest\s+error\b[\s\S]*?\bdiagnostics\b/i,
];

const NON_BUG_EXACT_MESSAGE_PATTERNS = [
  /^(?:(?:update\s+check\s+failed:\s*)?timeout|timed\s+out)\.?$/i,
  /^(?:typeerror:\s*)?load\s+failed\.?$/i,
];

function isIntentionalNonBugError(message: string, context = ""): boolean {
  const cleanMsg = message.trim();
  if (cleanMsg.length < 3) return true;
  const combined = `${context} ${cleanMsg}`.trim();
  if (ALWAYS_REPORT_BUG_PATTERNS.some((pattern) => pattern.test(combined))) return false;
  if (NON_BUG_EXACT_MESSAGE_PATTERNS.some((pattern) => pattern.test(cleanMsg))) return true;
  return NON_BUG_ERROR_PATTERNS.some((pattern) => pattern.test(combined));
}

function cleanShort(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, maxLength);
}

function pickEnum(value: unknown, allowed: Set<string>, aliases?: Record<string, string>): string | null {
  const raw = cleanShort(value, 32).toLowerCase();
  if (!raw) return null;
  const mapped = aliases?.[raw] ?? raw;
  return allowed.has(mapped) ? mapped : null;
}

function normalizeByokProvider(value: unknown): string | null {
  const raw = cleanShort(value, 64).toLowerCase();
  if (!raw) return null;
  if (KNOWN_BYOK_PROVIDERS.has(raw)) return raw;
  if (raw.includes("openrouter")) return "openrouter";
  if (raw.includes("anthropic") || raw.includes("claude")) return "anthropic";
  if (raw.includes("gemini") || raw.includes("google") || raw.includes("aistudio")) return "gemini";
  if (raw.includes("openai") || raw === "gpt") return "openai";
  if (raw.includes("deepseek")) return "deepseek";
  if (raw.includes("groq")) return "groq";
  if (raw.includes("mistral")) return "mistral";
  if (raw.includes("cerebras")) return "cerebras";
  if (raw.includes("sambanova")) return "sambanova";
  if (raw.includes("ollama") || raw.includes("local") || raw.includes("lmstudio")) return "ollama";
  if (raw.includes("openmi")) return null;
  return "custom";
}

function inferModelSource(explicitSource: string | null, modelTier: string | null, byokProvider: string | null): string | null {
  if (explicitSource && explicitSource !== "unknown") return explicitSource;
  if (modelTier === "free_api") return "free_api";
  if (modelTier === "local" || byokProvider === "ollama") return "local";
  if (modelTier === "byok") return "byok";
  if (modelTier === "free_pool" || modelTier === "paid" || modelTier === "ultra") return "cloud";
  if (byokProvider) return "byok";
  return explicitSource;
}

function parseBoundedInt(value: unknown, min: number, max: number): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  if (rounded < min) return null;
  return Math.min(rounded, max);
}

function parseOptionalBool(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1" || value === 1) return true;
  if (value === "false" || value === "0" || value === 0) return false;
  return null;
}

function cleanCountryCode(value: unknown): string | null {
  const code = cleanShort(value, 8).toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return null;
  if (code === "XX" || code === "T1" || code === "ZZ") return null;
  return code;
}

function extractEdgeCountry(req: Request): string | null {
  const headerNames = [
    "cf-ipcountry",
    "x-vercel-ip-country",
    "x-country-code",
    "fly-client-country",
    "cloudfront-viewer-country",
  ];
  for (const name of headerNames) {
    const code = cleanCountryCode(req.headers.get(name));
    if (code) return code;
  }
  return null;
}

function parseUserAgent(ua: string): {
  os: string;
  device_type: string;
  browser: string;
} {
  const s = ua || "";
  const lower = s.toLowerCase();

  let os = "unknown";
  if (/android/.test(lower)) os = "android";
  else if (/iphone|ipad|ipod|ios/.test(lower)) os = "ios";
  else if (/cros/.test(lower)) os = "chromeos";
  else if (/windows|win32|win64/.test(lower)) os = "windows";
  else if (/mac os x|macintosh|darwin/.test(lower)) os = "macos";
  else if (/linux|x11/.test(lower)) os = "linux";

  let device_type = "unknown";
  if (/ipad|tablet/.test(lower) || (/android/.test(lower) && !/mobile/.test(lower))) {
    device_type = "tablet";
  } else if (/mobi|iphone|ipod|android/.test(lower)) {
    device_type = "mobile";
  } else if (os === "windows" || os === "macos" || os === "linux" || os === "chromeos") {
    device_type = "desktop";
  }

  let browser = "unknown";
  if (/openmi-cli|openmi\/|okhttp|curl|node|bun|rust|reqwest|ureq/.test(lower)) browser = "app";
  else if (/edg\//.test(lower)) browser = "edge";
  else if (/opr\/|opera/.test(lower)) browser = "opera";
  else if (/firefox|fxios/.test(lower)) browser = "firefox";
  else if (/wv\)|webview/.test(lower)) browser = "webview";
  else if (/chrome|crios/.test(lower)) browser = "chrome";
  else if (/safari/.test(lower)) browser = "safari";
  else if (s.length > 0) browser = "other";

  return { os, device_type, browser };
}

function extractReferrerHost(referrer: string): string {
  const cleaned = referrer.trim();
  if (!cleaned) return "direct";
  try {
    const host = new URL(cleaned).hostname.toLowerCase().replace(/^www\./, "");
    if (!host) return "direct";
    if (host === "openmi.space" || host.endsWith(".openmi.space")) return "internal";
    return host.slice(0, 128);
  } catch {
    return "direct";
  }
}

async function resolveAuthenticatedUser(
  req: Request,
  admin: ReturnType<typeof createClient>,
): Promise<{
  user_id: string | null;
  user_email: string | null;
  auth_provider: string | null;
  plan_tier: string;
}> {
  const authHeader = req.headers.get("authorization") ?? "";
  const match = authHeader.match(/^Bearer\s+([A-Za-z0-9._~+/-]+=*)$/i);
  if (!match) return { user_id: null, user_email: null, auth_provider: null, plan_tier: "anon" };

  const token = match[1];
  // Ignore anon/publishable keys passed as Bearer tokens (real user JWTs have 3 segments).
  if (token.split(".").length !== 3) {
    return { user_id: null, user_email: null, auth_provider: null, plan_tier: "anon" };
  }

  try {
    const { data, error } = await admin.auth.getUser(token);
    const user = !error ? data?.user : null;
    const userId = user?.id ?? null;
    if (!userId) return { user_id: null, user_email: null, auth_provider: null, plan_tier: "anon" };

    const userEmail = String(user?.email ?? "").trim() || null;
    const authProvider = String(user?.app_metadata?.provider ?? "email").trim().toLowerCase() || "email";

    let planTier = "free";
    const { data: credit } = await admin
      .from("user_credits")
      .select("paid_until, ultra_until")
      .eq("user_id", userId)
      .maybeSingle();

    if (credit) {
      const now = Date.now();
      const ultraUntil = credit.ultra_until ? Date.parse(String(credit.ultra_until)) : 0;
      const paidUntil = credit.paid_until ? Date.parse(String(credit.paid_until)) : 0;
      if (Number.isFinite(ultraUntil) && ultraUntil > now) {
        planTier = "ultra";
      } else if (Number.isFinite(paidUntil) && paidUntil > now) {
        planTier = "paid";
      }
    }

    return { user_id: userId, user_email: userEmail, auth_provider: authProvider, plan_tier: planTier };
  } catch {
    return { user_id: null, user_email: null, auth_provider: null, plan_tier: "anon" };
  }
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function recordSignupFingerprint(params: {
  req: Request;
  admin: ReturnType<typeof createClient>;
  authInfo: { user_id: string | null; user_email: string | null; auth_provider: string | null };
  candidateUserId: string;
  rawDeviceId: string;
  platform: string;
  country: string;
}): Promise<boolean> {
  try {
    let userId = params.authInfo.user_id;
    let userEmail = params.authInfo.user_email;
    let authProvider = params.authInfo.auth_provider ?? "email";

    // For brand-new email signups awaiting email confirmation (no JWT session yet),
    // verify the user ID against Supabase Auth and only accept accounts created < 10 min ago.
    if (!userId && UUID_REGEX.test(params.candidateUserId)) {
      const { data, error } = await params.admin.auth.admin.getUserById(params.candidateUserId);
      const user = !error ? data?.user : null;
      const createdAtMs = user?.created_at ? Date.parse(user.created_at) : 0;
      if (user?.id && Number.isFinite(createdAtMs) && Date.now() - createdAtMs <= 10 * 60 * 1000) {
        userId = user.id;
        userEmail = String(user.email ?? "").trim() || null;
        authProvider = String(user.app_metadata?.provider ?? "email").trim().toLowerCase() || "email";
      }
    }

    if (!userId || !userEmail) return false;

    const emailHash = await sha256Hex(canonicalizeEmail(userEmail));
    const cleanDeviceId = params.rawDeviceId.trim();
    const deviceIdHash =
      cleanDeviceId.length >= 8 && cleanDeviceId.length <= 256
        ? await sha256Hex(cleanDeviceId)
        : null;

    const realIp = extractClientIp(params.req);
    const ipHash = realIp ? await sha256Hex(realIp) : null;
    const subnet = extractIpSubnet(realIp);
    const ipSubnetHash = subnet ? await sha256Hex(subnet) : null;

    if (!deviceIdHash && !ipHash) return false;

    const { error } = await params.admin.from("account_signup_fingerprints").insert({
      user_id: userId,
      email_hash: emailHash,
      device_id_hash: deviceIdHash,
      ip_hash: ipHash,
      ip_subnet_hash: ipSubnetHash,
      platform: params.platform || "web",
      auth_provider: authProvider,
      country: params.country && params.country !== "XX" ? params.country : null,
    });

    // Ignore duplicate (user already fingerprinted) or missing-table during rollout.
    if (error && error.code !== "23505" && error.code !== "42P01") {
      console.warn("[track] account_signup_fingerprints insert warning:", error.message);
    }
    return !error || error.code === "23505";
  } catch (err) {
    console.warn("[track] recordSignupFingerprint failed:", err);
    return false;
  }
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
  const rl = await checkRateLimit("track", clientIp, TRACK_RATE_LIMIT, TRACK_RATE_WINDOW_SEC, {
    localOnly: true,
  });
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

  const path = cleanShort(body.path, 256) || "/";
  const referrer = cleanShort(body.referrer, 512);
  const sessionId = cleanShort(body.session_id, 64);
  const visitorId = cleanShort(body.visitor_id ?? props.visitor_id, 64);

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

    const context = cleanReportText(props.context, MAX_PROPS_KEY_LENGTH * 4);
    if (isIntentionalNonBugError(message, context)) {
      return jsonResponse({ ok: true, notified: false, ignored: true }, 202, undefined, req);
    }

    // Send only once for the same error on the same platform.
    const { data: existingReport } = await admin
      .from("error_reports")
      .select("id")
      .eq("platform", platform)
      .eq("message", message)
      .limit(1)
      .maybeSingle();
    if (existingReport?.id) {
      return jsonResponse({ ok: true, notified: false, ignored: true, deduplicated: true }, 202, undefined, req);
    }

    // Cap total new error reports per 24 hours to prevent notification floods.
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { count: dailyCount } = await admin
      .from("error_reports")
      .select("id", { count: "exact", head: true })
      .gte("created_at", since24h);
    if ((dailyCount ?? 0) >= ERROR_REPORT_DAILY_CAP) {
      return jsonResponse({ ok: true, notified: false, ignored: true, capped: true }, 202, undefined, req);
    }

    const report = {
      platform,
      message,
      path: path === "/" ? "" : path.split(/[?#]/, 1)[0].slice(0, 256),
      context,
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

  // Enrich structured tracker columns (server-side UA + edge geo + optional verified user JWT).
  const uaInfo = parseUserAgent(req.headers.get("user-agent") ?? "");
  const platformAliases: Record<string, string> = {
    website: "web",
    browser: "web",
    rune: "desktop",
    tui: "cli",
  };
  const osAliases: Record<string, string> = {
    win32: "windows",
    win64: "windows",
    darwin: "macos",
    osx: "macos",
    mac: "macos",
  };

  // For download_click, props.platform historically meant the download target (e.g. android/cli)
  // rather than the client sending the event. Prefer top-level body.platform first.
  const explicitPlatform =
    pickEnum(body.platform, ALLOWED_PLATFORMS, platformAliases) ??
    (event !== "download_click" ? pickEnum(props.platform, ALLOWED_PLATFORMS, platformAliases) : null) ??
    "web";

  const os =
    pickEnum(body.os ?? props.os, ALLOWED_OS, osAliases) ??
    (explicitPlatform === "android" ? "android" : explicitPlatform === "termux" ? "termux" : uaInfo.os);

  const deviceType =
    pickEnum(body.device_type ?? props.device_type, ALLOWED_DEVICE_TYPES) ??
    (explicitPlatform === "cli" || explicitPlatform === "termux"
      ? "terminal"
      : explicitPlatform === "desktop"
      ? "desktop"
      : explicitPlatform === "android"
      ? "mobile"
      : uaInfo.device_type);

  const browser =
    pickEnum(body.browser ?? props.browser, ALLOWED_BROWSERS) ??
    (explicitPlatform === "cli" || explicitPlatform === "termux"
      ? "cli"
      : explicitPlatform === "android" || explicitPlatform === "desktop"
      ? "app"
      : uaInfo.browser);

  const appVersion = cleanShort(body.app_version ?? props.app_version, 40) || null;
  const arch = cleanShort(body.arch ?? props.arch, 24).toLowerCase() || null;
  const country =
    extractEdgeCountry(req) ??
    cleanCountryCode(body.country ?? props.country) ??
    "XX";
  const region = cleanShort(body.region ?? props.region, 64) || null;
  const referrerHost = extractReferrerHost(referrer);
  const utmSource = cleanShort(body.utm_source ?? props.utm_source, 80).toLowerCase() || null;
  const utmMedium = cleanShort(body.utm_medium ?? props.utm_medium, 80).toLowerCase() || null;
  const utmCampaign = cleanShort(body.utm_campaign ?? props.utm_campaign, 80).toLowerCase() || null;
  const isModelOrPresenceEvent =
    event === "model_used" ||
    event === "turn_completed" ||
    event === "first_message_sent" ||
    event === "byok_configured" ||
    event === "heartbeat" ||
    event === "quota_hit" ||
    event === "queue_wait";
  const modelId = cleanShort(body.model_id ?? props.model_id ?? props.model, 128) || null;
  const modelTier =
    pickEnum(body.model_tier ?? props.model_tier, ALLOWED_MODEL_TIERS) ??
    (modelId ? "unknown" : null);
  const byokProvider = isModelOrPresenceEvent
    ? normalizeByokProvider(
        body.byok_provider ?? props.byok_provider ?? props.provider_name ?? body.provider,
      )
    : null;
  const explicitModelSource = isModelOrPresenceEvent
    ? pickEnum(
        body.model_source ?? props.model_source ?? body.active_source ?? props.active_source,
        ALLOWED_MODEL_SOURCES,
      )
    : null;
  const modelSource = isModelOrPresenceEvent
    ? inferModelSource(explicitModelSource, modelTier, byokProvider)
    : null;
  const feature = cleanShort(body.feature ?? props.feature, 64).toLowerCase() || null;
  const outcome = cleanShort(body.outcome ?? props.outcome, 64).toLowerCase() || null;
  const durationMs = parseBoundedInt(body.duration_ms ?? props.duration_ms, 0, 86_400_000);
  const tokensTotal = parseBoundedInt(body.tokens_total ?? props.tokens_total, 0, 50_000_000);
  const stepsCount = parseBoundedInt(body.steps_count ?? props.steps_count ?? props.messages_sent, 0, 10_000);
  const explicitStreaming = parseOptionalBool(body.is_streaming ?? props.is_streaming);
  const currentView = cleanShort(body.current_view ?? props.current_view ?? path, 128) || null;

  const authInfo = await resolveAuthenticatedUser(req, admin);

  if (event === "signup_done" || event === "signup_fingerprint") {
    const rawDeviceId = cleanShort(body.device_id ?? props.device_id, 256);
    const candidateUserId = cleanShort(body.user_id ?? props.user_id, 64);
    const fingerprinted = await recordSignupFingerprint({
      req,
      admin,
      authInfo,
      candidateUserId,
      rawDeviceId,
      platform: explicitPlatform,
      country,
    });
    if (event === "signup_fingerprint") {
      return jsonResponse({ ok: true, fingerprinted }, 202, undefined, req);
    }
  }

  // Build deterministic actor & presence key (one row per actor per platform).
  const actorKey = authInfo.user_id
    ? `u:${authInfo.user_id}`
    : visitorId
    ? `v:${visitorId}`
    : sessionId
    ? `s:${sessionId}`
    : null;

  const nowIso = new Date().toISOString();
  if (actorKey) {
    const presenceKey = `${actorKey}:${explicitPlatform}`;
    const isStreaming =
      explicitStreaming !== null
        ? explicitStreaming
        : event === "model_used"
        ? true
        : event === "turn_completed" || event === "session_end"
        ? false
        : false;
    const activeSource = modelSource && modelSource !== "unknown" ? modelSource : "idle";

    if (event === "session_end" && explicitPlatform !== "web") {
      // Single-instance desktop/mobile app closed or backgrounded: clear streaming immediately
      // and expire presence row if it matches this session.
      let delQuery = admin
        .from("active_presence")
        .delete()
        .eq("presence_key", presenceKey);
      if (sessionId) delQuery = delQuery.eq("session_id", sessionId);
      const { error: delErr } = await delQuery;
      if (delErr && delErr.code !== "42P01" && delErr.code !== "PGRST205") {
        console.warn("[track] active_presence delete warning:", delErr.message);
      }
    } else if (event === "session_end") {
      // Web users may have other tabs open: just clear is_streaming without evicting active presence.
      const { error: updErr } = await admin
        .from("active_presence")
        .update({ is_streaming: false })
        .eq("presence_key", presenceKey);
      if (updErr && updErr.code !== "42P01" && updErr.code !== "PGRST205") {
        console.warn("[track] active_presence update warning:", updErr.message);
      }
    } else {
      const presenceRow: Record<string, unknown> = {
        presence_key: presenceKey,
        actor_key: actorKey,
        session_id: sessionId || null,
        visitor_id: visitorId || null,
        user_id: authInfo.user_id,
        platform: explicitPlatform,
        os,
        device_type: deviceType,
        app_version: appVersion,
        country,
        plan_tier: authInfo.plan_tier,
        active_source: activeSource,
        is_streaming: isStreaming,
        current_view: currentView,
        last_seen_at: nowIso,
      };
      if (modelId) presenceRow.active_model_id = modelId;
      if (byokProvider) presenceRow.active_byok_provider = byokProvider;

      const { error: presErr } = await admin
        .from("active_presence")
        .upsert(presenceRow, { onConflict: "presence_key" });
      if (presErr && presErr.code !== "42P01" && presErr.code !== "PGRST205") {
        console.warn("[track] active_presence upsert warning:", presErr.message);
      }
    }
  }

  // Heartbeats update active_presence only so analytics_events stays compact and fast.
  if (event === "heartbeat") {
    return jsonResponse({ ok: true, presence: true }, 202, undefined, req);
  }

  // Strip raw device_id / user_id from stored analytics props
  const safeProps = { ...props };
  delete safeProps.device_id;
  delete safeProps.user_id;

  const enrichedRow = {
    event,
    path,
    referrer,
    session_id: sessionId,
    visitor_id: visitorId || null,
    platform: explicitPlatform,
    os,
    device_type: deviceType,
    browser,
    app_version: appVersion,
    arch,
    country,
    region,
    referrer_host: referrerHost,
    utm_source: utmSource,
    utm_medium: utmMedium,
    utm_campaign: utmCampaign,
    user_id: authInfo.user_id,
    plan_tier: authInfo.plan_tier,
    model_id: modelId,
    model_tier: modelTier,
    model_source: modelSource,
    byok_provider: byokProvider,
    feature,
    outcome,
    duration_ms: durationMs,
    tokens_total: tokensTotal,
    steps_count: stepsCount,
    props: safeProps,
  };

  let { error } = await admin.from("analytics_events").insert(enrichedRow);

  // Zero-downtime fallback if Edge Function deploys before the SQL migration runs.
  if (error && (error.code === "42703" || error.code === "PGRST204")) {
    const legacyProps = {
      ...safeProps,
      ...(modelSource ? { model_source: modelSource } : {}),
      ...(byokProvider ? { byok_provider: byokProvider } : {}),
      ...(outcome ? { outcome } : {}),
      ...(durationMs !== null ? { duration_ms: durationMs } : {}),
      ...(tokensTotal !== null ? { tokens_total: tokensTotal } : {}),
      ...(stepsCount !== null ? { steps_count: stepsCount } : {}),
    };
    const legacyRow = {
      event,
      path,
      referrer,
      session_id: sessionId,
      visitor_id: visitorId || null,
      platform: explicitPlatform,
      os,
      device_type: deviceType,
      browser,
      app_version: appVersion,
      arch,
      country,
      region,
      referrer_host: referrerHost,
      utm_source: utmSource,
      utm_medium: utmMedium,
      utm_campaign: utmCampaign,
      user_id: authInfo.user_id,
      plan_tier: authInfo.plan_tier,
      model_id: modelId,
      model_tier: modelTier,
      feature,
      props: legacyProps,
    };
    const secondTry = await admin.from("analytics_events").insert(legacyRow);
    error = secondTry.error;

    if (error && (error.code === "42703" || error.code === "PGRST204")) {
      const fallbackProps = {
        ...legacyProps,
        platform: explicitPlatform,
        os,
        device_type: deviceType,
        country,
        ...(appVersion ? { app_version: appVersion } : {}),
        ...(modelId ? { model_id: modelId, model_tier: modelTier } : {}),
        ...(feature ? { feature } : {}),
      };
      const fallback = await admin.from("analytics_events").insert({
        event,
        path,
        referrer,
        session_id: sessionId,
        props: fallbackProps,
      });
      error = fallback.error;
    }
  }

  if (error) {
    console.error("[track] Insert failed:", error);
    return jsonResponse({ error: "insert_failed" }, 500, undefined, req);
  }
  return jsonResponse({ ok: true }, 202, undefined, req);
});
