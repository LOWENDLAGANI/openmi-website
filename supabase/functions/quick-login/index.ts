// Supabase Edge Function: quick-login
// Cross-device web sign-in via rotating 30-second codes displayed on /dashboard.
//
// Endpoints:
//   POST /functions/v1/quick-login/issue  (Authorization: Bearer <user_jwt>)
//     -> Issues a fresh 8-char code (XXXX-XXXX) that rotates every 30s (with 10s grace window).
//
//   POST /functions/v1/quick-login/exchange  (Public, IP rate-limited)
//     -> Body: { "code": "XXXX-XXXX" }
//     -> Atomically consumes the code and returns a one-time Supabase magiclink token_hash
//        that the client exchanges via supabase.auth.verifyOtp({ token_hash, type: "magiclink" }).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { EMAIL_VERIFY_CUTOFF_MS, verifyAuthenticatedUser } from "../_shared/auth.ts";
import { checkRateLimit, getClientIp } from "../_shared/rate_limit.ts";

// 32-character unambiguous alphabet (omits 0, O, 1, I) -> 32^8 = ~1.1 trillion combinations
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
const ROTATION_SECONDS = 30;
const GRACE_SECONDS = 10;

function generateRawCode(): string {
  const bytes = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i++) {
    out += CODE_ALPHABET[bytes[i] & 31];
  }
  return out;
}

