// Authenticated User Dashboard API for the Straitly.ai Credit Proxy.
// - GET: returns user's proxy credit balance, API key prefix, and recent usage_logs.
// - POST: generates or regenerates a `opm_live_...` API key (returns raw key ONCE, stores only SHA-256 hash + prefix).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { verifyAuthenticatedUser } from "../_shared/auth.ts";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { generateProxyApiKey } from "../_shared/proxy_crypto.ts";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return optionsResponse(req);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "server_error", message: "Supabase configuration missing." }, 500, undefined, req);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const auth = await verifyAuthenticatedUser(admin, req);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error, message: auth.message }, auth.status, undefined, req);
  }

  const userId = auth.userId;
  const userEmail = (auth.user.email ?? "").trim().toLowerCase();

  // Ensure the signed-in user has a `public.users` row
  const ensureUserRow = async () => {
    const { data: existing, error: selectErr } = await admin
      .from("users")
      .select("id, email, api_key_prefix, credits_remaining, created_at")
      .eq("id", userId)
      .maybeSingle();

    if (selectErr) throw selectErr;
    if (existing) return existing;

    const { data: inserted, error: insertErr } = await admin
      .from("users")
      .upsert(
        {
          id: userId,
          email: userEmail || `${userId}@openmi.local`,
          credits_remaining: 0,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "id" },
      )
      .select("id, email, api_key_prefix, credits_remaining, created_at")
      .single();

    if (insertErr) throw insertErr;
    return inserted;
  };

  if (req.method === "GET") {
    try {
      const profile = await ensureUserRow();
      const { data: logs, error: logsErr } = await admin
        .from("usage_logs")
        .select("id, model, prompt_tokens, completion_tokens, cost_deducted, created_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(50);

      if (logsErr) throw logsErr;

      return jsonResponse(
        {
          email: profile.email,
          credits_remaining: Number(profile.credits_remaining ?? 0),
          api_key_prefix: profile.api_key_prefix ?? null,
          created_at: profile.created_at,
          usage_logs: (logs ?? []).map((row) => ({
            id: row.id,
            model: row.model,
            prompt_tokens: Number(row.prompt_tokens ?? 0),
            completion_tokens: Number(row.completion_tokens ?? 0),
            cost_deducted: Number(row.cost_deducted ?? 0),
            created_at: row.created_at,
          })),
        },
        200,
        undefined,
        req,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to load API proxy account.";
      return jsonResponse({ error: "load_failed", message }, 500, undefined, req);
    }
  }

  if (req.method === "POST") {
    try {
      await ensureUserRow();
      const { rawKey, keyHash, keyPrefix } = await generateProxyApiKey();

      const { data: updated, error: updateErr } = await admin
        .from("users")
        .update({
          api_key_hash: keyHash,
          api_key_prefix: keyPrefix,
          updated_at: new Date().toISOString(),
        })
        .eq("id", userId)
        .select("api_key_prefix, credits_remaining")
        .single();

      if (updateErr) throw updateErr;

      return jsonResponse(
        {
          ok: true,
          api_key: rawKey,
          api_key_prefix: updated.api_key_prefix,
          credits_remaining: Number(updated.credits_remaining ?? 0),
        },
        200,
        undefined,
        req,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to generate API key.";
      return jsonResponse({ error: "key_generation_failed", message }, 500, undefined, req);
    }
  }

  return jsonResponse({ error: "method_not_allowed", message: "Use GET or POST." }, 405, undefined, req);
});
