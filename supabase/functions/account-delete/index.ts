// Supabase Edge Function: account-delete
// Self-service account deletion endpoint for authenticated Openmi users.
//
// POST /functions/v1/account-delete
//   Headers: Authorization: Bearer <user_jwt>
//   Body:    { "confirm": "DELETE" }
//
// Purges user-owned Storage objects (published-sites, receipts) best-effort,
// revokes any Composio connected accounts best-effort, and permanently deletes
// the user from Supabase Auth (triggering Postgres ON DELETE CASCADE).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { verifyAuthenticatedUser } from "../_shared/auth.ts";
import { checkRateLimit } from "../_shared/rate_limit.ts";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return optionsResponse(req);
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed", message: "Only POST is allowed." }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceKey) {
    return jsonResponse({ error: "server_misconfigured", message: "Missing Supabase credentials." }, 500);
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const auth = await verifyAuthenticatedUser(admin, req);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error, message: auth.message }, auth.status);
  }

  const rl = await checkRateLimit("account_delete", auth.userId, 5, 3600);
  if (!rl.allowed) {
    return jsonResponse(
      { error: "rate_limited", message: "Too many deletion attempts. Please wait and try again." },
      429,
    );
  }

  let body: { confirm?: unknown };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "invalid_json", message: "Invalid JSON body." }, 400);
  }

  if (String(body?.confirm ?? "").trim() !== "DELETE") {
    return jsonResponse(
      { error: "confirmation_required", message: 'Send { "confirm": "DELETE" } to permanently delete your account.' },
      400,
    );
  }

  const userId = auth.userId;

  // 1. Best-effort purge of published-sites Storage objects
  try {
    const { data: sites } = await admin
      .from("published_sites")
      .select("storage_path")
      .eq("user_id", userId);
    const paths = (sites ?? [])
      .map((s) => String((s as { storage_path?: string }).storage_path ?? "").trim())
      .filter(Boolean);
    if (paths.length > 0) {
      await admin.storage.from("published-sites").remove(paths);
    }
  } catch {
    // non-fatal; continue deletion
  }

  // 2. Best-effort purge of receipts Storage objects
  try {
    const { data: receipts } = await admin
      .from("payment_requests")
      .select("receipt_path")
      .eq("user_id", userId);
    const paths = (receipts ?? [])
      .map((r) => String((r as { receipt_path?: string }).receipt_path ?? "").trim())
      .filter(Boolean);
    if (paths.length > 0) {
      await admin.storage.from("receipts").remove(paths);
    }
  } catch {
    // non-fatal; continue deletion
  }

  // 3. Delete Supabase Auth user (cascades builder & linked Postgres rows)
  const { error: deleteErr } = await admin.auth.admin.deleteUser(userId);
  if (deleteErr) {
    return jsonResponse(
      { error: "delete_failed", message: deleteErr.message || "Failed to delete account." },
      500,
    );
  }

  return jsonResponse({ ok: true, deleted: true, user_id: userId }, 200);
});