function formatCode(raw: string): string {
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

function normalizeCode(input: unknown): string {
  return String(input ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function isValidNormalizedCode(code: string): boolean {
  if (code.length !== CODE_LENGTH) return false;
  for (let i = 0; i < code.length; i++) {
    if (!CODE_ALPHABET.includes(code[i])) return false;
  }
  return true;
}

async function sha256Hex(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return optionsResponse();
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceKey) {
    return jsonResponse(
      { error: "server_misconfigured", message: "Missing Supabase credentials." },
      500,
    );
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "");

  // Route 1: Issue a fresh 30-second rotating code for the authenticated user
  if (path.endsWith("/issue") || (path.endsWith("/quick-login") && req.method === "GET")) {
    if (req.method !== "POST" && req.method !== "GET") {
      return jsonResponse({ error: "method_not_allowed", message: "Use GET or POST." }, 405);
    }

    const auth = await verifyAuthenticatedUser(admin, req);
    if (!auth.ok) {
      return jsonResponse({ error: auth.error, message: auth.message }, auth.status);
    }

    if (!auth.user.email) {
      return jsonResponse(
        { error: "email_required", message: "Quick login codes require an account with an email address." },
        400,
      );
    }

    const rl = await checkRateLimit("quick_login_issue", auth.userId, 12, 60);
    if (!rl.allowed) {
      return jsonResponse(
        {
          error: "rate_limited",
          message: "Too many code refresh requests. Please wait a moment.",
          retry_after: rl.retryAfterSec,
        },
        429,
      );
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const rotatesAtIso = new Date(nowMs + ROTATION_SECONDS * 1000).toISOString();
    const expiresAtIso = new Date(nowMs + (ROTATION_SECONDS + GRACE_SECONDS) * 1000).toISOString();

    // Best-effort cleanup of expired or already-used rows for this user
    await admin
      .from("quick_login_codes")
      .delete()
      .eq("user_id", auth.userId)
      .or(`expires_at.lt.${nowIso},used_at.not.is.null`);

    // Keep at most 1 previous active code (for the 10s grace window) before inserting the new one
    const { data: existingRows } = await admin
      .from("quick_login_codes")
      .select("id")
      .eq("user_id", auth.userId)
      .is("used_at", null)
      .order("created_at", { ascending: false });

    if (existingRows && existingRows.length > 1) {
      const staleIds = existingRows.slice(1).map((r) => r.id);
      await admin.from("quick_login_codes").delete().in("id", staleIds);
    }

    // Generate and insert a unique code (retry once on astronomically unlikely hash collision)
    let rawCode = "";
    let inserted = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      rawCode = generateRawCode();
      const codeHash = await sha256Hex(rawCode);
      const { error: insertErr } = await admin.from("quick_login_codes").insert({
        user_id: auth.userId,
        code_hash: codeHash,
        expires_at: expiresAtIso,
      });
      if (!insertErr) {
        inserted = true;
        break;
      }
    }

    if (!inserted) {
      return jsonResponse(
        { error: "issue_failed", message: "Could not generate a quick login code. Please try again." },
        500,
      );
    }

    return jsonResponse({
      ok: true,
      code: formatCode(rawCode),
      rotates_in_seconds: ROTATION_SECONDS,
      rotates_at: rotatesAtIso,
      expires_at: expiresAtIso,
    });
  }

  // Route 2: Exchange a rotating code for a one-time Supabase magiclink token_hash
  if (path.endsWith("/exchange")) {
    if (req.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed", message: "Only POST is allowed." }, 405);
    }

    const clientIp = getClientIp(req);
    const rl = await checkRateLimit("quick_login_exchange", clientIp, 10, 60);
    if (!rl.allowed) {
      return jsonResponse(
        {
          error: "rate_limited",
          message: "Too many login attempts. Please wait a minute and try again.",
          retry_after: rl.retryAfterSec,
        },
        429,
      );
    }

    let body: { code?: unknown };
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "invalid_json", message: "Invalid JSON body." }, 400);
    }

    const normalized = normalizeCode(body?.code);
    if (!isValidNormalizedCode(normalized)) {
      return jsonResponse(
        { error: "invalid_code", message: "Enter a valid 8-character code from your Dashboard." },
        400,
      );
    }

    const codeHash = await sha256Hex(normalized);
    const nowIso = new Date().toISOString();

    // Atomically mark the code as used if it is still valid and unused
    const { data: claimed, error: claimErr } = await admin
      .from("quick_login_codes")
      .update({ used_at: nowIso })
      .eq("code_hash", codeHash)
      .is("used_at", null)
      .gt("expires_at", nowIso)
      .select("user_id")
      .maybeSingle();

    if (claimErr || !claimed?.user_id) {
      return jsonResponse(
        {
          error: "invalid_or_expired_code",
          message: "Code is invalid or expired. Check your Dashboard for the latest code.",
        },
        401,
      );
    }

    const { data: userData, error: userErr } = await admin.auth.admin.getUserById(claimed.user_id);
    if (userErr || !userData?.user) {
      return jsonResponse(
        { error: "user_not_found", message: "Account could not be found." },
        404,
      );
    }

    const user = userData.user;
    const bannedUntil = (user as { banned_until?: string | null }).banned_until;
    if (bannedUntil && Date.parse(bannedUntil) > Date.now()) {
      return jsonResponse(
        { error: "account_banned", message: "This account has been suspended by an administrator." },
        403,
      );
    }

    const createdAtMs = user.created_at ? Date.parse(user.created_at) : 0;
    const authProvider = String(user.app_metadata?.provider ?? "email");
    if (
      authProvider === "email" &&
      Number.isFinite(createdAtMs) &&
      createdAtMs >= EMAIL_VERIFY_CUTOFF_MS &&
      !user.email_confirmed_at
    ) {
      return jsonResponse(
        {
          error: "email_not_verified",
          message: "Please confirm your email address to activate your Openmi account.",
        },
        403,
      );
    }

    if (!user.email) {
      return jsonResponse(
        { error: "email_required", message: "This account does not have an email address for quick login." },
        400,
      );
    }

    const { data: linkData, error: linkErr } = await admin.auth.admin.generateLink({
      type: "magiclink",
      email: user.email,
    });

    const hashedToken = linkData?.properties?.hashed_token;
    if (linkErr || !hashedToken) {
      return jsonResponse(
        { error: "session_issue_failed", message: "Could not complete sign-in. Please try again." },
        500,
      );
    }

    // Best-effort cleanup of globally expired codes
    await admin
      .from("quick_login_codes")
      .delete()
      .lt("expires_at", new Date(Date.now() - 5 * 60_000).toISOString());

    return jsonResponse({
      ok: true,
      token_hash: hashedToken,
      verification_type: linkData.properties.verification_type || "magiclink",
      email: user.email,
    });
  }

  return jsonResponse({ error: "not_found", message: "Unknown quick-login route." }, 404);
});
