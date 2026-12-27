// Supabase Edge Function: claim-starter
// Gated one-time 2M free starter token claim endpoint for authenticated Openmi users.
//
// POST /functions/v1/claim-starter
//   Headers: Authorization: Bearer <user_jwt>
//   Body:    { "turnstile_token": "...", "device_id": "...", "platform": "web|android|desktop|cli" }
//
// Enforces:
//   1. Verified email (for email/password signups) & non-banned account
//   2. Upstash Redis rate limiting (per-user and per-IP)
//   3. Cloudflare Turnstile verification (when enabled in app_settings)
//   4. Disposable email domain blocklist
//   5. Permanent hashed tombstones (canonical email, OAuth identity, device ID, IP & subnet)
//      with soft-deny policy: account stays active with 0 starter tokens (BYOK / paid pass still work).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { verifyAuthenticatedUser } from "../_shared/auth.ts";
import { checkRateLimit } from "../_shared/rate_limit.ts";
import { enforceClientVersion } from "../_shared/version_gate.ts";
import {
  canonicalizeEmail,
  extractClientIp,
  extractIpSubnet,
  extractPrimaryOAuthIdentity,
  isDisposableEmail,
  sha256Hex,
  verifyTurnstileToken,
} from "../_shared/anti_abuse.ts";

const VALID_PLATFORMS = new Set(["web", "android", "desktop", "cli"]);

