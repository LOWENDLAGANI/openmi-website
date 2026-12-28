// Authenticated User Dashboard API for the Openmi API Proxy.
// - GET: returns user's proxy credit balance, all API keys (named, expiring, revocable), and detailed usage_logs.
// - POST: supports create_key, rename_key, revoke_key, delete_key (returns raw key ONCE on create).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { verifyAuthenticatedUser } from "../_shared/auth.ts";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { generateProxyApiKey } from "../_shared/proxy_crypto.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ACTIVE_KEYS_PER_USER = 25;

function parseExpiration(body: Record<string, unknown>): string | null {
  const rawExpiresAt = typeof body.expires_at === "string" ? body.expires_at.trim() : "";
  if (rawExpiresAt) {
    const ms = Date.parse(rawExpiresAt);
    if (!Number.isFinite(ms) || ms <= Date.now()) {
      throw new Error("Expiration date must be in the future.");
    }
    return new Date(ms).toISOString();
  }
  const days = body.expires_in_days;
  if (days !== null && days !== undefined && days !== "" && days !== "never") {
    const n = Number(days);
    if (!Number.isFinite(n) || n <= 0 || n > 3650) {
      throw new Error("Expiration days must be between 1 and 3650.");
    }
    return new Date(Date.now() + n * 24 * 60 * 60 * 1000).toISOString();
  }
  return null;
}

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
      const [keysRes, logsRes] = await Promise.all([
        admin
          .from("proxy_api_keys")
          .select("id, name, key_prefix, expires_at, revoked_at, last_used_at, request_count, total_cost, created_at")
          .eq("user_id", userId)
          .order("created_at", { ascending: false }),
        admin
          .from("usage_logs")
          .select("id, api_key_id, api_key_name, api_key_prefix, model, prompt_tokens, completion_tokens, total_tokens, cost_deducted, status_code, is_stream, latency_ms, created_at")
          .eq("user_id", userId)
          .order("created_at", { ascending: false })
          .limit(100),
      ]);

      if (keysRes.error) throw keysRes.error;
      if (logsRes.error) throw logsRes.error;

      const nowMs = Date.now();
      const apiKeys = (keysRes.data ?? []).map((k) => {
        const isRevoked = Boolean(k.revoked_at);
        const isExpired = Boolean(k.expires_at && Date.parse(k.expires_at) <= nowMs);
        const status = isRevoked ? "revoked" : isExpired ? "expired" : "active";
        return {
          id: k.id,
          name: k.name || "Untitled Key",
          key_prefix: k.key_prefix,
          status,
          expires_at: k.expires_at ?? null,
          revoked_at: k.revoked_at ?? null,
          last_used_at: k.last_used_at ?? null,
          request_count: Number(k.request_count ?? 0),
          total_cost: Number(k.total_cost ?? 0),
          created_at: k.created_at,
        };
      });

      const activeKey = apiKeys.find((k) => k.status === "active") ?? null;

      return jsonResponse(
        {
          email: profile.email,
          credits_remaining: Number(profile.credits_remaining ?? 0),
          api_key_prefix: activeKey?.key_prefix ?? profile.api_key_prefix ?? null,
          created_at: profile.created_at,
          api_keys: apiKeys,
          usage_logs: (logsRes.data ?? []).map((row) => ({
            id: row.id,
            api_key_id: row.api_key_id ?? null,
            api_key_name: row.api_key_name ?? null,
            api_key_prefix: row.api_key_prefix ?? null,
            model: row.model,
            prompt_tokens: Number(row.prompt_tokens ?? 0),
            completion_tokens: Number(row.completion_tokens ?? 0),
            total_tokens: Number(row.total_tokens ?? (Number(row.prompt_tokens ?? 0) + Number(row.completion_tokens ?? 0))),
            cost_deducted: Number(row.cost_deducted ?? 0),
            status_code: Number(row.status_code ?? 200),
            is_stream: Boolean(row.is_stream),
            latency_ms: Number(row.latency_ms ?? 0),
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
      const profile = await ensureUserRow();
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const action = String(body.action ?? "create_key").trim();

      if (action === "rename_key") {
        const keyId = String(body.key_id ?? "").trim();
        const name = String(body.name ?? "").trim().slice(0, 80);
        if (!UUID_RE.test(keyId)) {
          return jsonResponse({ error: "invalid_key_id", message: "Valid key_id is required." }, 400, undefined, req);
        }
        if (!name) {
          return jsonResponse({ error: "invalid_name", message: "Key name cannot be empty." }, 400, undefined, req);
        }
        const { error: updateErr } = await admin
          .from("proxy_api_keys")
          .update({ name })
          .eq("id", keyId)
          .eq("user_id", userId);
        if (updateErr) throw updateErr;
        return jsonResponse({ ok: true, key_id: keyId, name }, 200, undefined, req);
      }

      if (action === "revoke_key") {
        const keyId = String(body.key_id ?? "").trim();
        if (!UUID_RE.test(keyId)) {
          return jsonResponse({ error: "invalid_key_id", message: "Valid key_id is required." }, 400, undefined, req);
        }
        const { error: revokeErr } = await admin
          .from("proxy_api_keys")
          .update({ revoked_at: new Date().toISOString() })
          .eq("id", keyId)
          .eq("user_id", userId);
        if (revokeErr) throw revokeErr;
        return jsonResponse({ ok: true, key_id: keyId, revoked: true }, 200, undefined, req);
      }

      if (action === "delete_key") {
        const keyId = String(body.key_id ?? "").trim();
        if (!UUID_RE.test(keyId)) {
          return jsonResponse({ error: "invalid_key_id", message: "Valid key_id is required." }, 400, undefined, req);
        }
        const { error: delErr } = await admin
          .from("proxy_api_keys")
          .delete()
          .eq("id", keyId)
          .eq("user_id", userId);
        if (delErr) throw delErr;
        return jsonResponse({ ok: true, key_id: keyId, deleted: true }, 200, undefined, req);
      }

      // Default: create_key (or legacy rotate_key)
      const name = String(body.name ?? "").trim().slice(0, 80) || "API Key";
      let expiresAt: string | null = null;
      try {
        expiresAt = parseExpiration(body);
      } catch (expErr) {
        return jsonResponse(
          { error: "invalid_expiration", message: expErr instanceof Error ? expErr.message : "Invalid expiration." },
          400,
          undefined,
          req,
        );
      }

      const { count } = await admin
        .from("proxy_api_keys")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId)
        .is("revoked_at", null);

      if ((count ?? 0) >= MAX_ACTIVE_KEYS_PER_USER) {
        return jsonResponse(
          { error: "key_limit_reached", message: `You can have at most ${MAX_ACTIVE_KEYS_PER_USER} active API keys. Revoke or delete an old key first.` },
          400,
          undefined,
          req,
        );
      }

      const { rawKey, keyHash, keyPrefix } = await generateProxyApiKey();

      const { data: created, error: insertErr } = await admin
        .from("proxy_api_keys")
        .insert({
          user_id: userId,
          name,
          key_hash: keyHash,
          key_prefix: keyPrefix,
          expires_at: expiresAt,
        })
        .select("id, name, key_prefix, expires_at, revoked_at, last_used_at, request_count, total_cost, created_at")
        .single();

      if (insertErr) throw insertErr;

      // Keep summary prefix on public.users updated
      await admin
        .from("users")
        .update({ api_key_prefix: keyPrefix, updated_at: new Date().toISOString() })
        .eq("id", userId);

      return jsonResponse(
        {
          ok: true,
          api_key: rawKey,
          api_key_prefix: keyPrefix,
          credits_remaining: Number(profile.credits_remaining ?? 0),
          key: {
            ...created,
            status: "active",
            request_count: Number(created.request_count ?? 0),
            total_cost: Number(created.total_cost ?? 0),
          },
        },
        200,
        undefined,
        req,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to update API keys.";
      return jsonResponse({ error: "key_action_failed", message }, 500, undefined, req);
    }
  }

  return jsonResponse({ error: "method_not_allowed", message: "Use GET or POST." }, 405, undefined, req);
});
