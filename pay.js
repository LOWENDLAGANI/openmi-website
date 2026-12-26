import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { fetchCaptchaEnabled, mountTurnstile, getTurnstileToken, resetTurnstile } from "/turnstile.js?v=20261223a";
import {
  initCurrency,
  getCurrencyState,
  convertFromMyr,
  convertToMyr,
  formatMoney,
  formatFromMyr,
  isZeroDecimalCurrency,
  mountCountrySelector,
} from "./currency.js";

const SUPABASE_URL = "https://umjlmqeghfrfpduhkits.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_5VfWWlMRio4X-dCfq8IZnw_oYPbh6db";
const PAYMENTS_ENDPOINT = `${SUPABASE_URL}/functions/v1/payments`;
const PAYGATE_ENDPOINT = `${SUPABASE_URL}/functions/v1/paygate`;
const DISCOUNTS_ENDPOINT = `${SUPABASE_URL}/functions/v1/discounts`;
const DEFAULT_PAYMENT_LINK = "https://sociabuzz.com/minetallestmc/tribe";
// Passes that the paygate Edge Function can quote (wallet top-ups are MYR-only).
const CARD_PAY_PLANS = new Set(["pass-15", "pass-30", "ultra-30"]);
// Card checkout is hidden below $20; those purchases stay SociaBuzz-only.
const CARD_MIN_USD = 20;

const DEFAULT_PLANS = [
  {
    id: "pass-15",
    name: "15-Day Pass",
    price_myr: 14.99,
    days: 15,
    bundle_units: 25_000_000,
    upfront_credit: 0,
  },
  {
    id: "pass-30",
    name: "Pro Pass",
    price_myr: 29,
    days: 30,
    bundle_units: 50_000_000,
    upfront_credit: 0,
  },
  {
    id: "ultra-30",
    name: "Ultra Pass",
    price_myr: 89,
    days: 30,
    bundle_units: 200_000_000,
    upfront_credit: 0,
  },
];

