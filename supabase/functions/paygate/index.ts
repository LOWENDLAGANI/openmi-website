// Supabase Edge Function: paygate
// PayGate.to card / Apple Pay / Google Pay checkout in USD that settles as USDC on Polygon.
//
// Routes
//   POST { action: "create_order", plan_id }   (Bearer user JWT)
//     -> creates a PayGate.to encrypted wallet and returns the hosted checkout URL.
//   POST { action: "status", order_id }        (Bearer user JWT)
//     -> re-checks payment-status.php so the buyer can poll without a callback.
//   GET  ?order=<uuid>&key=<callback_key>      (unauthenticated)
//     -> PayGate.to bot callback. Rejects callbacks that fail PayGate.to's RSA signature
//        check, and never trusts callback amounts: it always re-verifies through
//        payment-status.php before granting.
//
// Fulfillment itself is idempotent inside public.fulfill_paygate_order, which routes
// through review_payment_request.
//
// Required Supabase secrets:
//   PAYGATE_WALLET           0x USDC (Polygon) payout address
//   PAYGATE_API_DOMAIN       dedicated API endpoint, e.g. api-yourshop-xxxx.paygate.to
//   PAYGATE_CHECKOUT_DOMAIN  hosted checkout domain connected to your Cloudflare worker

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { verifyAuthenticatedUser } from "../_shared/auth.ts";
import { checkRateLimit } from "../_shared/rate_limit.ts";

const PLAN_PRICES_MYR: Record<string, number> = {
  "pass-15": 14.99,
  "pass-30": 29.00,
  "ultra-30": 89.00,
};

const CALLBACK_KEY_BYTES = 24;
const MIN_CARD_CHECKOUT_USD = 20;
const MIN_PAID_SHARE = 0.75;
const PAYGATE_TIMEOUT_MS = 8000;
// PayGate.to's dedicated endpoint currently rejects custom callback URLs with HTTP 400
// ("Bad request method!") and only accepts its documented example.com callbacks. We try the
// real callback first, then fall back to these placeholders so checkout can still start.
// Fulfillment never depends on the callback: the ipn_token returned by wallet.php is
// re-verified through payment-status.php by the client poll and sync_pending.
// Each placeholder yields a distinct receiving address; used ones are skipped.
const FALLBACK_CALLBACK_URLS = [
  "https://www.example.com/orders.php?number=8271468415326",
  "https://www.example.com/orders.php?number=8271468415327",
  "https://www.example.com/orders.php?number=8271468415329",
  "https://example.com/orders.php?number=8271468415326",
  "https://www.example.com/order?number=8271468415326",
  "https://www.example.com/myorder?invoice_id=75478385547922074",
  "https://www.example.com/myorder?invoice_id=75478385547922075",
  "https://example.com/myorder?invoice_id=75478385547922074",
  "https://www.example.com/order?number=82176413628089",
  "https://www.example.com/order?number=82173313628090",
  "https://www.example.com/order?number=82173314628191",
  "https://www.example.com/order?number=821764136280893435",
  "https://www.example.com/my-orders?invoice_id=66az546936a0540001z01b22078809",
  "https://www.example.com/order/?invoice=a3g8388g4h83jth8fddhdhdtgdthdtg48jjnjvjndv4888",
  "https://www.example.com/callback.php?order=194753847758384577&nonce=59urofnv73idd9tng93h",
  "https://www.example.com/orders.php?number=827746841326",
  "https://www.example.com/order",
  "https://example.com/order",
  "https://example.com/",
  "https://example.com",
  "https://www.example.com/",
];

