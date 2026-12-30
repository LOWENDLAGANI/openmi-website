// Authenticated User Dashboard API for Openmi API Keys & Credits.
// - GET: returns credit balance, API keys, usage logs, SociaBuzz payment_link, and top-up requests.
// - POST: supports create_key, rename_key, revoke_key, delete_key, and create_topup_request.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { verifyAuthenticatedUser } from "../_shared/auth.ts";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { generateProxyApiKey } from "../_shared/proxy_crypto.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ACTIVE_KEYS_PER_USER = 25;
const DEFAULT_PAYMENT_LINK = "https://sociabuzz.com/minetallestmc/tribe";
const REF_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateTopupReferenceCode(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let code = "";
  for (let i = 0; i < bytes.length; i++) {
    code += REF_ALPHABET[bytes[i] % REF_ALPHABET.length];
  }
  return `API-${code}`;
}

async function sendNewPaymentCodeEmail(params: {
  referenceCode: string;
  email: string;
  userId: string;
  sociabuzzName: string;
  amountUsd: number | null;
  paidCurrency: string;
  paidAmount: number | null;
  createdAt: string;
}): Promise<boolean> {
  const apiKey = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
  const recipient = (
    Deno.env.get("API_PAYMENT_NOTIFY_EMAIL") ??
    Deno.env.get("ERROR_REPORT_EMAIL") ??
    ""
  ).trim();
  if (!apiKey || !recipient) return false;

  const from = (Deno.env.get("ERROR_REPORT_FROM_EMAIL") ?? "Openmi <hello@openmi.space>")
    .replace(/[\r\n]/g, "")
    .trim();

  const amountLines: string[] = [];
  if (params.amountUsd !== null) {
    amountLines.push(`Requested Credit: $${params.amountUsd.toFixed(2)} USD`);
  }
  if (params.paidAmount !== null && params.paidCurrency && params.paidCurrency !== "ANY") {
    amountLines.push(`Expected Local Payment: ${params.paidCurrency} ${params.paidAmount.toFixed(2)}`);
  }

  const text = [
    "A user generated a new API payment code on Openmi.",
    "",
    `Payment Code: ${params.referenceCode}`,
    `User Email: ${params.email}`,
    `User ID: ${params.userId}`,
    `SociaBuzz Name: ${params.sociabuzzName || "Not provided"}`,
    ...amountLines,
    `Created: ${params.createdAt}`,
    "",
    "Next step:",
    "1. Match this code in your SociaBuzz messages.",
    "2. Open the Openmi Admin Panel -> API Keys & Credits -> API Payment Codes.",
    "3. Search the code, verify the USD amount, and click Add Balance.",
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
        subject: `[Openmi] New API Payment Code: ${params.referenceCode} (${params.email})`,
        text,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      console.error("[proxy-dashboard] Payment code email rejected:", response.status);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[proxy-dashboard] Payment code email failed:", err);
    return false;
  }
}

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

  const getPaymentLink = async (): Promise<string> => {
    try {
      const { data } = await admin
        .from("app_settings")
        .select("payment_link")
        .limit(1)
        .maybeSingle();
      const link = typeof data?.payment_link === "string" ? data.payment_link.trim() : "";
      return link || DEFAULT_PAYMENT_LINK;
    } catch {
      return DEFAULT_PAYMENT_LINK;
    }
  };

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
      const [keysRes, logsRes, topupsRes, paymentLink] = await Promise.all([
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
        admin
          .from("proxy_topup_requests")
          .select("id, reference_code, amount_usd, paid_currency, paid_amount, sociabuzz_name, status, admin_note, created_at, reviewed_at")
          .eq("user_id", userId)
          .order("created_at", { ascending: false })
          .limit(20),
        getPaymentLink(),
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
          payment_link: paymentLink,
          api_keys: apiKeys,
          topup_requests: (topupsRes.data ?? []).map((r) => ({
            id: r.id,
            reference_code: r.reference_code,
            amount_usd: r.amount_usd !== null && r.amount_usd !== undefined ? Number(r.amount_usd) : null,
            paid_currency: r.paid_currency || "ANY",
            paid_amount: r.paid_amount !== null && r.paid_amount !== undefined ? Number(r.paid_amount) : null,
            sociabuzz_name: r.sociabuzz_name || "",
            status: r.status || "pending",
            admin_note: r.admin_note || "",
            created_at: r.created_at,
            reviewed_at: r.reviewed_at ?? null,
          })),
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
      const message = err instanceof Error ? err.message : "Failed to load API Keys account.";
      return jsonResponse({ error: "load_failed", message }, 500, undefined, req);
    }
  }

  if (req.method === "POST") {
    try {
      const profile = await ensureUserRow();
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const action = String(body.action ?? "create_key").trim();

      if (action === "create_topup_request") {
        const sociabuzzName = String(body.sociabuzz_name ?? "").trim().slice(0, 120);
        let amountUsd: number | null = null;
        if (body.amount_usd !== undefined && body.amount_usd !== null && body.amount_usd !== "") {
          const parsedUsd = Number(body.amount_usd);
          if (!Number.isFinite(parsedUsd) || parsedUsd < 1 || parsedUsd > 10000) {
            return jsonResponse(
              { error: "invalid_amount", message: "Top-up amount must be between $1.00 and $10,000 USD." },
              400,
              undefined,
              req,
            );
          }
          amountUsd = Math.round(parsedUsd * 100) / 100;
        }
        const rawCurrency = String(body.paid_currency ?? "").trim().toUpperCase();
        const paidCurrency = /^[A-Z]{3}$/.test(rawCurrency) ? rawCurrency : "ANY";
        let paidAmount: number | null = null;
        if (body.paid_amount !== undefined && body.paid_amount !== null && body.paid_amount !== "") {
          const parsedLocal = Number(body.paid_amount);
          if (Number.isFinite(parsedLocal) && parsedLocal > 0 && parsedLocal <= 1_000_000_000) {
            paidAmount = Math.round(parsedLocal * 100) / 100;
          }
        }

        const referenceCode = generateTopupReferenceCode();
        const { data: createdReq, error: reqErr } = await admin
          .from("proxy_topup_requests")
          .insert({
            user_id: userId,
            email: profile.email,
            reference_code: referenceCode,
            amount_usd: amountUsd,
            paid_currency: paidCurrency,
            paid_amount: paidAmount,
            sociabuzz_name: sociabuzzName,
            status: "pending",
          })
          .select("id, reference_code, amount_usd, paid_currency, paid_amount, sociabuzz_name, status, created_at")
          .single();

        if (reqErr) throw reqErr;
        const [paymentLink, emailSent] = await Promise.all([
          getPaymentLink(),
          sendNewPaymentCodeEmail({
            referenceCode: createdReq.reference_code,
            email: profile.email,
            userId,
            sociabuzzName,
            amountUsd,
            paidCurrency,
            paidAmount,
            createdAt: createdReq.created_at ?? new Date().toISOString(),
          }),
        ]);
        return jsonResponse(
          {
            ok: true,
            payment_link: paymentLink,
            email_notified: emailSent,
            request: {
              ...createdReq,
              amount_usd: createdReq.amount_usd !== null && createdReq.amount_usd !== undefined ? Number(createdReq.amount_usd) : null,
              paid_amount: createdReq.paid_amount !== null && createdReq.paid_amount !== undefined ? Number(createdReq.paid_amount) : null,
            },
          },
          200,
          undefined,
          req,
        );
      }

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

      // Default: create_key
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
      const message = err instanceof Error ? err.message : "Failed to process request.";
      return jsonResponse({ error: "action_failed", message }, 500, undefined, req);
    }
  }

  return jsonResponse({ error: "method_not_allowed", message: "Use GET or POST." }, 405, undefined, req);
});
