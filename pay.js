import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { mountTurnstile, getTurnstileToken, resetTurnstile } from "/turnstile.js?v=20261205a";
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
const DEFAULT_PAYMENT_LINK = "https://sociabuzz.com/minetallestmc/tribe";

const DEFAULT_PLANS = [
  {
    id: "pass-30",
    name: "30-day pass",
    price_myr: 29,
    days: 30,
    bundle_units: 50_000_000,
    upfront_credit: 0,
  },
  {
    id: "pass-15",
    name: "15-day pass",
    price_myr: 14.99,
    days: 15,
    bundle_units: 25_000_000,
    upfront_credit: 0,
  },
  {
    id: "ultra-30",
    name: "Ultra",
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

function showStatus(msg, kind = "") {
  const el = $("status-msg");
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.textContent = msg;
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

function renderPlans(plans, paymentLink, paused) {
  const source = Array.isArray(plans) && plans.length > 0 ? plans : DEFAULT_PLANS;
  // Ensure pass-30, pass-15, and ultra-30 are always available even if backend hasn't migrated yet
  const byId = new Map(DEFAULT_PLANS.map((p) => [p.id, { ...p }]));
  source.forEach((p) => {
    if (p && p.id) byId.set(p.id, { ...(byId.get(p.id) || {}), ...p });
  });

  const pass30 = byId.get("pass-30");
  const pass15 = byId.get("pass-15");
  const ultra30 = byId.get("ultra-30");
  const ordered = [pass30, pass15, ultra30].filter(Boolean);

  loadedPlans = ordered;
  lastPaymentLink = paymentLink;
  lastPaused = paused;

  const is15Day = selectedPassId === "pass-15" && Boolean(pass15);
  const activePass = is15Day ? pass15 : pass30;
  const currState = getCurrencyState();
  const passPrice = formatFromMyr(activePass.price_myr, currState.currency);
  const ultraPrice = formatFromMyr(ultra30.price_myr, currState.currency);
  const freePriceRaw = formatFromMyr(0, currState.currency).text;
  const freePriceText = freePriceRaw.replace(/([.,]00)(?=\s|$)/, "");

  // Real savings of one 30-day pass vs two 15-day passes
  const savingsMyr = Math.max(0, (pass15?.price_myr || 0) * 2 - (pass30?.price_myr || 0));
  const savingsFormatted = savingsMyr > 0 ? formatFromMyr(savingsMyr, currState.currency).text : "";

  // Render top-level 30-day / 15-day pass switch
  const switchSlot = $("billing-switch-slot");
  if (switchSlot) {
    switchSlot.innerHTML = `
      <div class="billing-switch" role="tablist" aria-label="Pass duration">
        <button type="button" role="tab" aria-selected="${is15Day}" class="billing-switch-btn${is15Day ? " is-active" : ""}" data-pass-toggle="pass-15">
          15-day pass
        </button>
        <button type="button" role="tab" aria-selected="${!is15Day}" class="billing-switch-btn${!is15Day ? " is-active" : ""}" data-pass-toggle="pass-30">
          30-day pass
        </button>
      </div>
      <p class="billing-switch-caption">Choose a 15-day or 30-day one-time pass. No auto-renewal.</p>
    `;

    switchSlot.querySelectorAll("[data-pass-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextId = btn.getAttribute("data-pass-toggle");
        if (nextId && nextId !== selectedPassId) {
          selectedPassId = nextId;
          renderPlans(loadedPlans, lastPaymentLink, lastPaused);
        }
      });
    });
  }

  const safePaymentLink = /^https?:\/\//i.test(String(paymentLink || "").trim())
    ? String(paymentLink).trim()
    : "#";
  const passCta = paused
    ? `<button type="button" class="btn btn-secondary plan-cta" disabled>Paused</button>`
    : `<a href="${escapeHtml(safePaymentLink)}" target="_blank" rel="noopener noreferrer" class="btn btn-featured plan-cta" data-select-plan="${escapeHtml(activePass.id)}">Buy ${escapeHtml(activePass.days)}d Pass</a>`;

  const ultraCta = paused
    ? `<button type="button" class="btn btn-secondary plan-cta" disabled>Paused</button>`
    : `<a href="${escapeHtml(safePaymentLink)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary plan-cta" data-select-plan="${escapeHtml(ultra30.id)}">Buy Ultra</a>`;

  const freeCard = `
    <article class="plan-card">
      <div class="plan-head">
        <h2 class="plan-title">Free</h2>
      </div>
      <div class="plan-price-block">
        <div class="plan-price-row">
          <span class="plan-price">${escapeHtml(freePriceText)}</span>
          <span class="plan-period">/ one-time</span>
        </div>
      </div>
      <a href="/dashboard" class="btn btn-secondary plan-cta">Start free</a>
      ${renderFeatureList([
        "1M starter tokens (one-time)",
        "Gemini 2.5 Flash, GPT-4.1 Mini, DeepSeek V3",
        "Unlimited local & cloud BYOK (0 quota used)",
      ])}
    </article>
  `;

  const passBundleLabel = is15Day ? "25M weighted tokens (15d)" : "50M weighted tokens (30d)";

  const passCard = `
    <article class="plan-card is-popular">
      <div class="plan-head">
        <h2 class="plan-title">Paid Pass</h2>
        <span class="plan-kicker">Popular</span>
      </div>
      <div class="plan-price-block">
        <div class="plan-price-row">
          <span class="plan-price">${escapeHtml(passPrice.text)}</span>
          <span class="plan-period">/ ${activePass.days}d</span>
        </div>
      </div>
      ${passCta}
      ${renderFeatureList([
        passBundleLabel,
        "Claude Sonnet 4.5, GPT-4.1, Gemini 2.5 Pro, DeepSeek R1",
        "Works on Terminal CLI, Android & Web Studio",
        "One-time · stacks with existing balance",
      ])}
    </article>
  `;

  const ultraCard = `
    <article class="plan-card">
      <div class="plan-head">
        <h2 class="plan-title">Ultra</h2>
      </div>
      <div class="plan-price-block">
        <div class="plan-price-row">
          <span class="plan-price">${escapeHtml(ultraPrice.text)}</span>
          <span class="plan-period">/ ${ultra30.days}d</span>
        </div>
      </div>
      ${ultraCta}
      ${renderFeatureList([
        "200M weighted tokens (30d)",
        "Claude Sonnet 4.5, GPT-4.1, Gemini 2.5 Pro, DeepSeek R1",
        "Higher concurrency & priority routing",
        "One-time · stacks with existing balance",
      ])}
    </article>
  `;

  const grid = $("plans-grid");
  if (grid) {
    grid.innerHTML = freeCard + passCard + ultraCard;

    // Clicking a pass button requires authentication, then opens the Sociabuzz confirmation modal
    grid.querySelectorAll("[data-select-plan]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.preventDefault();
        const planId = el.getAttribute("data-select-plan");
        if (!currentSession?.access_token) {
          const next = planId ? `/pay?plan=${encodeURIComponent(planId)}` : "/pay";
          window.location.href = `/login?next=${encodeURIComponent(next)}`;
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
          const info = formatFromMyr(p.price_myr, currState.currency);
          const priceLabel = info.text;
          const bundleM = ((Number(p.bundle_units) || 0) / 1_000_000).toFixed(1).replace(/\.0$/, "");
          return `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (${escapeHtml(priceLabel)} · ${bundleM}M tokens)</option>`;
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
    if (bodyEl) {
      bodyEl.innerHTML =
        "Please enter the exact amount in your local currency. Once the transaction is complete, submit your receipt or proof of payment on this page for manual verification. This process typically takes between 10 minutes and 24 hours.";
    }
    syncPayModalControls();
    return;
  }

  if (bodyEl) {
    bodyEl.innerHTML =
      "Paste your unique payment code below into the <strong>Sociabuzz Message</strong> box so your MYR purchase activates <strong>automatically</strong> after payment. If you forget the code or it doesn't activate within a minute, you can still upload your receipt below for manual review.";
  }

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
    loadPayments();
  }
});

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
    titleEl.textContent = "Payment receipt pending operator review";
    bodyEl.innerHTML =
      `Your manual receipt for <strong>${escapeHtml(latest.plan_id)}</strong> ` +
      `(ref <code class="mono">${escapeHtml(latest.reference)}</code>) is in the review queue. ` +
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
        ? ` · +${r.credit_granted} ${Number(r.credit_granted) === 1 ? "Reward" : "Rewards"}`
        : "";
      return `
        <div class="req-row">
          <div>
            <div><strong>${escapeHtml(r.plan_id)}</strong> · <span class="mono">${escapeHtml(amountLabel)}</span> · <span class="mono">${escapeHtml(r.reference)}</span></div>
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
    const starterQuota = Number(c.free_starter_quota ?? 1_000_000);
    const tierEl = $("stat-tier");
    if (tierEl) {
      tierEl.textContent = isUltra ? "ULTRA" : isPaid ? "PAID" : (hasPaid && quotaWallet > 0) ? "QUOTA" : "FREE";
      tierEl.className = `tier-badge ${isPaid || (hasPaid && quotaWallet > 0) ? "is-paid" : "is-free"}`;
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
    const rewards = Number(c.wallet_credit ?? 0);
    if ($("stat-wallet")) {
      $("stat-wallet").textContent = `${rewards} ${rewards === 1 ? "Reward" : "Rewards"}`;
    }

    const paused = Boolean(data.topup_paused);
    $("paused-banner")?.classList.toggle("hidden", !paused);
    $("receipt-form")?.classList.toggle("hidden", paused);

    lastRequests = data.requests || [];
    renderPlans(data.plans || DEFAULT_PLANS, data.payment_link || DEFAULT_PAYMENT_LINK, paused);
    renderRequests(lastRequests);
    syncAmountWithPlan(true);

    $("receipt-skeleton")?.classList.add("hidden");
    $("signed-in-view")?.classList.remove("hidden");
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
  const conv = convertFromMyr(plan.price_myr, currState.currency);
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

  const fd = new FormData();
  fd.append("plan_id", $("plan-select").value);
  fd.append("amount_myr", String(amountMyr));
  fd.append("reference", $("ref-input").value.trim());
  fd.append("note", noteWithCurrency.slice(0, 500));
  fd.append("receipt", file);
  fd.append("turnstile_token", getTurnstileToken("turnstile-pay"));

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
    $("ref-input").value = "";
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
    }
    loadPayments();
  } else {
    $("receipt-skeleton")?.classList.add("hidden");
    $("signed-in-view")?.classList.add("hidden");
    $("account-bar")?.classList.add("hidden");
    $("signed-out-view")?.classList.remove("hidden");
    renderPlans(DEFAULT_PLANS, DEFAULT_PAYMENT_LINK, false);
  }
}

async function hydrateModelWeightsTable() {
  const tbody = $("model-weights-tbody");
  if (!tbody) return;
  try {
    const resp = await fetch(`${SUPABASE_URL}/functions/v1/models`);
    if (!resp.ok) return;
    const list = await resp.json();
    if (!Array.isArray(list) || list.length === 0) return;
    tbody.innerHTML = list
      .map((m) => {
        const name = m.display_name || m.label || m.id;
        const mult = Number(m.token_multiplier ?? 1);
        const ctxNum = Number(m.context_window) || 128000;
        const ctxLabel = ctxNum >= 1000 ? `${Math.round(ctxNum / 1000)}k` : String(ctxNum);
        const tierLabel = m.ultra_only ? "Ultra" : m.paid_only ? "Paid / Ultra" : "Free / Paid";
        return `
          <tr>
            <td><strong>${escapeHtml(name)}</strong> <span class="muted mono">${escapeHtml(m.id)}</span></td>
            <td>${escapeHtml(tierLabel)}</td>
            <td class="mono">${escapeHtml(ctxLabel)}</td>
            <td class="mono"><strong>${mult}×</strong></td>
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
mountTurnstile("turnstile-pay");