const CHECK_ICON = `<svg class="plan-check" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4.5 10.5L8.2 14.2L15.8 6.5" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

const $ = (id) => document.getElementById(id);

let currentSession = null;
let loadedPlans = [...DEFAULT_PLANS];
let lastPaymentLink = DEFAULT_PAYMENT_LINK;
let lastPaused = false;
let selectedPassId = "pass-30";
let pricingDiscounts = {};
let discountFetchSeq = 0;

function showStatus(msg, kind = "") {
  const el = $("status-msg");
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  let text = String(msg);
  if (kind === "error" && !/try again|refresh|support@openmi\.space|sign in/i.test(text)) {
    text += " Please try again or email support@openmi.space for help.";
  }
  if (kind === "ok" && /submitted|activated|completed|paid/i.test(text) && window.openmiTrack) {
    window.openmiTrack("payment_done", { plan: selectedPassId });
  }
  el.textContent = text;
  el.className = `status-msg${kind ? ` is-${kind}` : ""}`;
}

function escapeHtml(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toISOString().slice(0, 10);
}

function daysUntil(iso) {
  if (!iso) return 0;
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.ceil(ms / (1000 * 60 * 60 * 24));
}

function renderFeatureList(items) {
  return `<ul class="plan-features">${items
    .map((text) => `<li>${CHECK_ICON}<span>${text}</span></li>`)
    .join("")}</ul>`;
}

function formatBundleLabel(units) {
  const n = Number(units) || 0;
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (n >= 1_000) {
    return `${Math.round(n / 1_000)}K`;
  }
  return String(Math.round(n));
}

function roundMoney2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function discountForPlan(planId) {
  const raw = pricingDiscounts?.[planId];
  if (!raw || typeof raw !== "object") return null;
  const percent = Number(raw.percent ?? 0);
  if (!Number.isFinite(percent) || percent <= 0) return null;
  return {
    ...raw,
    percent,
    final_myr: Number.isFinite(Number(raw.final_myr)) ? Number(raw.final_myr) : undefined,
    base_myr: Number.isFinite(Number(raw.base_myr)) ? Number(raw.base_myr) : undefined,
  };
}

function effectivePlanPriceMyr(plan) {
  const price = Number(plan?.price_myr ?? 0);
  const disc = discountForPlan(plan?.id);
  if (!disc) return price;
  if (disc.final_myr !== undefined) return disc.final_myr;
  return roundMoney2(price * (1 - disc.percent / 100));
}

function formatDiscountPercent(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return "0";
  return n.toFixed(2).replace(/\.?0+$/, "");
}

function discountMetaText(disc) {
  if (!disc) return "";
  const parts = [];
  if (disc.first_purchase_only) {
    parts.push("First purchase only");
  } else {
    parts.push(disc.expires_at ? "Limited-time offer" : "Discount applied");
  }
  if (disc.expires_at) {
    const end = fmtDate(disc.expires_at);
    if (end) parts.push(`ends ${end}`);
  }
  return parts.join(" · ");
}

async function fetchPricingDiscounts() {
  const seq = ++discountFetchSeq;
  const token = currentSession?.access_token || "";
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
  try {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(DISCOUNTS_ENDPOINT, {
      method: "GET",
      headers,
      cache: "no-store",
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (seq !== discountFetchSeq) return;
    if (!res.ok) {
      pricingDiscounts = {};
      return;
    }
    const data = await res.json().catch(() => null);
    if (seq !== discountFetchSeq) return;
    pricingDiscounts =
      data?.plans && typeof data.plans === "object" && !Array.isArray(data.plans)
        ? data.plans
        : {};
  } catch {
    if (seq !== discountFetchSeq) return;
    pricingDiscounts = {};
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function renderPlans(plans, paymentLink, paused) {
  const source = Array.isArray(plans) && plans.length > 0 ? plans : DEFAULT_PLANS;
  const byId = new Map(DEFAULT_PLANS.map((p) => [p.id, { ...p }]));
  source.forEach((p) => {
    if (p && p.id) byId.set(p.id, { ...(byId.get(p.id) || {}), ...p });
  });

  const preferredOrder = ["pass-15", "pass-30", "ultra-30"];
  const ordered = [];
  for (const id of preferredOrder) {
    if (byId.has(id)) ordered.push(byId.get(id));
  }
  for (const [id, p] of byId.entries()) {
    if (!preferredOrder.includes(id)) ordered.push(p);
  }

  loadedPlans = ordered;
  lastPaymentLink = paymentLink;
  lastPaused = paused;

  const currState = getCurrencyState();
  const freePriceRaw = formatFromMyr(0, currState.currency).text;
  const freePriceText = freePriceRaw.replace(/([.,]00)(?=\s|$)/, "");
  const topupUnitPrice = formatFromMyr(1, currState.currency).text;

  const switchSlot = $("billing-switch-slot");
  if (switchSlot) {
    switchSlot.innerHTML = "";
  }

  const safePaymentLink = /^https?:\/\//i.test(String(paymentLink || "").trim())
    ? String(paymentLink).trim()
    : "#";

  const starterLabel = window.OPENMI_CONFIG?.STARTER_TOKENS_LABEL || "2M";
  const freeCard = `
    <article class="plan-card">
      <div class="plan-head">
        <h2 class="plan-title">Starter</h2>
      </div>
      <div class="plan-price-block">
        <div class="plan-price-row">
          <span class="plan-price">${escapeHtml(freePriceText)}</span>
          <span class="plan-period">/ free</span>
        </div>
      </div>
      <a href="/try" class="btn btn-secondary plan-cta">Try now</a>
      ${renderFeatureList([
        `${escapeHtml(starterLabel)} free tokens`,
        "No card required",
        "All 4 platforms",
      ])}
    </article>
  `;

  const passCards = ordered
    .map((plan) => {
      const disc = discountForPlan(plan.id);
      const basePrice = formatFromMyr(plan.price_myr, currState.currency);
      const finalPrice = formatFromMyr(effectivePlanPriceMyr(plan), currState.currency);
      const bundleM = formatBundleLabel(plan.bundle_units);
      const isPopular = plan.id === "pass-30";
      const isUltra = plan.id === "ultra-30";
      const title =
        plan.id === "pass-15"
          ? "15-Day Pass"
          : plan.id === "pass-30"
            ? "Pro Pass"
            : plan.id === "ultra-30"
              ? "Ultra Pass"
              : plan.name || plan.id;
      const kicker = isPopular
        ? `<span class="plan-kicker">Popular</span>`
        : isUltra
          ? `<span class="plan-kicker">Max</span>`
          : "";
      const ctaClass = isPopular ? "btn btn-featured plan-cta" : "btn btn-secondary plan-cta";
      const cta = paused
        ? `<button type="button" class="btn btn-secondary plan-cta" disabled>Paused</button>`
        : `<a href="${escapeHtml(safePaymentLink)}" target="_blank" rel="noopener noreferrer" class="${ctaClass}" data-select-plan="${escapeHtml(plan.id)}">Get ${escapeHtml(title)}</a>`;
      const modelLine = isUltra ? "All Paid &amp; Ultra models" : "All Paid models";
      const discountRow = disc
        ? `<div class="plan-discount-meta">
             <s>${escapeHtml(basePrice.text)}</s>
             <span class="plan-discount-pill">-${escapeHtml(formatDiscountPercent(disc.percent))}%</span>
             <span>${escapeHtml(discountMetaText(disc))}</span>
           </div>`
        : "";
      return `
        <article class="plan-card${isPopular ? " is-popular" : ""}${disc ? " has-discount" : ""}">
          <div class="plan-head">
            <h2 class="plan-title">${escapeHtml(title)}</h2>
            ${kicker}
          </div>
          <div class="plan-price-block">
            <div class="plan-price-row">
              <span class="plan-price">${escapeHtml(finalPrice.text)}</span>
              <span class="plan-period">/ ${escapeHtml(String(plan.days || 30))}d</span>
            </div>
            ${discountRow}
          </div>
          ${cta}
          ${renderFeatureList([
            `${escapeHtml(bundleM)} tokens`,
            modelLine,
            "One-time payment",
          ])}
        </article>
      `;
    })
    .join("");

  const topupCta = paused
    ? `<button type="button" class="btn btn-secondary plan-cta" disabled>Paused</button>`
    : `<a href="${escapeHtml(safePaymentLink)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary plan-cta" data-select-plan="wallet-topup">Top Up</a>`;

  const topupCard = `
    <article class="plan-card">
      <div class="plan-head">
        <h2 class="plan-title">Quota Top-Up</h2>
      </div>
      <div class="plan-price-block">
        <div class="plan-price-row">
          <span class="plan-price">${escapeHtml(topupUnitPrice)}</span>
          <span class="plan-period">/ 250K</span>
        </div>
      </div>
      ${topupCta}
      ${renderFeatureList([
        "250K tokens / RM 1",
        "Never expires",
        "Stacks with passes",
      ])}
    </article>
  `;

  const byokCard = `
    <article class="plan-card">
      <div class="plan-head">
        <h2 class="plan-title">BYOK</h2>
      </div>
      <div class="plan-price-block">
        <div class="plan-price-row">
          <span class="plan-price">${escapeHtml(freePriceText)}</span>
          <span class="plan-period">/ own key</span>
        </div>
      </div>
      <a href="/provider" class="btn btn-secondary plan-cta">Add key</a>
      ${renderFeatureList([
        "0 Openmi token fee",
        "Any OpenAI-compatible API",
        "AES-256 synced",
      ])}
    </article>
  `;

  const grid = $("plans-grid");
  if (grid) {
    grid.innerHTML = freeCard + passCards + topupCard + byokCard;

    grid.querySelectorAll("[data-select-plan]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.preventDefault();
        const planId = el.getAttribute("data-select-plan") || "pass-30";
        selectedPassId = planId;
        if (window.openmiTrack) {
          window.openmiTrack("checkout_click", { plan: planId, currency: currState.currency });
        }
        if (!currentSession?.access_token) {
          const next = `/pay?plan=${encodeURIComponent(planId)}`;
          window.location.href = `/login?next=${encodeURIComponent(next)}`;
          return;
        }
        const selectedPlan = ordered.find((p) => p.id === planId);
        // If backend provides a direct Stripe/Paddle Checkout URL, redirect in one step
        if (selectedPlan?.checkout_url && /^https?:\/\//i.test(selectedPlan.checkout_url)) {
          window.location.href = selectedPlan.checkout_url;
          return;
        }
        const select = $("plan-select");
        if (select && planId) {
          select.value = planId;
          syncAmountWithPlan(true);
        }
        const href = el.getAttribute("href");
        if (href) {
          openPayConfirmModal(href, planId);
        }
      });
    });
  }

  // Keep receipt form's plan dropdown labels synced with the selected currency
  const planSelect = $("plan-select");
  if (planSelect) {
    const urlPlan = new URLSearchParams(window.location.search).get("plan");
    const prevVal = planSelect.value;
    planSelect.innerHTML =
      ordered
        .map((p) => {
          const disc = discountForPlan(p.id);
          const info = formatFromMyr(effectivePlanPriceMyr(p), currState.currency);
          const priceLabel = info.text;
          const bundleM = formatBundleLabel(p.bundle_units);
          const discountLabel = disc ? ` · ${formatDiscountPercent(disc.percent)}% off` : "";
          return `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (${escapeHtml(priceLabel)}${escapeHtml(discountLabel)} · ${bundleM} tokens)</option>`;
        })
        .join("") +
      `<option value="wallet-topup">Quota Top-Up (RM 1 = 250,000 never-expiring tokens)</option>`;
    if (prevVal && (prevVal === "wallet-topup" || ordered.some((p) => p.id === prevVal))) {
      planSelect.value = prevVal;
    } else if (urlPlan && (urlPlan === "wallet-topup" || ordered.some((p) => p.id === urlPlan))) {
      planSelect.value = urlPlan;
    }
  }
}

let pendingCheckoutUrl = "";
let pendingPlanId = "";
let payCountdownTimer = null;
let payCountdownRemaining = 0;
let currentIntentCode = "";
let requiresIntentCode = false;
let intentLoading = false;
let intentFailed = false;
let awaitingCheckoutReturn = false;

// --- Card payment (PayGate.to) ---
let cardCheckoutEnabled = false;
let cardEligiblePlans = new Set();
let pendingCardOrderId = "";
let cardPollTimer = null;
let cardPollAttempts = 0;
const CARD_POLL_INTERVAL_MS = 5000;
const CARD_POLL_MAX_ATTEMPTS = 90; // ~7.5 minutes

function syncPayModalControls() {
  const continueBtn = $("pay-modal-continue");
  const copyBtn = $("pay-intent-copy");

  if (copyBtn) {
    if (intentFailed) {
      copyBtn.disabled = false;
      copyBtn.textContent = "Retry";
    } else {
      copyBtn.disabled = !currentIntentCode;
      if (!currentIntentCode) copyBtn.textContent = "Copy Code";
    }
  }

  if (!continueBtn) return;

  if (payCountdownRemaining > 0) {
    continueBtn.disabled = true;
    continueBtn.textContent = `Continue (${payCountdownRemaining}s)`;
    return;
  }

  if (requiresIntentCode && intentLoading) {
    continueBtn.disabled = true;
    continueBtn.textContent = "Generating code…";
    return;
  }

  if (requiresIntentCode && !currentIntentCode) {
    continueBtn.disabled = true;
    continueBtn.textContent = "Code required";
    return;
  }

  continueBtn.disabled = false;
  continueBtn.textContent = "Continue";
}

function closePayConfirmModal() {
  if (payCountdownTimer) {
    clearInterval(payCountdownTimer);
    payCountdownTimer = null;
  }
  pendingCheckoutUrl = "";
  pendingPlanId = "";
  payCountdownRemaining = 0;
  currentIntentCode = "";
  requiresIntentCode = false;
  intentLoading = false;
  intentFailed = false;
  $("pay-confirm-modal")?.classList.add("hidden");
}

async function fetchCardAvailability() {
  if (!currentSession?.access_token) {
    cardCheckoutEnabled = false;
    cardEligiblePlans = new Set();
    return;
  }
  try {
    const res = await fetch(PAYGATE_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${currentSession.access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "availability" }),
    });
    if (!res.ok) {
      cardCheckoutEnabled = false;
      cardEligiblePlans = new Set();
      return;
    }
    const data = await res.json();
    cardCheckoutEnabled = Boolean(data?.enabled);
    const pricesUsd =
      data?.prices_usd && typeof data.prices_usd === "object" ? data.prices_usd : {};
    cardEligiblePlans = new Set(
      Object.entries(pricesUsd)
        .filter(([planId, usd]) => CARD_PAY_PLANS.has(planId) && Number(usd) >= CARD_MIN_USD)
        .map(([planId]) => planId),
    );
  } catch {
    cardCheckoutEnabled = false;
    cardEligiblePlans = new Set();
  }
  // If the modal was already opened while this request was in flight, reveal the option now.
  if (pendingPlanId) syncCardOptionVisibility(pendingPlanId);
}

// Re-check recent pending card orders server-side (works even when the callback cannot reach us).
async function syncPendingCardOrders() {
  if (!currentSession?.access_token) return;
  try {
    const res = await fetch(PAYGATE_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${currentSession.access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "sync_pending" }),
    });
    if (!res.ok) return;
    const data = await res.json();
    const orders = Array.isArray(data?.orders) ? data.orders : [];
    const paid = orders.find((o) => o?.status === "paid");
    if (paid) {
      if (pendingCardOrderId && paid.order_id === pendingCardOrderId) {
        pendingCardOrderId = "";
        stopCardPolling();
      }
      showStatus("Card payment confirmed — your pass is active.", "ok");
      loadPayments();
      return;
    }
    const underpaid = orders.find((o) => o?.status === "underpaid");
    if (underpaid) {
      if (pendingCardOrderId && underpaid.order_id === pendingCardOrderId) {
        pendingCardOrderId = "";
        stopCardPolling();
      }
      showStatus(
        "Your card payment settled below the required amount. Please email support@openmi.space so we can review it.",
        "error",
      );
    }
  } catch {
    // Best-effort; live polling still runs while the page stays open.
  }
}

function isCardPrimary(planId) {
  return cardCheckoutEnabled && cardEligiblePlans.has(planId);
}

function syncCardOptionVisibility(planId) {
  const box = $("pay-card-box");
  if (!box) return;
  const eligible = isCardPrimary(planId);
  box.classList.toggle("hidden", !eligible);

  // When card checkout is available ($20+ orders) it becomes the primary path: the
  // CSS `order` rules in .modal-dialog.card-primary move it above the SociaBuzz
  // block, which stays directly underneath as the fallback. Below $20, only the
  // SociaBuzz option is shown.
  const dialog = box.closest(".modal-dialog");
  dialog?.classList.toggle("card-primary", eligible);

  const titleEl = $("pay-modal-title");
  if (titleEl) {
    titleEl.textContent = eligible ? "Pay by card" : "Paste Code in SociaBuzz";
  }

  // SociaBuzz's Continue button is only a secondary action once card leads.
  const continueBtn = $("pay-modal-continue");
  if (continueBtn) {
    continueBtn.classList.toggle("btn-primary", !eligible);
    continueBtn.classList.toggle("btn-secondary", eligible);
  }

  const noteEl = $("pay-card-note");
  if (noteEl && eligible) {
    noteEl.innerHTML =
      "Visa / Mastercard, Apple&nbsp;Pay or Google&nbsp;Pay in USD via PayGate.to. " +
      "Your pass activates automatically once the payment settles.";
  }

  syncPayModalBodyCopy(planId);
}

function planDiscountSummaryHtml(planId) {
  if (!planId || planId === "wallet-topup") return "";
  const plan = loadedPlans.find((p) => p.id === planId);
  const disc = discountForPlan(planId);
  if (!plan || !disc) return "";
  const curr = getCurrencyState();
  const base = formatFromMyr(plan.price_myr, curr.currency).text;
  const final = formatFromMyr(effectivePlanPriceMyr(plan), curr.currency).text;
  const pct = formatDiscountPercent(disc.percent);
  const note = disc.first_purchase_only ? "First purchase only" : "Discount applied";
  return `<div class="pay-modal-discount"><strong>${escapeHtml(final)}</strong> <s>${escapeHtml(base)}</s> <span>-${escapeHtml(pct)}% · ${escapeHtml(note)}</span></div>`;
}

function syncPayModalBodyCopy(planId) {
  const bodyEl = $("pay-modal-body");
  if (!bodyEl) return;
  const isMyr = (getCurrencyState()?.currency || "MYR").toUpperCase() === "MYR";
  const card = isCardPrimary(planId);
  const receiptLink =
    '<a href="/receipt" style="color:var(--accent);text-decoration:underline;">Receipts</a>';
  const summary = planDiscountSummaryHtml(planId);
  let copy = "";

  if (!isMyr) {
    copy = card
      ? "Pay by card in USD — your pass activates <strong>automatically</strong> once the payment settles. " +
        `Prefer another method? Upload your receipt on ${receiptLink} for manual verification.`
      : "Please enter the exact amount in your local currency. Once the transaction is complete, submit your receipt or proof of payment on this page for manual verification. This process typically takes between 10 minutes and 24 hours.";
  } else if (card) {
    copy =
      "Prefer SociaBuzz? Paste your unique payment code in the <strong>Sociabuzz Message</strong> box " +
      `so your MYR purchase activates <strong>automatically</strong>, or upload a receipt on ${receiptLink}.`;
  } else {
    copy =
      "Paste your unique payment code below into the <strong>Sociabuzz Message</strong> box so your MYR purchase activates <strong>automatically</strong> after payment. If you forget the code or it doesn't activate within a minute, you can still upload your receipt below for manual review.";
  }
  bodyEl.innerHTML = summary + copy;
}

function stopCardPolling() {
  if (cardPollTimer) {
    clearInterval(cardPollTimer);
    cardPollTimer = null;
  }
  cardPollAttempts = 0;
}

function startCardPolling() {
  const orderId = pendingCardOrderId;
  if (!orderId) return;
  stopCardPolling();
  cardPollTimer = setInterval(async () => {
    cardPollAttempts += 1;
    if (cardPollAttempts > CARD_POLL_MAX_ATTEMPTS) {
      stopCardPolling();
      return;
    }
    try {
      const res = await fetch(PAYGATE_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${currentSession?.access_token || ""}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "status", order_id: orderId }),
      });
      if (!res.ok) return;
      const data = await res.json();
      const status = String(data?.status || "");
      if (status === "paid") {
        stopCardPolling();
        pendingCardOrderId = "";
        showStatus("Card payment confirmed — your pass is active.", "ok");
        loadPayments();
      } else if (status === "underpaid") {
        stopCardPolling();
        pendingCardOrderId = "";
        showStatus(
          "Your card payment settled below the required amount. Please email support@openmi.space so we can review it.",
          "error",
        );
      }
    } catch {
      // keep polling on transient network errors
    }
  }, CARD_POLL_INTERVAL_MS);
}

async function startCardCheckout(planId) {
  if (!planId || !isCardPrimary(planId)) return;
  if (!currentSession?.access_token) {
    window.location.href = `/login?next=${encodeURIComponent(`/pay?plan=${planId}`)}`;
    return;
  }

  const btn = $("pay-card-btn");
  const label = btn?.textContent || "Pay by card (USD)";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Starting card checkout…";
  }

  try {
    const res = await fetch(PAYGATE_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${currentSession.access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "create_order", plan_id: planId }),
    });
    const data = await res.json();
    if (!res.ok || !data?.checkout_url) {
      showStatus(data?.message || data?.error || "Could not start card checkout.", "error");
      return;
    }

    pendingCardOrderId = String(data.order_id || "");
    awaitingCheckoutReturn = true;
    closePayConfirmModal();
    window.open(data.checkout_url, "_blank", "noopener,noreferrer");
    showStatus(
      `Complete your card payment of $${Number(data.amount_usd || 0).toFixed(2)} USD in the new tab. ` +
        `Your pass activates automatically once the payment settles.`,
      "",
    );
    startCardPolling();
  } catch (err) {
    showStatus(err.message || "Network error starting card checkout.", "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = label;
    }
  }
}

$("pay-card-btn")?.addEventListener("click", () => {
  if (pendingPlanId) startCardCheckout(pendingPlanId);
});

async function fetchPaymentIntentCode(planId) {
  const box = $("pay-intent-box");
  const codeEl = $("pay-intent-code");
  const copyBtn = $("pay-intent-copy");
  const bodyEl = $("pay-modal-body");
  if (!box || !codeEl) return;

  const isMyr = (getCurrencyState()?.currency || "MYR").toUpperCase() === "MYR";
  const supportedIntentPlans = new Set(["pass-15", "pass-30", "ultra-30", "wallet-topup"]);

  if (!isMyr) {
    requiresIntentCode = false;
    intentLoading = false;
    intentFailed = false;
    box.classList.add("hidden");
    currentIntentCode = "";
    syncPayModalBodyCopy(planId);
    syncPayModalControls();
    return;
  }

  syncPayModalBodyCopy(planId);

  if (!currentSession?.access_token || !supportedIntentPlans.has(planId)) {
    requiresIntentCode = false;
    intentLoading = false;
    intentFailed = false;
    box.classList.add("hidden");
    currentIntentCode = "";
    syncPayModalControls();
    return;
  }

  requiresIntentCode = true;
  intentLoading = true;
  intentFailed = false;
  currentIntentCode = "";
  box.classList.remove("hidden");
  codeEl.textContent = "Generating…";
  if (copyBtn) copyBtn.textContent = "Copy Code";
  syncPayModalControls();

  try {
    const res = await fetch(PAYMENTS_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${currentSession.access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "create_intent", plan_id: planId }),
    });
    const data = await res.json();
    if (res.ok && data?.intent?.code) {
      currentIntentCode = data.intent.code;
      codeEl.textContent = currentIntentCode;
      intentFailed = false;
    } else {
      intentFailed = true;
      codeEl.textContent = "Failed to generate code";
    }
  } catch {
    intentFailed = true;
    codeEl.textContent = "Network error — retry";
  } finally {
    intentLoading = false;
    syncPayModalControls();
  }
}

$("pay-intent-copy")?.addEventListener("click", async () => {
  if (intentFailed && pendingPlanId) {
    fetchPaymentIntentCode(pendingPlanId);
    return;
  }
  if (!currentIntentCode) return;
  const copyBtn = $("pay-intent-copy");
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(currentIntentCode);
    } else {
      const ta = document.createElement("textarea");
      ta.value = currentIntentCode;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    if (copyBtn) {
      copyBtn.textContent = "Copied!";
      setTimeout(() => {
        if (copyBtn && currentIntentCode) copyBtn.textContent = "Copy Code";
      }, 2000);
    }
  } catch {
    if (copyBtn) copyBtn.textContent = currentIntentCode;
  }
});

function openPayConfirmModal(url, planId = "") {
  if (!currentSession?.access_token) {
    const next = planId ? `/pay?plan=${encodeURIComponent(planId)}` : "/pay";
    window.location.href = `/login?next=${encodeURIComponent(next)}`;
    return;
  }

  const modal = $("pay-confirm-modal");
  const continueBtn = $("pay-modal-continue");
  if (!modal || !continueBtn) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }

  if (payCountdownTimer) {
    clearInterval(payCountdownTimer);
    payCountdownTimer = null;
  }

  pendingCheckoutUrl = url;
  pendingPlanId = planId;
  payCountdownRemaining = 3;
  modal.classList.remove("hidden");
  syncCardOptionVisibility(planId);
  syncPayModalControls();
  fetchPaymentIntentCode(planId);

  payCountdownTimer = setInterval(() => {
    payCountdownRemaining -= 1;
    if (payCountdownRemaining <= 0) {
      payCountdownRemaining = 0;
      clearInterval(payCountdownTimer);
      payCountdownTimer = null;
    }
    syncPayModalControls();
  }, 1000);
}

$("pay-modal-cancel")?.addEventListener("click", closePayConfirmModal);

$("pay-confirm-modal")?.addEventListener("click", (e) => {
  if (e.target === $("pay-confirm-modal")) {
    closePayConfirmModal();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("pay-confirm-modal")?.classList.contains("hidden")) {
    closePayConfirmModal();
  }
});

$("pay-modal-continue")?.addEventListener("click", () => {
  if (requiresIntentCode && !currentIntentCode) return;
  const url = pendingCheckoutUrl;
  const codeToCopy = currentIntentCode;
  if (codeToCopy) {
    navigator.clipboard?.writeText(codeToCopy).catch(() => {});
  }
  awaitingCheckoutReturn = true;
  closePayConfirmModal();
  if (url) {
    window.open(url, "_blank", "noopener,noreferrer");
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && awaitingCheckoutReturn) {
    awaitingCheckoutReturn = false;
    syncPendingCardOrders();
    loadPayments();
  }
});

function generateReceiptReference() {
  const bytes = new Uint8Array(4);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const rand = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `RCPT-${Date.now().toString(36).toUpperCase()}-${rand}`;
}

function isAutoReceiptRef(ref) {
  return /^RCPT-[A-Z0-9]+-[A-F0-9]+$/i.test(String(ref || "").trim());
}

function renderReviewBanner(requests) {
  const banner = $("review-notice-banner");
  const titleEl = $("review-notice-title");
  const bodyEl = $("review-notice-body");
  if (!banner || !titleEl || !bodyEl) return;

  const flagged = (Array.isArray(requests) ? requests : []).filter(
    (r) => r.status === "pending" && r.source === "sociabuzz_webhook",
  );
  const manualPending = (Array.isArray(requests) ? requests : []).filter(
    (r) => r.status === "pending" && r.source !== "sociabuzz_webhook",
  );

  if (flagged.length > 0) {
    const latest = flagged[0];
    const cleanReason = (latest.note || "Requires manual verification by an operator.")
      .replace(/\s*—\s*approve as pass-15 or reject/i, "");
    titleEl.textContent = "SociaBuzz payment received — operator review required";
    bodyEl.innerHTML =
      `We received your payment (ref <code class="mono">${escapeHtml(latest.reference)}</code>), ` +
      `but it could not be auto-activated yet.<br><strong>Reason:</strong> ${escapeHtml(cleanReason)}<br>` +
      `<span class="muted">An operator will review and activate or adjust your pass shortly — no need to re-upload a receipt.</span>`;
    banner.classList.remove("hidden");
  } else if (manualPending.length > 0) {
    const latest = manualPending[0];
    const refPart =
      latest.reference && !isAutoReceiptRef(latest.reference)
        ? ` (ref <code class="mono">${escapeHtml(latest.reference)}</code>)`
        : "";
    titleEl.textContent = "Payment receipt pending operator review";
    bodyEl.innerHTML =
      `Your manual receipt for <strong>${escapeHtml(latest.plan_id)}</strong>` +
      `${refPart} is in the review queue. ` +
      `Activation typically takes 10 minutes to 24 hours.`;
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }
}

function formatTokensShort(n) {
  const v = Math.max(0, Number(n) || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M tokens`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k tokens`;
  return `${Math.round(v)} tokens`;
}

function renderRequests(requests) {
  renderReviewBanner(requests);
  const list = $("requests-list");
  if (!list) return;
  if (!Array.isArray(requests) || requests.length === 0) {
    list.innerHTML = `<p class="muted" style="margin:0;">No receipt submissions yet.</p>`;
    return;
  }
  list.innerHTML = requests
    .map((r) => {
      const pillClass =
        r.status === "approved" || r.status === "converted"
          ? "pill-approved"
          : r.status === "rejected"
            ? "pill-rejected"
            : "pill-pending";
      const statusText =
        r.status === "converted"
          ? "Converted to Quota tokens"
          : r.status;
      const safeReceiptUrl =
        r.receipt_url && /^https?:\/\//i.test(String(r.receipt_url).trim())
          ? String(r.receipt_url).trim()
          : "";
      const receiptLink = safeReceiptUrl
        ? `<a href="${escapeHtml(safeReceiptUrl)}" target="_blank" rel="noopener noreferrer" class="link-btn">View receipt</a>`
        : "";
      let noteLine = "";
      if (r.status === "rejected") {
        const reason = String(r.decision_note || r.rejection_reason || r.note || "").trim();
        noteLine = `<div class="req-reason-error">Rejection reason: ${escapeHtml(reason || "Payment could not be verified. Contact support@openmi.space for details.")}</div>`;
      } else if (r.decision_note) {
        noteLine = `<div class="muted">Operator note: ${escapeHtml(r.decision_note)}</div>`;
      } else if (r.status === "pending" && r.source === "sociabuzz_webhook" && r.note) {
        noteLine = `<div class="muted">Review reason: ${escapeHtml(r.note.replace(/\s*—\s*approve as pass-15 or reject/i, ""))}</div>`;
      }

      const currState = getCurrencyState();
      const rawMyr = Number(r.amount_myr || 0);
      let amountLabel = formatFromMyr(rawMyr, currState.currency).text;
      if (r.source === "sociabuzz_webhook" && currState.currency !== "MYR") {
        amountLabel = `MYR ${rawMyr.toFixed(2)} (≈ ${amountLabel})`;
      } else if (currState.currency === "MYR") {
        amountLabel = `MYR ${rawMyr.toFixed(2)}`;
      }
      const rewardText = r.credit_granted
        ? ` · +${r.credit_granted} ${Number(r.credit_granted) === 1 ? "Coin" : "Coins"}`
        : "";
      const refSpan =
        r.reference && !isAutoReceiptRef(r.reference)
          ? ` · <span class="mono">${escapeHtml(r.reference)}</span>`
          : "";
      return `
        <div class="req-row">
          <div>
            <div><strong>${escapeHtml(r.plan_id)}</strong> · <span class="mono">${escapeHtml(amountLabel)}</span>${refSpan}</div>
            <div class="muted">Submitted ${escapeHtml(fmtDate(r.created_at))}${rewardText}</div>
            ${noteLine}
          </div>
          <div style="display:flex;align-items:center;gap:10px;">
            ${receiptLink}
            <span class="pill ${pillClass}">${escapeHtml(statusText)}</span>
          </div>
        </div>
      `;
    })
    .join("");
}

let lastRequests = [];

async function loadPayments() {
  if (!currentSession?.access_token) return;
  showStatus("");
  const discountsPromise = fetchPricingDiscounts();
  try {
    const resp = await fetch(PAYMENTS_ENDPOINT, {
      headers: { Authorization: `Bearer ${currentSession.access_token}` },
    });
    const data = await resp.json();
    if (!resp.ok) {
      showStatus(data.message || data.error || "Failed to load billing status.", "error");
      $("receipt-skeleton")?.classList.add("hidden");
      return;
    }

    const c = data.credits || {};
    const isUltra = Boolean(c.is_ultra);
    const isPaid = Boolean(c.is_paid);
    const quotaWallet = Number(c.quota_wallet ?? 0);
    const passRemaining = Number(c.pass_quota_remaining ?? 0);
    const hasPaid = Boolean(c.has_paid);
    const starterQuota = Number(c.free_starter_quota ?? window.OPENMI_CONFIG?.STARTER_TOKENS ?? 2_000_000);
    const tierEl = $("stat-tier");
    if (tierEl) {
      tierEl.textContent = isUltra ? "ULTRA" : isPaid ? "PRO" : (hasPaid && quotaWallet > 0) ? "QUOTA" : "STARTER";
      tierEl.className = `tier-badge ${isUltra || isPaid || (hasPaid && quotaWallet > 0) ? "is-paid" : "is-free"}`;
    }

    const paidPill = $("stat-paid-until");
    const activeUntil = isUltra && c.ultra_until ? c.ultra_until : c.paid_until;
    if (paidPill) {
      if (isPaid && activeUntil) {
        const dLeft = daysUntil(activeUntil);
        paidPill.textContent = `Valid until ${fmtDate(activeUntil)}${dLeft > 0 ? ` (${dLeft}d)` : ""}`;
        paidPill.className = "active-pill";
      } else if (hasPaid && quotaWallet > 0) {
        paidPill.textContent = "Never-expiring balance";
        paidPill.className = "active-pill";
      } else {
        paidPill.textContent = "Starter · no daily reset";
        paidPill.className = "active-pill is-free";
      }
    }

    let pct = 0;
    const totalTokens = Math.max(0, (isPaid ? passRemaining : 0) + quotaWallet);
    if (isPaid && Number(c.pass_quota_total ?? 0) > 0) {
      pct = Math.max(0, Math.min(100, Math.round((passRemaining / Number(c.pass_quota_total)) * 100)));
    } else if (!hasPaid) {
      pct = Math.max(0, Math.min(100, Math.round((quotaWallet / Math.max(1, starterQuota)) * 100)));
    } else {
      pct = quotaWallet > 0 ? 100 : 0;
    }
    if ($("stat-daily")) {
      $("stat-daily").textContent = formatTokensShort(totalTokens);
    }
    if ($("stat-daily-pct")) {
      $("stat-daily-pct").textContent = `(${pct}% left)`;
    }
    const coins = Number(c.wallet_credit ?? 0);
    if ($("stat-wallet")) {
      $("stat-wallet").textContent = `${coins} ${coins === 1 ? "Coin" : "Coins"}`;
    }

    const paused = Boolean(data.topup_paused);
    $("paused-banner")?.classList.toggle("hidden", !paused);
    $("receipt-form")?.classList.toggle("hidden", paused);

    await discountsPromise;

    lastRequests = data.requests || [];
    renderPlans(data.plans || DEFAULT_PLANS, data.payment_link || DEFAULT_PAYMENT_LINK, paused);
    renderRequests(lastRequests);
    syncAmountWithPlan(true);

    $("receipt-skeleton")?.classList.add("hidden");
    $("signed-in-view")?.classList.remove("hidden");
    if (!paused) {
      mountTurnstile("turnstile-pay");
    }
  } catch (err) {
    $("receipt-skeleton")?.classList.add("hidden");
    showStatus(err.message || "Network error loading billing data.", "error");
  }
}

function syncAmountWithPlan(force = false) {
  const selectEl = $("plan-select");
  const input = $("amount-input");
  if (!selectEl || !input) return;
  const planId = selectEl.value;
  const currState = getCurrencyState();
  const labelEl = $("amount-label");

  if (planId === "wallet-topup") {
    const conv = convertFromMyr(1, currState.currency);
    const curr = conv.currency;
    const isZeroDec = isZeroDecimalCurrency(curr);
    if (labelEl) labelEl.textContent = `Amount Paid (${curr})`;
    input.step = isZeroDec ? "1" : "0.01";
    input.min = isZeroDec ? "1" : "0.01";
    input.placeholder = isZeroDec ? "0" : "0.00";
    if (force) {
      input.value = "";
    }
    return;
  }

  const plan = loadedPlans.find((p) => p.id === planId);
  if (!plan) return;
  const conv = convertFromMyr(effectivePlanPriceMyr(plan), currState.currency);
  const curr = conv.currency;
  const isZeroDec = isZeroDecimalCurrency(curr);
  // Match formatMoney() rounding for USD >= 1 so "$7" auto-fills "7.00" instead of "6.95"
  const displayedAmount =
    isZeroDec || (curr === "USD" && conv.amount >= 1)
      ? Math.round(conv.amount)
      : conv.amount;
  const formattedVal = isZeroDec ? String(displayedAmount) : displayedAmount.toFixed(2);
  const minVal = isZeroDec
    ? String(Math.max(1, Math.floor(displayedAmount * 0.95)))
    : Math.max(0.01, displayedAmount * 0.95).toFixed(2);

  if (labelEl) labelEl.textContent = `Amount Paid (${curr})`;

  input.step = isZeroDec ? "1" : "0.01";
  input.min = minVal;
  input.placeholder = formattedVal;
  if (force || !input.value) {
    input.value = formattedVal;
  }
}

$("plan-select")?.addEventListener("change", () => syncAmountWithPlan(true));

$("receipt-file")?.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  const box = $("receipt-upload-box");
  const nameEl = $("receipt-file-name");
  const metaEl = $("receipt-file-meta");
  if (!box || !nameEl || !metaEl) return;
  if (file) {
    const kb = Math.max(1, Math.round(file.size / 1024));
    const sizeLabel = kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`;
    nameEl.textContent = file.name;
    metaEl.textContent = `${sizeLabel} · Ready to upload`;
    box.classList.add("has-file");
  } else {
    nameEl.textContent = "Choose a receipt screenshot or PDF";
    metaEl.textContent = "PNG, JPEG, WEBP, or PDF up to 5 MB";
    box.classList.remove("has-file");
  }
});

