// Supabase Edge Function: account-delete
// Self-service account deletion endpoint for authenticated Openmi users.
//
// POST /functions/v1/account-delete
//   Headers: Authorization: Bearer <user_jwt>
//   Body:    { "confirm": "DELETE" }
//
// Purges user-owned Storage objects (receipts & published-sites) and email-keyed
// records (windows_waitlist & cli_sponsors) best-effort, then permanently deletes
// the user from Supabase Auth (triggering Postgres ON DELETE CASCADE).

import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { verifyAuthenticatedUser } from "../_shared/auth.ts";
import { checkRateLimit } from "../_shared/rate_limit.ts";
import {
  canonicalizeEmail,
  extractPrimaryOAuthIdentity,
  sha256Hex,
} from "../_shared/anti_abuse.ts";

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

async function listBucketPrefixPaths(
  admin: SupabaseClient,
  bucket: string,
  prefix: string,
  depth = 0,
): Promise<string[]> {
  if (depth > 5) return [];
  const { data, error } = await admin.storage.from(bucket).list(prefix, { limit: 1000 });
  if (error || !Array.isArray(data) || data.length === 0) return [];

  const filePaths: string[] = [];
  for (const entry of data) {
    const name = String(entry?.name ?? "").trim();
    if (!name) continue;
    const fullPath = `${prefix}/${name}`;
    if (entry.id === null) {
      const nested = await listBucketPrefixPaths(admin, bucket, fullPath, depth + 1);
      filePaths.push(...nested);
    } else {
      filePaths.push(fullPath);
    }
  }
  return filePaths;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return optionsResponse(req);
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed", message: "Only POST is allowed." }, 405, undefined, req);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceKey) {
    return jsonResponse({ error: "server_misconfigured", message: "Missing Supabase credentials." }, 500, undefined, req);
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const auth = await verifyAuthenticatedUser(admin, req);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error, message: auth.message }, auth.status, undefined, req);
  }

  const rl = await checkRateLimit("account_delete", auth.userId, 5, 3600);
  if (!rl.allowed) {
    return jsonResponse(
      { error: "rate_limited", message: "Too many deletion attempts. Please wait and try again." },
      429,
      undefined,
      req,
    );
  }

  let body: { confirm?: unknown };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "invalid_json", message: "Invalid JSON body." }, 400, undefined, req);
  }

  if (String(body?.confirm ?? "").trim() !== "DELETE") {
    return jsonResponse(
      { error: "confirmation_required", message: 'Send { "confirm": "DELETE" } to permanently delete your account.' },
      400,
      undefined,
      req,
    );
  }

  const userId = auth.userId;
  const normalizedEmail = String(auth.user.email ?? "").trim().toLowerCase();

  // 1. Best-effort purge of receipts Storage objects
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

  // 2. Best-effort purge of published-sites Storage objects (${slug}/*)
  try {
    const { data: sites } = await admin
      .from("published_sites")
      .select("slug")
      .eq("user_id", userId);
    const slugs = (sites ?? [])
      .map((s) => String((s as { slug?: string }).slug ?? "").trim())
      .filter(Boolean);
    for (const slug of slugs) {
      const sitePaths = await listBucketPrefixPaths(admin, "published-sites", slug);
      if (sitePaths.length > 0) {
        await admin.storage.from("published-sites").remove(sitePaths);
      }
    }
  } catch {
    // non-fatal; continue deletion
  }

  // 3. Best-effort deletion of email-keyed waitlist & sponsor rows
  if (normalizedEmail) {
    try {
      await admin
        .from("windows_waitlist")
        .delete()
        .eq("email_normalized", normalizedEmail);
    } catch {
      // non-fatal; continue deletion
    }

    try {
      await admin
        .from("cli_sponsors")
        .delete()
        .ilike("contact_email", escapeLikePattern(normalizedEmail));
    } catch {
      // non-fatal; continue deletion
    }
  }

  // 3b. Preserve hashed starter-quota tombstone if this user already claimed free starter tokens
  //     so deleting and re-registering with the same email or OAuth account cannot re-claim.
  if (normalizedEmail) {
    try {
      const { data: creditRow } = await admin
        .from("user_credits")
        .select("starter_quota_granted")
        .eq("user_id", userId)
        .maybeSingle();
      if (creditRow?.starter_quota_granted) {
        const emailHash = await sha256Hex(canonicalizeEmail(normalizedEmail));
        const oauthIdentity = extractPrimaryOAuthIdentity(auth.user);
        const oauthHash = oauthIdentity ? await sha256Hex(oauthIdentity) : null;
        await admin
          .from("starter_quota_claims")
          .insert({
            user_id: null,
            email_hash: emailHash,
            oauth_identity_hash: oauthHash,
            platform: "web",
            granted_units: 0,
            status: "granted",
            denial_reason: null,
          });
      }
    } catch {
      // Unique index conflict means tombstone already exists; non-fatal.
    }
  }

  // 4. Delete Supabase Auth user (cascades linked Postgres rows; starter_quota_claims survives via ON DELETE SET NULL)
  const { error: deleteErr } = await admin.auth.admin.deleteUser(userId);
  if (deleteErr) {
    return jsonResponse(
      { error: "delete_failed", message: deleteErr.message || "Failed to delete account." },
      500,
      undefined,
      req,
    );
  }

  return jsonResponse({ ok: true, deleted: true, user_id: userId }, 200, undefined, req);
});
