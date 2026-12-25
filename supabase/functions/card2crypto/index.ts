// Supabase Edge Function: card2crypto
// Card2Crypto card / Apple Pay / Google Pay checkout in USD that settles as USDC on Polygon.
//
// Routes
//   POST { action: "create_order", plan_id }   (Bearer user JWT)
//     -> mints a temporary receiving address and returns the hosted checkout URL.
//   POST { action: "status", order_id }        (Bearer user JWT)
//     -> re-checks payment-status.php so the buyer can poll without a callback.
//   GET  ?order=<uuid>&key=<callback_key>      (unauthenticated)
//     -> Card2Crypto bot callback. Never trusts the query string: it only uses it to
//        locate the order, then re-verifies through payment-status.php before granting.
//
// The callback carries no signature, so fulfillment is gated on the per-order random
// callback_key AND a server-side status check. Fulfillment itself is idempotent inside
// public.fulfill_card2crypto_order, which routes through review_payment_request.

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
const MIN_PAID_SHARE = 0.75;
const C2C_TIMEOUT_MS = 8000;
// Card2Crypto's /control/wallet.php currently rejects custom callback URLs with HTTP 400
// unless they match one of its documented example.com test callbacks. We still try the real
// callback first, then fall back to these placeholders so checkout can start. Fulfillment
// never depends on the callback: the ipn_token returned by wallet.php is re-verified through
// payment-status.php by the client poll and the sync_pending action.
const FALLBACK_CALLBACK_URLS = [
  "https://www.example.com/order",
  "https://example.com/order",
  "https://example.com/",
  "https://example.com",
  "https://www.example.com/order?number=82176413628089",
  "https://example.com/order?number=82176413628089",
];

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function getApiBase(): string {
  const raw = (Deno.env.get("CARD2CRYPTO_API_DOMAIN") ?? "api.card2crypto.org").trim();
  return raw.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

function getPayDomain(): string {
  const raw = (Deno.env.get("CARD2CRYPTO_PAY_DOMAIN") ?? "pay.card2crypto.org").trim();
  return raw.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

interface CreateWalletResult {
  address_in: string;
  polygon_address_in?: string;
  ipn_token?: string;
  callback_url?: string;
}

async function createWallet(payoutAddress: string, callbackUrl: string): Promise<CreateWalletResult | null> {
  try {
    const url =
      `https://${getApiBase()}/control/wallet.php?address=${encodeURIComponent(payoutAddress)}` +
      `&callback=${encodeURIComponent(callbackUrl)}`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(C2C_TIMEOUT_MS) });
    if (!resp.ok) {
      const snippet = (await resp.text().catch(() => "")).slice(0, 200).replace(/\s+/g, " ");
      console.error(
        "[card2crypto] wallet.php HTTP",
        resp.status,
        "callback:",
        callbackUrl,
        "body:",
        snippet,
      );
      return null;
    }
    const data = (await resp.json()) as CreateWalletResult;
    if (!data?.address_in) {
      console.error("[card2crypto] wallet.php returned no address_in:", JSON.stringify(data));
      return null;
    }
    return data;
  } catch (err) {
    console.error("[card2crypto] wallet.php failed:", err);
    return null;
  }
}

interface StatusResult {
  paid: boolean;
  valueCoin: number | null;
  txid: string | null;
}

async function checkPaymentStatus(ipnToken: string): Promise<StatusResult | null> {
  if (!ipnToken) return null;
  try {
    const url = `https://${getApiBase()}/control/payment-status.php?ipn_token=${encodeURIComponent(ipnToken)}`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(C2C_TIMEOUT_MS) });
    if (!resp.ok) {
      console.error("[card2crypto] payment-status.php HTTP", resp.status);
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
    console.error("[card2crypto] payment-status.php failed:", err);
    return null;
  }
}

