// Shared user authentication, ban, email-verification, and paid pass tier guard
// for Openmi Website Supabase Edge Functions (compatible with openmi-cli).

import type { SupabaseClient, User } from "https://esm.sh/@supabase/supabase-js@2";

export const EMAIL_VERIFY_CUTOFF_MS = Date.parse("2026-12-02T00:00:00Z");
const DEFAULT_FREE_STARTER_QUOTA = 2_000_000;

export type AuthCheckResult =
  | { ok: true; user: User; userId: string }
  | { ok: false; status: number; error: string; message: string };

export async function verifyAuthenticatedUser(
  admin: SupabaseClient,
  req: Request,
): Promise<AuthCheckResult> {
  const authHeader = req.headers.get("Authorization") ?? "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!bearer) {
    return { ok: false, status: 401, error: "unauthorized", message: "Missing bearer token" };
  }

  const { data: userData, error: userErr } = await admin.auth.getUser(bearer);
  if (userErr || !userData?.user) {
    return { ok: false, status: 401, error: "unauthorized", message: "Invalid or expired token" };
  }

  const user = userData.user;
  const bannedUntil = (user as { banned_until?: string | null }).banned_until;
  if (bannedUntil && Date.parse(bannedUntil) > Date.now()) {
    return {
      ok: false,
      status: 403,
      error: "account_banned",
      message: "This account has been suspended by an administrator.",
    };
  }

  const createdAtMs = user.created_at ? Date.parse(user.created_at) : 0;
  const authProvider = String(user.app_metadata?.provider ?? "email");
  if (
    authProvider === "email" &&
    Number.isFinite(createdAtMs) &&
    createdAtMs >= EMAIL_VERIFY_CUTOFF_MS &&
    !user.email_confirmed_at
  ) {
    return {
      ok: false,
      status: 403,
      error: "email_not_verified",
      message: "Please confirm your email address to activate your Openmi account.",
    };
  }

  return { ok: true, user, userId: user.id };
}

export interface UserTierStatus {
  tier: "free" | "paid" | "ultra";
  isPaid: boolean;
  isUltra: boolean;
  paidUntil: string | null;
  ultraUntil: string | null;
  maxPublishedSites: number;
  quotaRemaining: number;
}

export async function getUserTierStatus(
  admin: SupabaseClient,
  userId: string,
): Promise<UserTierStatus> {
  // Sync daily / starter credits using the existing openmi-cli RPC if available
  const { data: synced, error: syncErr } = await admin.rpc("sync_user_daily_credits", {
    p_user_id: userId,
  });
  const syncedRow = Array.isArray(synced) ? synced[0] : synced;
  let row: Record<string, unknown> | null =
    !syncErr && syncedRow && typeof syncedRow === "object"
      ? (syncedRow as Record<string, unknown>)
      : null;

  if (!row) {
    const { data: creditRow } = await admin
      .from("user_credits")
      .select(
        "paid_until, ultra_until, has_paid, quota_wallet, pass_quota_remaining, pass_quota_total, daily_quota_used",
      )
      .eq("user_id", userId)
      .maybeSingle();
    if (creditRow) {
      row = creditRow as Record<string, unknown>;
    }
  }

  if (!row) {
    const { data: settingsRow } = await admin
      .from("app_settings")
      .select("free_starter_quota")
      .eq("id", 1)
      .maybeSingle();
    const starterQuota = Math.max(
      0,
      typeof settingsRow?.free_starter_quota === "number"
        ? settingsRow.free_starter_quota
        : DEFAULT_FREE_STARTER_QUOTA,
    );

    await admin.from("user_credits").upsert(
      {
        user_id: userId,
        plan: "free",
        quota_wallet: starterQuota,
        starter_quota_granted: true,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id", ignoreDuplicates: true },
    );

    const { data: refetched } = await admin
      .from("user_credits")
      .select(
        "paid_until, ultra_until, has_paid, quota_wallet, pass_quota_remaining, pass_quota_total, daily_quota_used",
      )
      .eq("user_id", userId)
      .maybeSingle();

    row = (refetched as Record<string, unknown> | null) ?? {
      paid_until: null,
      ultra_until: null,
      quota_wallet: starterQuota,
      pass_quota_remaining: 0,
    };
  }

  const paidUntil = (row.paid_until as string | null | undefined) ?? null;
  const ultraUntil = (row.ultra_until as string | null | undefined) ?? null;
  const quotaWallet = Number(row.quota_wallet ?? 0);
  const hasPassRemainingField =
    row.pass_quota_remaining !== undefined && row.pass_quota_remaining !== null;
  const passRemaining = hasPassRemainingField
    ? Math.max(0, Number(row.pass_quota_remaining ?? 0))
    : Math.max(0, Number(row.daily_quota_limit ?? 0) - Number(row.daily_quota_used ?? 0));

  const now = Date.now();
  const isUltra = Boolean(ultraUntil && Date.parse(ultraUntil) > now);
  const isPaid = isUltra || Boolean(paidUntil && Date.parse(paidUntil) > now);
  const tier: "free" | "paid" | "ultra" = isUltra ? "ultra" : isPaid ? "paid" : "free";
  const maxPublishedSites = isUltra ? 100 : isPaid ? 25 : 3;

  return {
    tier,
    isPaid,
    isUltra,
    paidUntil,
    ultraUntil,
    maxPublishedSites,
    quotaRemaining: (isPaid ? passRemaining : 0) + Math.max(0, quotaWallet),
  };
}
