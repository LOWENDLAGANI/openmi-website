// Supabase Edge Function: claim-compensation
// Claims a per-recipient email compensation link for the authenticated Openmi user.
//
// POST /functions/v1/claim-compensation
//   Headers: Authorization: Bearer <user_jwt>
//   Body:    { "token": "<raw-claim-token>" }
//
// Hashes the raw token with SHA-256 and delegates atomically to public.claim_compensation,
// which verifies recipient email/user ownership, expiration, and single-use semantics before
// crediting Wallet Coins, permanent quota_wallet Tokens, and/or Paid/Ultra Pass days.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { verifyAuthenticatedUser } from "../_shared/auth.ts";
import { checkRateLimit } from "../_shared/rate_limit.ts";
import { enforceClientVersion } from "../_shared/version_gate.ts";

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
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

  const rl = await checkRateLimit("claim_compensation", auth.userId, 15, 300);
  if (!rl.allowed) {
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

  let body: { token?: unknown };
  try {
    body = (await req.json()) as { token?: unknown };
  } catch {
    return jsonResponse(
      { error: "invalid_json", message: "Invalid JSON body." },
      400,
      undefined,
      req,
    );
  }

  const rawToken = String(body?.token ?? "").trim();
  if (!rawToken || rawToken.length < 16 || rawToken.length > 160 || !/^[A-Za-z0-9_-]+$/.test(rawToken)) {
    return jsonResponse(
      { error: "invalid_token", message: "This compensation link is invalid or malformed." },
      400,
      undefined,
      req,
    );
  }

  const tokenHash = await sha256Hex(rawToken);
  const { data, error } = await admin.rpc("claim_compensation", {
    p_user_id: auth.userId,
    p_user_email: auth.user.email ?? "",
    p_token_hash: tokenHash,
  });

  if (error) {
    return jsonResponse(
      { error: "claim_failed", message: error.message || "Could not process compensation claim." },
      500,
      undefined,
      req,
    );
  }

  const result = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  if (result.status !== "ok") {
    const code = String(result.error ?? "claim_failed");
    const status =
      code === "not_found" ? 404
        : code === "wrong_account" ? 403
        : code === "already_claimed" ? 409
        : code === "expired" ? 410
        : 400;
    return jsonResponse(
      {
        error: code,
        message: String(result.message ?? "Could not claim this compensation."),
        ...(result.claimed_at ? { claimed_at: result.claimed_at } : {}),
        ...(result.expires_at ? { expires_at: result.expires_at } : {}),
        ...(result.coins_granted !== undefined ? { coins_granted: result.coins_granted } : {}),
        ...(result.tokens_granted !== undefined ? { tokens_granted: result.tokens_granted } : {}),
        ...(result.pass_days_granted !== undefined ? { pass_days_granted: result.pass_days_granted } : {}),
        ...(result.pass_tier ? { pass_tier: result.pass_tier } : {}),
      },
      status,
      undefined,
      req,
    );
  }

  return jsonResponse(
    {
      ok: true,
      ...result,
    },
    200,
    undefined,
    req,
  );
});
