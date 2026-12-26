// Supabase Edge Function: discounts
// Returns the effective percentage discount for every checkout plan.
//
// - Anonymous requests (no Authorization header) receive the public "from" preview:
//   only global discounts, including global first-purchase-only discounts.
// - Authenticated requests (Bearer user JWT) receive the exact prices that user will pay:
//   global discounts plus user-specific discounts, with first-purchase-only rules applied.
//
// The response is computed server-side by public.get_checkout_pricing(), which is also
// used by create_or_get_payment_intent(), submit_payment_request(), and the paygate
// Edge Function so the displayed price and charged price always match.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";

const FALLBACK_BASE_MYR: Record<string, number> = {
  "pass-15": 14.99,
  "pass-30": 29.0,
  "ultra-30": 89.0,
  "wallet-topup": 1.0,
};

function fallbackPricing() {
  const plans: Record<string, unknown> = {};
  for (const [planId, base] of Object.entries(FALLBACK_BASE_MYR)) {
    plans[planId] = {
      plan_id: planId,
      base_myr: base,
      final_myr: base,
      percent: 0,
      discount_id: null,
      discount_name: null,
      is_global: null,
      is_user_specific: null,
      first_purchase_only: null,
      expires_at: null,
      preview: true,
    };
  }
  return { authenticated: false, first_purchase_eligible: null, plans };
}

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

  const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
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

  // Optional auth: an invalid/expired token simply falls back to the public preview.
  let userId: string | null = null;
  const authHeader = req.headers.get("Authorization") ?? "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (bearer) {
    try {
      const { data: userData, error: userErr } = await admin.auth.getUser(bearer);
      if (!userErr && userData?.user?.id) {
        userId = userData.user.id;
      }
    } catch {
      userId = null;
    }
  }

  try {
    const { data, error } = await admin.rpc("get_checkout_pricing", {
      p_user_id: userId,
    });
    if (error || !data || typeof data !== "object") {
      // The migration may not be applied yet. Returning base prices keeps the page working.
      console.error("[discounts] get_checkout_pricing failed:", error?.message ?? "empty result");
      return jsonResponse(
        { ...fallbackPricing(), authenticated: Boolean(userId), pricing_available: false },
        200,
        undefined,
        req,
      );
    }

    const pricing = data as Record<string, unknown>;
    return jsonResponse(
      {
        ...pricing,
        authenticated: Boolean(userId),
        pricing_available: true,
      },
      200,
      undefined,
      req,
    );
  } catch (err) {
    console.error("[discounts] unexpected error:", err);
    return jsonResponse(
      { ...fallbackPricing(), authenticated: Boolean(userId), pricing_available: false },
      200,
      undefined,
      req,
    );
  }
});
