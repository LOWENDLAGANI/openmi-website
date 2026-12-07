// Shared user authentication, ban, email-verification, and paid pass tier guard
// for Openmi Builder Supabase Edge Functions (compatible with openmi-cli).

import type { SupabaseClient, User } from "https://esm.sh/@supabase/supabase-js@2";

export const EMAIL_VERIFY_CUTOFF_MS = Date.parse("2026-12-02T00:00:00Z");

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
  const { data: synced } = await admin.rpc("sync_user_daily_credits", { p_user_id: userId });
  const row = Array.isArray(synced) ? synced[0] : synced;

  let paidUntil: string | null = row?.paid_until ?? null;
  let ultraUntil: string | null = row?.ultra_until ?? null;
  let quotaWallet = Number(row?.quota_wallet ?? 0);
  let passRemaining = Math.max(
    0,
    Number(row?.daily_quota_limit ?? 0) - Number(row?.daily_quota_used ?? 0),
  );

  if (!row) {
    const { data: creditRow } = await admin
      .from("user_credits")
      .select("paid_until, ultra_until, quota_wallet, daily_quota_limit, daily_quota_used")
      .eq("user_id", userId)
      .maybeSingle();
    if (creditRow) {
      paidUntil = creditRow.paid_until ?? null;
      ultraUntil = creditRow.ultra_until ?? null;
      quotaWallet = Number(creditRow.quota_wallet ?? 0);
      passRemaining = Math.max(
        0,
        Number(creditRow.daily_quota_limit ?? 0) - Number(creditRow.daily_quota_used ?? 0),
      );
    }
  }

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
    quotaRemaining: passRemaining + Math.max(0, quotaWallet),
  };
}