// Published PayGate.to callback signing key (key id "v1").
// https://paygate.to/docs/paygate_callback_public.pem
const PAYGATE_CALLBACK_PUBLIC_KEY_V1 = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAsSTZxO5ze2B2QdkfYUuI
1KgBKcwuKfYq35ktaJFH0m3EfUQhn+6qgTsYHedF/49uFm6UP20tm3/mhwVfcTIa
vdfZhBtcQhyRAa4RDvHlrobZ0y/no99uPqOMLwOCgSRE6LPOpz2hOBM0/p1MX9UV
NiR7XuWDP+JPWEaI0agBK0hEzaEC1foyHv+QgjrM4Mt/1oXl0PDFbP5hVIg6rc7j
q8c4+cyC/iEPWraWnFipBDHA01svSkUoAB8WxlFDwaJ2dh5k1hRlYH2fbZOaGqIh
g1Vxb9qrSEEAZh/PxAtK7NkksvxyPa5eRQpCAyO7LJ2xKOuZ8iFJnI4+iJ76IHRR
TwIDAQAB
-----END PUBLIC KEY-----`;

const callbackKeyCache = new Map<string, string>([["v1", PAYGATE_CALLBACK_PUBLIC_KEY_V1]]);

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

// PayGate.to returns address_in and ipn_token already percent-encoded. Pass those through
// verbatim; only encode if a raw (unencoded) value is ever returned.
function urlParamValue(value: string): string {
  const trimmed = value.trim();
  return trimmed.includes("%") ? trimmed : encodeURIComponent(trimmed);
}

function getApiBase(): string {
  return normalizeBaseUrl(Deno.env.get("PAYGATE_API_DOMAIN") ?? "");
}

function getCheckoutDomain(): string {
  return (Deno.env.get("PAYGATE_CHECKOUT_DOMAIN") ?? "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
}

function getPayoutAddress(): string {
  return (Deno.env.get("PAYGATE_WALLET") ?? "").trim();
}

interface CreateWalletResult {
  address_in: string;
  polygon_address_in?: string;
  ipn_token?: string;
  callback_url?: string;
}

async function createWallet(
  apiBase: string,
  payoutAddress: string,
  callbackUrl: string,
): Promise<CreateWalletResult | null> {
  try {
    const url =
      `${apiBase}/control/wallet.php?address=${encodeURIComponent(payoutAddress)}` +
      `&callback=${encodeURIComponent(callbackUrl)}`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(PAYGATE_TIMEOUT_MS) });
    if (!resp.ok) {
      const snippet = (await resp.text().catch(() => "")).slice(0, 200).replace(/\s+/g, " ");
      console.error("[paygate] wallet.php HTTP", resp.status, "body:", snippet);
      return null;
    }
    const data = (await resp.json()) as CreateWalletResult;
    if (!data?.address_in) {
      console.error("[paygate] wallet.php returned no address_in:", JSON.stringify(data));
      return null;
    }
    return data;
  } catch (err) {
    console.error("[paygate] wallet.php failed:", err);
    return null;
  }
}

interface StatusResult {
  paid: boolean;
  valueCoin: number | null;
  txid: string | null;
}

async function checkPaymentStatus(apiBase: string, ipnToken: string): Promise<StatusResult | null> {
  if (!ipnToken || !apiBase) return null;
  try {
    const url = `${apiBase}/control/payment-status.php?ipn_token=${urlParamValue(ipnToken)}`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(PAYGATE_TIMEOUT_MS) });
    if (!resp.ok) {
      console.error("[paygate] payment-status.php HTTP", resp.status);
      return null;
    }
    const data = (await resp.json()) as Record<string, unknown>;
    const status = String(data?.status ?? "").toLowerCase();
    const valueCoin = Number(data?.value_coin);
    return {
      paid: status === "paid",
      valueCoin: Number.isFinite(valueCoin) ? valueCoin : null,
      txid: data?.txid_out ? String(data.txid_out) : null,
    };
  } catch (err) {
    console.error("[paygate] payment-status.php failed:", err);
    return null;
  }
}

function base64ToBytes(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64.replace(/\s+/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function pemToBytes(pem: string): Uint8Array | null {
  const body = pem
    .replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/\s+/g, "");
  return base64ToBytes(body);
}

async function getCallbackPublicKey(keyId: string): Promise<string | null> {
  const id = keyId || "v1";
  const cached = callbackKeyCache.get(id);
  if (cached) return cached;
  // Key rotation: fetch the currently published key for an unrecognised key id.
  try {
    const resp = await fetch("https://paygate.to/docs/paygate_callback_public.pem", {
      signal: AbortSignal.timeout(PAYGATE_TIMEOUT_MS),
    });
    if (!resp.ok) return null;
    const pem = await resp.text();
    if (!pem.includes("BEGIN PUBLIC KEY")) return null;
    callbackKeyCache.set(id, pem);
    return pem;
  } catch (err) {
    console.error("[paygate] could not fetch callback public key:", err);
    return null;
  }
}

/**
 * PayGate.to signs the exact callback URL it requested (our registered callback URL
 * including the order/key query, plus every appended query param in raw form).
 */
async function verifyCallbackSignature(req: Request, callbackBaseUrl: string): Promise<boolean> {
  const signatureB64 = (req.headers.get("X-PayGate-Signature") ?? "").trim();
  if (!signatureB64) return false;

  const keyId = (req.headers.get("X-PayGate-Key-Id") ?? "v1").trim();
  const pem = await getCallbackPublicKey(keyId);
  if (!pem) return false;
  const spki = pemToBytes(pem);
  const signature = base64ToBytes(signatureB64);
  if (!spki || !signature) return false;

  const queryIndex = req.url.indexOf("?");
  const signedUrl = callbackBaseUrl + (queryIndex === -1 ? "" : req.url.slice(queryIndex));

  try {
    const key = await crypto.subtle.importKey(
      "spki",
      spki,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      signature,
      new TextEncoder().encode(signedUrl),
    );
  } catch (err) {
    console.error("[paygate] callback signature verification error:", err);
    return false;
  }
}

type Admin = ReturnType<typeof createClient>;

function round2(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

interface PlanPricing {
  plan_id: string;
  base_myr: number;
  final_myr: number;
  percent: number;
  discount_id: string | null;
  discount_name: string | null;
  is_global: boolean | null;
  is_user_specific: boolean | null;
  first_purchase_only: boolean | null;
  expires_at: string | null;
}

function basePlanPricing(): Record<string, PlanPricing> {
  const pricing: Record<string, PlanPricing> = {};
  for (const [planId, base] of Object.entries(PLAN_PRICES_MYR)) {
    pricing[planId] = {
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
    };
  }
  return pricing;
}

// Effective per-plan pricing for a user (global + user-specific + first-purchase rules).
// Falls back to base prices if the pricing-discounts migration has not been applied yet.
async function getUserPlanPricing(
  admin: Admin,
  userId: string,
): Promise<Record<string, PlanPricing>> {
  const pricing = basePlanPricing();
  try {
    const { data, error } = await admin.rpc("get_checkout_pricing", { p_user_id: userId });
    if (error || !data || typeof data !== "object") {
      if (error) console.error("[paygate] get_checkout_pricing failed:", error.message);
      return pricing;
    }
    const plans = (data as { plans?: Record<string, unknown> }).plans;
    if (!plans || typeof plans !== "object") return pricing;
    for (const planId of Object.keys(pricing)) {
      const raw = plans[planId];
      if (!raw || typeof raw !== "object") continue;
      const p = raw as Record<string, unknown>;
      const base = Number(p.base_myr);
      const final = Number(p.final_myr);
      const percent = Number(p.percent);
      pricing[planId] = {
        plan_id: planId,
        base_myr: Number.isFinite(base) && base > 0 ? round2(base) : pricing[planId].base_myr,
        final_myr: Number.isFinite(final) && final >= 0 ? round2(final) : pricing[planId].base_myr,
        percent: Number.isFinite(percent) && percent > 0 && percent < 100 ? percent : 0,
        discount_id: typeof p.discount_id === "string" && p.discount_id ? p.discount_id : null,
        discount_name: typeof p.discount_name === "string" ? p.discount_name : null,
        is_global: typeof p.is_global === "boolean" ? p.is_global : null,
        is_user_specific: typeof p.is_user_specific === "boolean" ? p.is_user_specific : null,
        first_purchase_only:
          typeof p.first_purchase_only === "boolean" ? p.first_purchase_only : null,
        expires_at: typeof p.expires_at === "string" ? p.expires_at : null,
      };
    }
  } catch (err) {
    console.error("[paygate] pricing lookup failed:", err);
  }
  return pricing;
}

interface OrderRow {
  id: string;
  user_id: string;
  plan_id: string;
  amount_myr: number;
  amount_usd: number;
  callback_key: string;
  ipn_token: string | null;
  status: string;
  payment_request_id: string | null;
}

/**
 * Re-verify an order against payment-status.php, then grant exactly once.
 * Safe to call from both the callback and the client poll loop.
 */
async function settleOrder(
  admin: Admin,
  apiBase: string,
  order: OrderRow,
): Promise<{ status: string; granted?: unknown }> {
  if (order.status === "paid") {
    return { status: "paid" };
  }

  const verified = await checkPaymentStatus(apiBase, order.ipn_token ?? "");
  if (!verified || !verified.paid) {
    return { status: order.status };
  }

  // PayGate.to card payouts land net of the gateway/provider fees, so compare the
  // landed USDC against a share floor rather than the quoted price exactly.
  const floor = Number((order.amount_usd * MIN_PAID_SHARE).toFixed(2));

  const { data, error } = await admin.rpc("fulfill_paygate_order", {
    p_order_id: order.id,
    p_value_coin: verified.valueCoin,
    p_txid: verified.txid,
  });

  if (error) {
    console.error("[paygate] fulfill_paygate_order failed:", error.message);
    return { status: "error" };
  }

  const result = (data ?? {}) as { status?: string };
  if (result.status === "underpaid") {
    console.warn(
      `[paygate] order ${order.id} underpaid: landed ${verified.valueCoin} USDC, floor ${floor}`,
    );
    return { status: "underpaid" };
  }

  return { status: result.status ?? "paid", granted: data };
}

/**
 * Create the provider wallet, falling back to provider-accepted placeholder callbacks when
 * wallet.php rejects our real callback URL. Also guards against reusing a receiving address
 * that is already assigned to another order.
 */
async function createWalletForOrder(
  admin: Admin,
  apiBase: string,
  payoutAddress: string,
  callbackUrl: string,
  orderId: string,
): Promise<CreateWalletResult | null> {
  const candidates = [callbackUrl, ...FALLBACK_CALLBACK_URLS];
  for (let i = 0; i < candidates.length; i++) {
    const wallet = await createWallet(apiBase, payoutAddress, candidates[i]);
    if (!wallet) continue;

    const { data: clash } = await admin
      .from("paygate_orders")
      .select("id")
      .eq("polygon_address_in", wallet.polygon_address_in || wallet.address_in)
      .neq("id", orderId)
      .limit(1)
      .maybeSingle();
    if (clash) {
      console.warn("[paygate] receiving address already used by another order; trying next callback");
      continue;
    }

    if (i > 0) {
      console.warn(
        `[paygate] wallet.php rejected callback; using placeholder callback for order ${orderId}`,
      );
    }
    return wallet;
  }
  return null;
}

async function loadOrder(admin: Admin, orderId: string): Promise<OrderRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return null;
  const { data, error } = await admin
    .from("paygate_orders")
    .select("id, user_id, plan_id, amount_myr, amount_usd, callback_key, ipn_token, status, payment_request_id")
    .eq("id", orderId)
    .maybeSingle();
  if (error || !data) return null;
  return data as OrderRow;
}

async function handleCallback(
  admin: Admin,
  apiBase: string,
  supabaseUrl: string,
  req: Request,
): Promise<Response> {
  const url = new URL(req.url);
  const orderId = url.searchParams.get("order") ?? "";
  const key = url.searchParams.get("key") ?? "";

  if (!orderId || !key) {
    return new Response("missing order or key", { status: 400 });
  }

  const order = await loadOrder(admin, orderId);
  if (!order) {
    return new Response("unknown order", { status: 404 });
  }

  // Constant-time-ish comparison of the per-order secret.
  if (key.length !== order.callback_key.length) {
    return new Response("forbidden", { status: 403 });
  }
  let mismatch = 0;
  for (let i = 0; i < key.length; i++) {
    mismatch |= key.charCodeAt(i) ^ order.callback_key.charCodeAt(i);
  }
  if (mismatch !== 0) {
    return new Response("forbidden", { status: 403 });
  }

  // Fail closed on callbacks that are not signed by PayGate.to.
  const callbackBaseUrl = `${supabaseUrl.replace(/\/+$/, "")}/functions/v1/paygate`;
  if (!(await verifyCallbackSignature(req, callbackBaseUrl))) {
    return new Response("invalid signature", { status: 403 });
  }

  // The `value_coin` in the callback is attacker-controlled; always re-verify.
  const settled = await settleOrder(admin, apiBase, order);
  if (settled.status === "error") {
    return new Response("retry", { status: 500 });
  }
  // PayGate.to expects plain "ok" to acknowledge the callback and avoid retries.
  return new Response("ok", { status: 200 });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return optionsResponse(req);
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
  const apiBase = getApiBase();

  // --- Unauthenticated callback from the PayGate.to bot ---
  if (req.method === "GET") {
    return await handleCallback(admin, apiBase, supabaseUrl, req);
  }

  if (req.method !== "POST") {
    return jsonResponse(
      { error: "method_not_allowed", message: "Only GET and POST are allowed." },
      405,
      undefined,
      req,
    );
  }

  // --- Authenticated client actions ---
  const auth = await verifyAuthenticatedUser(admin, req);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error, message: auth.message }, auth.status, undefined, req);
  }

  let body: { action?: unknown; plan_id?: unknown; order_id?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonResponse(
      { error: "invalid_json", message: "Invalid JSON body." },
      400,
      undefined,
      req,
    );
  }

  const action = String(body?.action ?? "").trim();

  // Lets /pay decide whether to render the card checkout without hitting the provider.
  if (action === "availability") {
    const payoutConfigured = /^0x[0-9a-fA-F]{40}$/.test(getPayoutAddress());
    const providerConfigured = Boolean(apiBase) && Boolean(getCheckoutDomain());
    const { data: settings } = await admin
      .from("app_settings")
      .select("paygate_enabled, myr_per_usd")
      .eq("id", 1)
      .maybeSingle();
    const enabled =
      Boolean(settings?.paygate_enabled) && payoutConfigured && providerConfigured;
    const myrPerUsd = Number(settings?.myr_per_usd ?? 4.45) || 4.45;
    const pricing = await getUserPlanPricing(admin, auth.userId);
    const prices: Record<string, number> = {};
    for (const [planId, planPricing] of Object.entries(pricing)) {
      const usd = round2(planPricing.final_myr / myrPerUsd);
      if (usd >= MIN_CARD_CHECKOUT_USD) prices[planId] = usd;
    }
    return jsonResponse(
      { enabled, plans: Object.keys(prices), prices_usd: prices },
      200,
      undefined,
      req,
    );
  }

  // Re-checks recent pending orders against payment-status.php, independent of the callback.
  if (action === "sync_pending") {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: pendingRows, error: pendingErr } = await admin
      .from("paygate_orders")
      .select("id, user_id, plan_id, amount_myr, amount_usd, callback_key, ipn_token, status, payment_request_id")
      .eq("user_id", auth.userId)
      .eq("status", "pending")
      .not("ipn_token", "is", null)
      .gte("created_at", cutoff)
      .order("created_at", { ascending: false })
      .limit(5);
    if (pendingErr) {
      console.error("[paygate] sync_pending query failed:", pendingErr.message);
      return jsonResponse({ orders: [] }, 200, undefined, req);
    }

    const orders: Array<Record<string, unknown>> = [];
    for (const row of (pendingRows ?? []) as OrderRow[]) {
      const settled = await settleOrder(admin, apiBase, row);
      orders.push({
        order_id: row.id,
        plan_id: row.plan_id,
        status: settled.status,
        amount_usd: row.amount_usd,
      });
    }
    return jsonResponse({ orders }, 200, undefined, req);
  }

  if (action === "create_order") {
    const rl = await checkRateLimit("paygate_create", auth.userId, 10, 300);
    if (!rl.allowed) {
      return jsonResponse(
        { error: "rate_limited", message: "Too many checkout attempts. Please wait a few minutes." },
        429,
        undefined,
        req,
      );
    }

    const planId = String(body?.plan_id ?? "").trim();
    const basePriceMyr = PLAN_PRICES_MYR[planId];
    if (!basePriceMyr) {
      return jsonResponse(
        { error: "invalid_plan", message: "Unsupported plan for card checkout." },
        400,
        undefined,
        req,
      );
    }

    const payoutAddress = getPayoutAddress();
    const checkoutDomain = getCheckoutDomain();
    if (!/^0x[0-9a-fA-F]{40}$/.test(payoutAddress) || !apiBase || !checkoutDomain) {
      console.error(
        "[paygate] PAYGATE_WALLET, PAYGATE_API_DOMAIN, or PAYGATE_CHECKOUT_DOMAIN is missing or invalid.",
      );
      return jsonResponse(
        { error: "server_misconfigured", message: "Card payments are not configured yet." },
        500,
        undefined,
        req,
      );
    }

    const { data: settings } = await admin
      .from("app_settings")
      .select("paygate_enabled, myr_per_usd")
      .eq("id", 1)
      .maybeSingle();

    if (!settings?.paygate_enabled) {
      return jsonResponse(
        { error: "paygate_disabled", message: "Card payments are currently unavailable." },
        403,
        undefined,
        req,
      );
    }

    const pricing = await getUserPlanPricing(admin, auth.userId);
    const planPricing = pricing[planId] ?? {
      plan_id: planId,
      base_myr: basePriceMyr,
      final_myr: basePriceMyr,
      percent: 0,
      discount_id: null,
      discount_name: null,
      is_global: null,
      is_user_specific: null,
      first_purchase_only: null,
      expires_at: null,
    };
    const priceMyr = round2(planPricing.final_myr);
    const discountPercent = planPricing.percent > 0 ? planPricing.percent : 0;
    const discountFirstOnly = discountPercent > 0 && Boolean(planPricing.first_purchase_only);

    // First-purchase discounts are limited to one in-flight discounted checkout so a user
    // cannot open several pending card orders and receive the discount on all of them.
    if (discountFirstOnly) {
      const pendingCutoff = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      const { data: pendingOrders } = await admin
        .from("paygate_orders")
        .select("id")
        .eq("user_id", auth.userId)
        .eq("status", "pending")
        .gte("created_at", pendingCutoff)
        .limit(1);
      if (Array.isArray(pendingOrders) && pendingOrders.length > 0) {
        return jsonResponse(
          {
            error: "checkout_in_progress",
            message:
              "You already have a pending card checkout. Complete it before starting another discounted checkout.",
          },
          409,
          undefined,
          req,
        );
      }
    }

    const myrPerUsd = Number(settings?.myr_per_usd ?? 4.45) || 4.45;
    const amountUsd = round2(priceMyr / myrPerUsd);
    if (!(amountUsd >= MIN_CARD_CHECKOUT_USD)) {
      return jsonResponse(
        {
          error: "amount_too_small",
          message: `Card checkout is only available for orders of $${MIN_CARD_CHECKOUT_USD} or more. Please use SociaBuzz instead.`,
        },
        400,
        undefined,
        req,
      );
    }

    const callbackKey = randomHex(CALLBACK_KEY_BYTES);

    const { data: inserted, error: insertErr } = await admin
      .from("paygate_orders")
      .insert({
        user_id: auth.userId,
        plan_id: planId,
        amount_myr: priceMyr,
        amount_usd: amountUsd,
        base_myr: planPricing.base_myr,
        discount_id: discountPercent > 0 ? planPricing.discount_id : null,
        discount_percent: discountPercent,
        discount_first_purchase_only: discountFirstOnly,
        callback_key: callbackKey,
        status: "pending",
      })
      .select("id")
      .single();

    if (insertErr || !inserted) {
      console.error("[paygate] failed to insert order:", insertErr?.message);
      return jsonResponse(
        { error: "order_failed", message: "Could not start a card checkout. Please try again." },
        500,
        undefined,
        req,
      );
    }

    const orderId = String((inserted as { id: string }).id);
    const callbackUrl =
      `${supabaseUrl}/functions/v1/paygate?order=${encodeURIComponent(orderId)}` +
      `&key=${encodeURIComponent(callbackKey)}`;

    const wallet = await createWalletForOrder(
      admin,
      apiBase,
      payoutAddress,
      callbackUrl,
      orderId,
    );
    if (!wallet) {
      await admin.from("paygate_orders").update({ status: "failed" }).eq("id", orderId);
      return jsonResponse(
        { error: "provider_unavailable", message: "Card provider is unreachable. Please try again." },
        502,
        undefined,
        req,
      );
    }

    const email = auth.user.email ?? "";
    const checkoutUrl =
      `https://${checkoutDomain}/pay.php?address=${urlParamValue(wallet.address_in)}` +
      `&amount=${encodeURIComponent(amountUsd.toFixed(2))}` +
      `&email=${encodeURIComponent(email)}` +
      `&currency=USD&domain=${encodeURIComponent(checkoutDomain)}`;

    await admin
      .from("paygate_orders")
      .update({
        address_in: wallet.address_in,
        polygon_address_in: wallet.polygon_address_in ?? null,
        ipn_token: wallet.ipn_token ?? null,
        checkout_url: checkoutUrl,
      })
      .eq("id", orderId);

    return jsonResponse(
      {
        order_id: orderId,
        plan_id: planId,
        amount_usd: amountUsd,
        amount_myr: priceMyr,
        base_myr: planPricing.base_myr,
        discount_percent: discountPercent,
        discount_name: discountPercent > 0 ? planPricing.discount_name : null,
        currency: "USD",
        checkout_url: checkoutUrl,
      },
      200,
      undefined,
      req,
    );
  }

  if (action === "status") {
    const orderId = String(body?.order_id ?? "").trim();
    const order = await loadOrder(admin, orderId);
    if (!order) {
      return jsonResponse(
        { error: "not_found", message: "Unknown order." },
        404,
        undefined,
        req,
      );
    }
    if (order.user_id !== auth.userId) {
      return jsonResponse({ error: "forbidden", message: "Not your order." }, 403, undefined, req);
    }

    const settled = await settleOrder(admin, apiBase, order);
    return jsonResponse(
      {
        order_id: order.id,
        plan_id: order.plan_id,
        status: settled.status,
        amount_usd: order.amount_usd,
      },
      200,
      undefined,
      req,
    );
  }

  return jsonResponse(
    { error: "invalid_action", message: "Unsupported action." },
    400,
    undefined,
    req,
  );
});