type Admin = ReturnType<typeof createClient>;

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
async function settleOrder(admin: Admin, order: OrderRow): Promise<{ status: string; granted?: unknown }> {
  if (order.status === "paid") {
    return { status: "paid" };
  }

  const verified = await checkPaymentStatus(order.ipn_token ?? "");
  if (!verified || !verified.paid) {
    return { status: order.status };
  }

  // Card2Crypto settles net of its ~3% plus the card provider's fee, so compare the
  // landed USDC against a share floor rather than the quoted price exactly.
  const floor = Number((order.amount_usd * MIN_PAID_SHARE).toFixed(2));

  const { data, error } = await admin.rpc("fulfill_card2crypto_order", {
    p_order_id: order.id,
    p_value_coin: verified.valueCoin,
    p_txid: verified.txid,
  });

  if (error) {
    console.error("[card2crypto] fulfill_card2crypto_order failed:", error.message);
    return { status: "error" };
  }

  const result = (data ?? {}) as { status?: string };
  if (result.status === "underpaid") {
    console.warn(
      `[card2crypto] order ${order.id} underpaid: landed ${verified.valueCoin} USDC, floor ${floor}`,
    );
    return { status: "underpaid" };
  }

  return { status: result.status ?? "paid", granted: data };
}

async function loadOrder(admin: Admin, orderId: string): Promise<OrderRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return null;
  const { data, error } = await admin
    .from("card2crypto_orders")
    .select("id, user_id, plan_id, amount_myr, amount_usd, callback_key, ipn_token, status, payment_request_id")
    .eq("id", orderId)
    .maybeSingle();
  if (error || !data) return null;
  return data as OrderRow;
}

/**
 * Create the provider wallet, falling back to provider-accepted placeholder callbacks when
 * wallet.php rejects our real callback URL. Also guards against the provider reusing a
 * receiving address across orders that share a callback.
 */
async function createWalletForOrder(
  admin: Admin,
  payoutAddress: string,
  callbackUrl: string,
  orderId: string,
): Promise<CreateWalletResult | null> {
  const candidates = [callbackUrl, ...FALLBACK_CALLBACK_URLS];
  for (let i = 0; i < candidates.length; i++) {
    const wallet = await createWallet(payoutAddress, candidates[i]);
    if (!wallet) continue;

    if (i > 0) {
      const { data: clash } = await admin
        .from("card2crypto_orders")
        .select("id")
        .eq("address_in", wallet.address_in)
        .neq("id", orderId)
        .limit(1)
        .maybeSingle();
      if (clash) {
        console.warn("[card2crypto] wallet.php reused a receiving address; trying next callback");
        continue;
      }
      console.warn(
        `[card2crypto] wallet.php rejected callback; using placeholder callback for order ${orderId}`,
      );
    }
    return wallet;
  }
  return null;
}

/**
 * The callback is generated by Card2Crypto's own URL encoder, which is documented with
 * double-encoded examples. Accept the straightforward parse and, failing that, decode the
 * raw query once more before parsing.
 */
function parseCallbackParams(req: Request): URLSearchParams | null {
  const url = new URL(req.url);
  const direct = url.searchParams;
  if (direct.get("order") && direct.get("key")) return direct;

  const raw = url.search.slice(1);
  if (!raw) return null;
  try {
    const decoded = decodeURIComponent(raw);
    const reparsed = new URLSearchParams(decoded);
    if (reparsed.get("order") && reparsed.get("key")) return reparsed;
  } catch {
    // fall through
  }
  return null;
}

