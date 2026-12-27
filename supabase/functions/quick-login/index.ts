// Supabase Edge Function: quick-login
// Cross-device web sign-in via one-time-use expiring codes generated on /dashboard.
//
// Endpoints:
//   POST /functions/v1/quick-login/issue  (Authorization: Bearer <user_jwt>)
//     -> Issues a fresh 8-char one-time code (XXXX-XXXX) valid for 5 minutes and invalidates any previous unused code.
//
//   POST /functions/v1/quick-login/exchange  (Public, IP rate-limited)
//     -> Body: { "code": "XXXX-XXXX" }
//     -> Atomically consumes the code (one-time use) and returns a one-time Supabase magiclink token_hash
//        that the client exchanges via supabase.auth.verifyOtp({ token_hash, type: "magiclink" }).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isOriginAllowed, jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { EMAIL_VERIFY_CUTOFF_MS, verifyAuthenticatedUser } from "../_shared/auth.ts";
import { checkRateLimit, getClientIp } from "../_shared/rate_limit.ts";
import { enforceClientVersion } from "../_shared/version_gate.ts";

// 32-character unambiguous alphabet (omits 0, O, 1, I) -> 32^8 = ~1.1 trillion combinations
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
const CODE_TTL_SECONDS = 300; // 5 minutes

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
    return optionsResponse(req);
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

  const versionCheck = await enforceClientVersion(admin, req);
  if (!versionCheck.allowed) {
    return versionCheck.response;
  }

  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "");

  // Route 1: Issue a fresh one-time-use expiring code for the authenticated user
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

    const rl = await checkRateLimit("quick_login_issue", auth.userId, 10, 60);
    if (!rl.allowed) {
      return jsonResponse(
        {
          error: "rate_limited",
          message: "Too many code generation requests. Please wait a moment.",
          retry_after: rl.retryAfterSec,
        },
        429,
      );
    }

    const nowMs = Date.now();
    const expiresAtIso = new Date(nowMs + CODE_TTL_SECONDS * 1000).toISOString();

    // Replace the account's code atomically, retrying only if the generated code collides.
    let rawCode = "";
    let issued = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      rawCode = generateRawCode();
      const codeHash = await sha256Hex(rawCode);
      const { data, error } = await admin.rpc("replace_quick_login_code", {
        p_user_id: auth.userId,
        p_code_hash: codeHash,
        p_expires_at: expiresAtIso,
      });
      if (!error && data === true) {
        issued = true;
        break;
      }
      if (error ? error.code !== "23505" : data !== false) break;
    }

    if (!issued) {
      return jsonResponse(
        { error: "issue_failed", message: "Could not generate a quick login code. Please try again." },
        500,
      );
    }

    return jsonResponse({
      ok: true,
      code: formatCode(rawCode),
      expires_in_seconds: CODE_TTL_SECONDS,
      expires_at: expiresAtIso,
    });
  }

  // Route 2: Exchange a one-time code for a Supabase magiclink token_hash
  if (path.endsWith("/exchange")) {
    if (req.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed", message: "Only POST is allowed." }, 405);
    }

    const reqOrigin = req.headers.get("origin");
    if (reqOrigin && !isOriginAllowed(reqOrigin)) {
      return jsonResponse(
        { error: "forbidden_origin", message: "Cross-origin requests from this domain are not allowed." },
        403,
        undefined,
        req,
      );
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

    // Atomically mark the code as used if it is still valid and unused (strict one-time use)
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
          message: "Code is invalid, already used, or expired. Generate a new code from your Dashboard.",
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