$("receipt-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentSession?.access_token) return;
  showStatus("");

  const fileInput = $("receipt-file");
  const file = fileInput.files?.[0];
  if (!file) {
    showStatus("Please attach your receipt file.", "error");
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    showStatus("Receipt file must be 5 MB or smaller.", "error");
    return;
  }

  const currState = getCurrencyState();
  const localAmount = Number($("amount-input").value.trim());
  if (!Number.isFinite(localAmount) || localAmount <= 0) {
    showStatus("Please enter a valid payment amount greater than 0.", "error");
    return;
  }
  const conv = convertFromMyr(1, currState.currency);
  const activeCurr = conv.currency;
  const amountMyr = Math.round(convertToMyr(localAmount, activeCurr) * 100) / 100;
  const rawNote = $("note-input").value.trim();
  const noteWithCurrency = activeCurr === "MYR"
    ? rawNote
    : `[Paid ${formatMoney(localAmount, activeCurr)}]${rawNote ? " " + rawNote : ""}`;

  const captchaRequired = await fetchCaptchaEnabled();
  const tsToken = captchaRequired ? getTurnstileToken("turnstile-pay") : "";
  if (captchaRequired && !tsToken) {
    mountTurnstile("turnstile-pay");
    showStatus("Please complete the verification check above, then click Submit Receipt again.", "error");
    return;
  }

  const refInput = $("ref-input");
  const reference = refInput?.value?.trim() || generateReceiptReference();

  const fd = new FormData();
  fd.append("plan_id", $("plan-select").value);
  fd.append("amount_myr", String(amountMyr));
  fd.append("reference", reference);
  fd.append("note", noteWithCurrency.slice(0, 500));
  fd.append("receipt", file);
  fd.append("turnstile_token", tsToken);

  const btn = $("submit-btn");
  btn.disabled = true;
  btn.textContent = "Uploading…";

  try {
    const resp = await fetch(PAYMENTS_ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${currentSession.access_token}` },
      body: fd,
    });
    const data = await resp.json();
    if (!resp.ok) {
      showStatus(data.message || data.error || "Upload failed.", "error");
      return;
    }
    if (refInput) refInput.value = "";
    $("note-input").value = "";
    fileInput.value = "";
    fileInput.dispatchEvent(new Event("change"));
    showStatus("Receipt submitted! Your pass will activate once approved by the operator.", "ok");
    await loadPayments();
  } catch (err) {
    showStatus(err.message || "Network error uploading receipt.", "error");
  } finally {
    resetTurnstile("turnstile-pay");
    btn.disabled = false;
    btn.textContent = "Submit Receipt for Approval →";
  }
});

$("btn-signout")?.addEventListener("click", async () => {
  await supabase.auth.signOut();
  window.location.reload();
});

function renderAuth(session) {
  currentSession = session;
  if (session?.user) {
    $("signed-out-view")?.classList.add("hidden");
    $("account-bar")?.classList.remove("hidden");
    if ($("user-email")) $("user-email").textContent = session.user.email || session.user.id;
    // Keep #signed-in-view hidden until loadPayments() finishes if #receipt-skeleton exists
    if (!$("receipt-skeleton")) {
      $("signed-in-view")?.classList.remove("hidden");
      mountTurnstile("turnstile-pay");
    }
    loadPayments();
    fetchCardAvailability();
    syncPendingCardOrders();
  } else {
    $("receipt-skeleton")?.classList.add("hidden");
    $("signed-in-view")?.classList.add("hidden");
    $("account-bar")?.classList.add("hidden");
    $("signed-out-view")?.classList.remove("hidden");
    renderPlans(DEFAULT_PLANS, DEFAULT_PAYMENT_LINK, false);
    fetchPricingDiscounts().then(() => {
      if (currentSession) return;
      renderPlans(loadedPlans, lastPaymentLink, lastPaused);
      syncAmountWithPlan(true);
    });
  }
}

async function hydrateModelWeightsTable() {
  const tbody = $("model-weights-tbody");
  if (!tbody) return;
  try {
    const resp = await fetch(`${SUPABASE_URL}/functions/v1/models`);
    if (!resp.ok) return;
    const payload = await resp.json();
    const list = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.models)
        ? payload.models
        : Array.isArray(payload?.data)
          ? payload.data
          : null;
    if (!Array.isArray(list) || list.length === 0) return;
    tbody.innerHTML = list
      .map((m) => {
        const name = m.display_name || m.label || m.id;
        const isFreeUnlimited = m.free_unlimited === true;
        const mult = isFreeUnlimited ? 0 : Number(m.token_multiplier ?? 1);
        const ctxNum = Number(m.context_window) || 128000;
        const ctxLabel = ctxNum >= 1000 ? `${Math.round(ctxNum / 1000)}k` : String(ctxNum);
        const tierLabel = m.ultra_only
          ? "Ultra"
          : m.paid_only
            ? "Pro"
            : isFreeUnlimited || mult === 0
              ? "Free / Starter"
              : "Starter / Pro";
        return `
          <tr>
            <td><strong>${escapeHtml(name)}</strong> <span class="muted mono">${escapeHtml(m.id)}</span></td>
            <td>${escapeHtml(tierLabel)}</td>
            <td class="mono">${escapeHtml(ctxLabel)}</td>
          </tr>
        `;
      })
      .join("");
  } catch (_) {
    // Keep static fallback rows already rendered in HTML
  }
}

// Initialize country/currency detection & mount topbar selector
initCurrency();
mountCountrySelector($("country-selector-slot"), () => {
  renderPlans(loadedPlans, lastPaymentLink, lastPaused);
  if (lastRequests.length > 0) renderRequests(lastRequests);
  syncAmountWithPlan(true);
});

// Render default plans immediately so the page never flashes empty
renderPlans(DEFAULT_PLANS, DEFAULT_PAYMENT_LINK, false);
hydrateModelWeightsTable();

supabase.auth.onAuthStateChange((_event, session) => {
  renderAuth(session);
});

const { data } = await supabase.auth.getSession();
renderAuth(data.session);