async function handleCallback(admin: Admin, supabaseUrl: string, req: Request): Promise<Response> {
  const params = parseCallbackParams(req);
  const orderId = params?.get("order") ?? "";
  const key = params?.get("key") ?? "";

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

  // The `value_coin` in the callback is attacker-controlled; always re-verify.
  const settled = await settleOrder(admin, order);
  if (settled.status === "error") {
    return new Response("retry", { status: 500 });
  }
  return new Response(`ok:${settled.status}`, { status: 200 });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return optionsResponse(req);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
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

  // --- Unauthenticated callback from the Card2Crypto bot ---
  if (req.method === "GET") {
    return await handleCallback(admin, supabaseUrl, req);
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
    const payoutAddress = (Deno.env.get("CARD2CRYPTO_WALLET") ?? "").trim();
    const walletConfigured = /^0x[0-9a-fA-F]{40}$/.test(payoutAddress);
    const { data: settings } = await admin
      .from("app_settings")
      .select("card2crypto_enabled, myr_per_usd")
      .eq("id", 1)
      .maybeSingle();
    const enabled = Boolean(settings?.card2crypto_enabled) && walletConfigured;
    const myrPerUsd = Number(settings?.myr_per_usd ?? 4.45) || 4.45;
    const prices: Record<string, number> = {};
    for (const [planId, priceMyr] of Object.entries(PLAN_PRICES_MYR)) {
      const usd = Math.round((priceMyr / myrPerUsd) * 100) / 100;
      if (usd >= 2) prices[planId] = usd;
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
      .from("card2crypto_orders")
      .select("id, user_id, plan_id, amount_myr, amount_usd, callback_key, ipn_token, status, payment_request_id")
      .eq("user_id", auth.userId)
      .eq("status", "pending")
      .not("ipn_token", "is", null)
      .gte("created_at", cutoff)
      .order("created_at", { ascending: false })
      .limit(5);
    if (pendingErr) {
      console.error("[card2crypto] sync_pending query failed:", pendingErr.message);
      return jsonResponse({ orders: [] }, 200, undefined, req);
    }

    const orders: Array<Record<string, unknown>> = [];
    for (const row of (pendingRows ?? []) as OrderRow[]) {
      const settled = await settleOrder(admin, row);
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
    const rl = await checkRateLimit("card2crypto_create", auth.userId, 10, 300);
    if (!rl.allowed) {
      return jsonResponse(
        { error: "rate_limited", message: "Too many checkout attempts. Please wait a few minutes." },
        429,
        undefined,
        req,
      );
    }

    const planId = String(body?.plan_id ?? "").trim();
    const priceMyr = PLAN_PRICES_MYR[planId];
    if (!priceMyr) {
      return jsonResponse(
        { error: "invalid_plan", message: "Unsupported plan for card checkout." },
        400,
        undefined,
        req,
      );
    }

    const payoutAddress = (Deno.env.get("CARD2CRYPTO_WALLET") ?? "").trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(payoutAddress)) {
      console.error("[card2crypto] CARD2CRYPTO_WALLET is missing or not a valid 0x address.");
      return jsonResponse(
        { error: "server_misconfigured", message: "Card payments are not configured yet." },
        500,
        undefined,
        req,
      );
    }

    const { data: settings } = await admin
      .from("app_settings")
      .select("card2crypto_enabled, myr_per_usd")
      .eq("id", 1)
      .maybeSingle();

    if (!settings?.card2crypto_enabled) {
      return jsonResponse(
        { error: "card2crypto_disabled", message: "Card payments are currently unavailable." },
        403,
        undefined,
        req,
      );
    }

    const myrPerUsd = Number(settings?.myr_per_usd ?? 4.45) || 4.45;
    const amountUsd = Math.round((priceMyr / myrPerUsd) * 100) / 100;
    if (!(amountUsd >= 2)) {
      return jsonResponse(
        { error: "amount_too_small", message: "This plan is below the card provider minimum." },
        400,
        undefined,
        req,
      );
    }

    const callbackKey = randomHex(CALLBACK_KEY_BYTES);

    const { data: inserted, error: insertErr } = await admin
      .from("card2crypto_orders")
      .insert({
        user_id: auth.userId,
        plan_id: planId,
        amount_myr: priceMyr,
        amount_usd: amountUsd,
        callback_key: callbackKey,
        status: "pending",
      })
      .select("id")
      .single();

    if (insertErr || !inserted) {
      console.error("[card2crypto] failed to insert order:", insertErr?.message);
      return jsonResponse(
        { error: "order_failed", message: "Could not start a card checkout. Please try again." },
        500,
        undefined,
        req,
      );
    }

    const orderId = String((inserted as { id: string }).id);
    const callbackUrl =
      `${supabaseUrl}/functions/v1/card2crypto?order=${encodeURIComponent(orderId)}` +
      `&key=${encodeURIComponent(callbackKey)}`;

    const wallet = await createWalletForOrder(admin, payoutAddress, callbackUrl, orderId);
    if (!wallet) {
      await admin.from("card2crypto_orders").update({ status: "failed" }).eq("id", orderId);
      return jsonResponse(
        { error: "provider_unavailable", message: "Card provider is unreachable. Please try again." },
        502,
        undefined,
        req,
      );
    }

    const payDomain = getPayDomain();
    const email = auth.user.email ?? "";
    const checkoutUrl =
      `https://${payDomain}/pay.php?address=${encodeURIComponent(wallet.address_in)}` +
      `&amount=${encodeURIComponent(amountUsd.toFixed(2))}` +
      `&email=${encodeURIComponent(email)}` +
      `&currency=USD&domain=${encodeURIComponent(payDomain)}`;

    await admin
      .from("card2crypto_orders")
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

    const settled = await settleOrder(admin, order);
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
