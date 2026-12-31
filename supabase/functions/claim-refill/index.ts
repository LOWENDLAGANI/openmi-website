// Supabase Edge Function: claim-refill
// Ad-supported free token refill endpoint for non-paying Openmi users.
//
// GET  /functions/v1/claim-refill
//   Headers: Authorization: Bearer <user_jwt>
//   Returns current refill eligibility, cooldown, daily count, and captcha_enabled.
//
// POST /functions/v1/claim-refill
//   Headers: Authorization: Bearer <user_jwt>
//   Body:    { "turnstile_token": "...", "platform": "web|android|desktop|cli" }
//   Grants +250,000 permanent tokens every 6 hours (max 3 claims per rolling 24h)
//   for free/non-paying users only.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { verifyAuthenticatedUser } from "../_shared/auth.ts";
import { checkRateLimit } from "../_shared/rate_limit.ts";
import { extractClientIp, sha256Hex, verifyTurnstileToken } from "../_shared/anti_abuse.ts";

const VALID_PLATFORMS = new Set(["web", "android", "desktop", "cli"]);

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return optionsResponse(req);
  }

  if (req.method !== "GET" && req.method !== "POST") {
    return jsonResponse(
      { error: "method_not_allowed", message: "Only GET and POST are allowed." },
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

  const auth = await verifyAuthenticatedUser(admin, req);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error, message: auth.message }, auth.status, undefined, req);
  }

  const { data: settings } = await admin
    .from("app_settings")
    .select("captcha_enabled")
    .eq("id", 1)
    .maybeSingle();

  const captchaEnabled = settings?.captcha_enabled !== false;

  // GET: return eligibility & cooldown status
  if (req.method === "GET") {
    const { data, error } = await admin.rpc("get_ad_refill_status", {
      p_user_id: auth.userId,
    });
    if (error) {
      return jsonResponse(
        { error: "status_failed", message: error.message || "Could not load refill status." },
        500,
        undefined,
        req,
      );
    }
    const status = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
    return jsonResponse(
      {
        ok: true,
        ...status,
        captcha_enabled: captchaEnabled,
      },
      200,
      undefined,
      req,
    );
  }

  // POST: claim free refill tokens
  const authProvider = String(auth.user.app_metadata?.provider ?? "email").toLowerCase();
  if (authProvider === "email" && !auth.user.email_confirmed_at) {
    return jsonResponse(
      {
        error: "email_not_verified",
        message: "Please confirm your email address first before claiming free refill tokens.",
      },
      403,
      undefined,
      req,
    );
  }

  const clientIp = extractClientIp(req);
  const userRl = await checkRateLimit("claim_refill_user", auth.userId, 15, 600);
  if (!userRl.allowed) {
    return jsonResponse(
      {
        error: "rate_limited",
        message: "Too many refill attempts. Please wait a few minutes and try again.",
      },
      429,
      undefined,
      req,
    );
  }

  if (clientIp) {
    const ipRl = await checkRateLimit("claim_refill_ip", clientIp, 60, 3600);
    if (!ipRl.allowed) {
      return jsonResponse(
        {
          error: "rate_limited",
          message: "Too many refill attempts from this network. Please try again later.",
        },
        429,
        undefined,
        req,
      );
    }
  }

  let body: { turnstile_token?: unknown; platform?: unknown } = {};
  try {
    body = (await req.json()) as { turnstile_token?: unknown; platform?: unknown };
  } catch {
    body = {};
  }

  const rawPlatform = String(body?.platform ?? "web").trim().toLowerCase();
  const platform = VALID_PLATFORMS.has(rawPlatform) ? rawPlatform : "web";

  if (captchaEnabled) {
    const tsToken = String(body?.turnstile_token ?? "").trim();
    const tsResult = await verifyTurnstileToken(tsToken, clientIp);
    if (!tsResult.ok) {
      return jsonResponse(
        {
          error: tsResult.error ?? "captcha_failed",
          message: "Please complete the verification check to claim your free tokens.",
        },
        400,
        undefined,
        req,
      );
    }
  }

  const ipHash = clientIp ? await sha256Hex(clientIp) : null;

  const { data, error } = await admin.rpc("claim_ad_refill", {
    p_user_id: auth.userId,
    p_ip_hash: ipHash,
    p_platform: platform,
  });

  if (error) {
    return jsonResponse(
      { error: "claim_failed", message: error.message || "Could not process token refill." },
      500,
      undefined,
      req,
    );
  }

  const result = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const status = String(result.status ?? "error");

  if (status === "paid_exempt") {
    return jsonResponse(
      {
        ok: false,
        ...result,
        message: "Your account is a paid Openmi account and is completely ad-free.",
      },
      200,
      undefined,
      req,
    );
  }

  if (status === "cooldown") {
    return jsonResponse(
      {
        ok: false,
        ...result,
        message: "Please wait for the 30-second cooldown before claiming your next +100,000 tokens.",
      },
      429,
      undefined,
      req,
    );
  }

  if (status === "daily_limit") {
    return jsonResponse(
      {
        ok: false,
        ...result,
        message: "You have reached today's maximum of 1,000,000 free tokens (10 claims). Check back later!",
      },
      429,
      undefined,
      req,
    );
  }

  const grantedUnits = Number(result.granted_units ?? 100000);
  return jsonResponse(
    {
      ok: true,
      ...result,
      message: `+${grantedUnits.toLocaleString("en-US")} free tokens added to your Openmi account!`,
    },
    200,
    undefined,
    req,
  );
});
