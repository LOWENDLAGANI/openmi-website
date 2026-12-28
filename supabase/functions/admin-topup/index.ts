// Admin Manual Credit Top-Up Edge Function (`/api/admin/topup` via Vercel rewrite).
// Protected by `ADMIN_SECRET` via `x-admin-secret` or `Authorization: Bearer <ADMIN_SECRET>` header.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { timingSafeEqual } from "../_shared/proxy_crypto.ts";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-admin-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...CORS_HEADERS,
    },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== "POST") {
    return json({ error: "method_not_allowed", message: "Use POST." }, 405);
  }

  const adminSecret = (Deno.env.get("ADMIN_SECRET") ?? "").trim();
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

  if (!adminSecret) {
    return json({ error: "server_not_configured", message: "ADMIN_SECRET is not set." }, 503);
  }
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ error: "server_not_configured", message: "Supabase credentials missing." }, 500);
  }

  const headerSecret = (req.headers.get("x-admin-secret") ?? "").trim();
  const authHeader = req.headers.get("Authorization") ?? "";
  const bearerSecret = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const providedSecret = headerSecret || bearerSecret;

  if (!providedSecret || !timingSafeEqual(providedSecret, adminSecret)) {
    return json({ error: "unauthorized", message: "Invalid or missing admin secret." }, 401);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new Error("Invalid JSON");
    }
  } catch {
    return json({ error: "invalid_json", message: "Request body must be a JSON object." }, 400);
  }

  const userId = typeof body.user_id === "string" && body.user_id.trim() ? body.user_id.trim() : null;
  const email = typeof body.email === "string" && body.email.trim() ? body.email.trim().toLowerCase() : null;
  const amount = Number(body.amount);

  if (!userId && !email) {
    return json({ error: "missing_target", message: "Provide either email or user_id." }, 400);
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return json({ error: "invalid_amount", message: "amount must be a positive number." }, 400);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data, error } = await admin.rpc("topup_proxy_credits", {
    p_user_id: userId,
    p_email: email,
    p_amount: amount,
  });

  if (error) {
    const status = /not found/i.test(error.message) ? 404 : 400;
    return json({ error: "topup_failed", message: error.message }, status);
  }

  const row = Array.isArray(data) ? data[0] : data;
  return json({
    ok: true,
    user_id: row?.user_id ?? userId,
    email: row?.email ?? email,
    amount_added: amount,
    credits_remaining: Number(row?.credits_remaining ?? amount),
  });
});