function denialMessageForReason(reason: string): string {
  switch (reason) {
    case "disposable_email":
      return "Your account is active, but disposable/temporary email addresses are not eligible for free starter tokens. You can still use Openmi with your own API key (BYOK) or purchase a pass.";
    case "email_already_claimed":
    case "oauth_already_claimed":
      return "Your account is active, but free starter tokens were already claimed with this email or linked account. You can still use Openmi with your own API key (BYOK) or purchase a pass.";
    case "device_limit_reached":
      return "Your account is active, but free starter tokens have already been claimed on this device. You can still use Openmi with your own API key (BYOK) or purchase a pass.";
    case "ip_limit_reached":
      return "Your account is active, but too many free starter token claims were recently made from this network. You can still use Openmi with your own API key (BYOK) or purchase a pass.";
    default:
      return "Your account is active, but free starter tokens could not be granted for this account. You can still use Openmi with your own API key (BYOK) or purchase a pass.";
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return optionsResponse(req);
  }

  if (req.method !== "POST") {
    return jsonResponse(
      { error: "method_not_allowed", message: "Only POST is allowed." },
      405,
      undefined,
      req,
    );
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceKey) {
    return jsonResponse(
      { error: "server_misconfigured", message: "Missing Supabase credentials." },
      500,
      undefined,
      req,
    );
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const versionCheck = await enforceClientVersion(admin, req);
  if (!versionCheck.allowed) {
    return versionCheck.response;
  }

  const auth = await verifyAuthenticatedUser(admin, req);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error, message: auth.message }, auth.status, undefined, req);
  }

  // Always require confirmed email for email/password accounts before granting starter tokens.
  const authProvider = String(auth.user.app_metadata?.provider ?? "email").toLowerCase();
  if (authProvider === "email" && !auth.user.email_confirmed_at) {
    return jsonResponse(
      {
        error: "email_not_verified",
        message: "Please confirm your email address first before claiming your free starter tokens.",
      },
      403,
      undefined,
      req,
    );
  }

  const clientIp = extractClientIp(req);
  const userRl = await checkRateLimit("claim_starter_user", auth.userId, 5, 600);
  if (!userRl.allowed) {
    return jsonResponse(
      {
        error: "rate_limited",
        message: "Too many claim attempts. Please wait a few minutes and try again.",
      },
      429,
      undefined,
      req,
    );
  }

  if (clientIp) {
    const ipRl = await checkRateLimit("claim_starter_ip", clientIp, 12, 3600);
    if (!ipRl.allowed) {
      return jsonResponse(
        {
          error: "rate_limited",
          message: "Too many starter claim attempts from this network. Please try again later.",
        },
        429,
        undefined,
        req,
      );
    }
  }

  let body: { turnstile_token?: unknown; device_id?: unknown; platform?: unknown } = {};
  try {
    body = (await req.json()) as { turnstile_token?: unknown; device_id?: unknown; platform?: unknown };
  } catch {
    body = {};
  }

  const rawPlatform = String(body?.platform ?? "web").trim().toLowerCase();
  const platform = VALID_PLATFORMS.has(rawPlatform) ? rawPlatform : "web";
  const isNativePlatform = platform === "android" || platform === "desktop" || platform === "cli";

  const rawDeviceId = String(body?.device_id ?? "").trim();
  const hasValidDeviceId = rawDeviceId.length >= 16 && rawDeviceId.length <= 256;

  if (isNativePlatform && !hasValidDeviceId) {
    return jsonResponse(
      {
        error: "device_id_required",
        message: "A valid device identifier is required to claim starter tokens from native apps.",
      },
      400,
      undefined,
      req,
    );
  }

  const { data: settings } = await admin
    .from("app_settings")
    .select("captcha_enabled, starter_require_turnstile, starter_block_disposable_emails")
    .eq("id", 1)
    .maybeSingle();

  const captchaEnabled = settings?.captcha_enabled !== false;
  const requireTurnstile = settings?.starter_require_turnstile !== false;

  // Web claims require Cloudflare Turnstile; native apps (Android/Desktop/CLI)
  // claim directly in-app and are gated by mandatory hardware device_id + IP/subnet/email tombstones.
  if (!isNativePlatform && captchaEnabled && requireTurnstile) {
    const tsToken = String(body?.turnstile_token ?? "").trim();
    const tsResult = await verifyTurnstileToken(tsToken, clientIp);
    if (!tsResult.ok) {
      return jsonResponse(
        {
          error: tsResult.error ?? "captcha_failed",
          message: "Please complete the verification check to claim your free starter tokens.",
        },
        400,
        undefined,
        req,
      );
    }
  }

  const rawEmail = String(auth.user.email ?? "").trim();
  if (!rawEmail) {
    return jsonResponse(
      { error: "email_required", message: "An email address is required to claim starter tokens." },
      400,
      undefined,
      req,
    );
  }

  const canonicalEmail = canonicalizeEmail(rawEmail);
  const disposable = isDisposableEmail(rawEmail);
  const emailHash = await sha256Hex(canonicalEmail);

  const oauthIdentity = extractPrimaryOAuthIdentity(auth.user);
  const oauthHash = oauthIdentity ? await sha256Hex(oauthIdentity) : null;

  const deviceIdHash =
    rawDeviceId.length >= 8 && rawDeviceId.length <= 256
      ? await sha256Hex(rawDeviceId)
      : null;

  const ipHash = clientIp ? await sha256Hex(clientIp) : null;
  const subnet = extractIpSubnet(clientIp);
  const ipSubnetHash = subnet ? await sha256Hex(subnet) : null;

  const { data, error } = await admin.rpc("claim_starter_quota", {
    p_user_id: auth.userId,
    p_email_hash: emailHash,
    p_oauth_identity_hash: oauthHash,
    p_device_id_hash: deviceIdHash,
    p_ip_hash: ipHash,
    p_ip_subnet_hash: ipSubnetHash,
    p_platform: platform,
    p_disposable_email: disposable,
  });

  if (error) {
    return jsonResponse(
      { error: "claim_failed", message: error.message || "Could not process starter token claim." },
      500,
      undefined,
      req,
    );
  }

  const result = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const status = String(result.status ?? "denied");

  if (status === "denied") {
    const reason = String(result.reason ?? "ineligible");
    return jsonResponse(
      {
        ok: false,
        status: "denied",
        reason,
        granted_units: 0,
        quota_wallet: Number(result.quota_wallet ?? 0),
        starter_quota_status: "denied",
        message: denialMessageForReason(reason),
      },
      403,
      undefined,
      req,
    );
  }

  if (status === "already_granted") {
    return jsonResponse(
      {
        ok: true,
        status: "already_granted",
        granted_units: 0,
        quota_wallet: Number(result.quota_wallet ?? 0),
        starter_quota_status: "granted",
        message: "Your one-time free starter tokens have already been claimed.",
      },
      200,
      undefined,
      req,
    );
  }

  const grantedUnits = Number(result.granted_units ?? 0);
  return jsonResponse(
    {
      ok: true,
      status: "granted",
      granted_units: grantedUnits,
      quota_wallet: Number(result.quota_wallet ?? 0),
      starter_quota_status: "granted",
      message: `Success! ${grantedUnits.toLocaleString()} free starter tokens have been added to your account.`,
    },
    200,
    undefined,
    req,
  );
});
