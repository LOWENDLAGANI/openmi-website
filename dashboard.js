import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { fetchCaptchaEnabled, mountTurnstile, getTurnstileToken, resetTurnstile } from "/turnstile.js?v=20261223a";
import {
  initCurrency,
  getCurrencyState,
  formatFromMyr,
  formatFromUsd,
  formatExactMoney,
  mountCountrySelector,
} from "./currency.js";

const SUPABASE_URL = "https://umjlmqeghfrfpduhkits.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_5VfWWlMRio4X-dCfq8IZnw_oYPbh6db";
const CREDITS_ENDPOINT = `${SUPABASE_URL}/functions/v1/credits`;
const MODELS_ENDPOINT = `${SUPABASE_URL}/functions/v1/models`;
const MODEL_POLICIES_ENDPOINT = `${SUPABASE_URL}/rest/v1/rpc/get_model_agent_policies`;
const REDEEM_ENDPOINT = `${SUPABASE_URL}/functions/v1/redeem`;
const CLAIM_STARTER_ENDPOINT = `${SUPABASE_URL}/functions/v1/claim-starter`;
const REFERRALS_ENDPOINT = `${SUPABASE_URL}/functions/v1/referrals`;
const QUICK_LOGIN_ISSUE_ENDPOINT = `${SUPABASE_URL}/functions/v1/quick-login/issue`;
const DISCOUNTS_ENDPOINT = `${SUPABASE_URL}/functions/v1/discounts`;
const TRACK_ENDPOINT = `${SUPABASE_URL}/functions/v1/track`;
const PROXY_DASHBOARD_ENDPOINT = `${SUPABASE_URL}/functions/v1/proxy-dashboard`;
const REF_STORAGE_KEY = "openmi_pending_ref_code";
const DEVICE_ID_STORAGE_KEY = "openmi_client_device_id";
const CLAIM_PLATFORM_STORAGE_KEY = "openmi_claim_platform";

// Preserve legacy `/?code=XXXX-XXXX` device-login links by forwarding directly to `/verify`,
// while leaving Supabase OAuth PKCE `?code=<uuid>` callbacks untouched for supabase-js.
const initialParams = new URLSearchParams(window.location.search);
const initialDeviceId = (initialParams.get("device_id") || "").trim();
if (initialDeviceId.length >= 8 && initialDeviceId.length <= 256) {
  try {
    sessionStorage.setItem(DEVICE_ID_STORAGE_KEY, initialDeviceId);
  } catch (_) {}
}
const initialPlatform = (initialParams.get("platform") || "").trim().toLowerCase();
if (["web", "android", "desktop", "cli"].includes(initialPlatform)) {
  try {
    sessionStorage.setItem(CLAIM_PLATFORM_STORAGE_KEY, initialPlatform);
  } catch (_) {}
}
const initialCode = (initialParams.get("code") || "").trim();
if (/^[A-Z0-9]{4}-?[A-Z0-9]{4}$/i.test(initialCode)) {
  window.location.replace(`/verify${window.location.search}`);
}
const initialRef = (initialParams.get("ref") || "").trim().toUpperCase();
if (initialRef) {
  try {
    localStorage.setItem(REF_STORAGE_KEY, initialRef);
  } catch (_) {}
}

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

const $ = (id) => document.getElementById(id);

let currentSession = null;
let currentCredits = null;
let loadedModels = [];
let pricingDiscounts = {};
let discountFetchSeq = 0;

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function fmtContext(n) {
  const v = Number(n) || 128000;
  return v >= 1000 ? `${Math.round(v / 1000)}k` : String(v);
}

function fmtDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function fmtDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtCountdown(iso) {
  if (!iso) return "";
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return "now";
  const totalMins = Math.ceil(ms / 60000);
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function setError(msg) {
  const el = $("global-error");
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  const hasNextStep = /try again|refresh|sign in|support@openmi\.space/i.test(msg);
  el.textContent = hasNextStep ? msg : `${msg} Click Refresh to try again, or email support@openmi.space.`;
  el.classList.remove("hidden");
}

(function initOnboardingCard() {
  const card = $("onboarding-card");
  const btn = $("btn-dismiss-onboarding");
  if (!card) return;
  try {
    if (localStorage.getItem("openmi_onboarding_dismissed") === "1") {
      card.classList.add("hidden");
    }
  } catch (_) {}
  btn?.addEventListener("click", () => {
    card.classList.add("hidden");
    try {
      localStorage.setItem("openmi_onboarding_dismissed", "1");
    } catch (_) {}
  });
})();

function renderServiceStatus(aiEnabled) {
  const chip = $("service-status-chip");
  const label = $("service-status-label");
  if (!chip || !label) return;
  chip.classList.remove("is-online", "is-paused");
  if (aiEnabled === false) {
    chip.classList.add("is-paused");
    label.textContent = "AI Service: Paused";
  } else {
    chip.classList.add("is-online");
    label.textContent = "AI Service: Operational";
  }
}

function formatTokens(n) {
  const v = Math.max(0, Number(n) || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M tokens`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k tokens`;
  return `${Math.round(v)} tokens`;
}

function renderCredits(c) {
  currentCredits = c;
  const isPaid = Boolean(c.is_paid || c.is_ultra);
  const wallet = Number(c.wallet_credit ?? 0);
  const hasPaid = Boolean(c.has_paid);
  const defaultStarter = window.OPENMI_CONFIG?.STARTER_TOKENS ?? 2_000_000;
  const starterQuota = Number(c.free_starter_quota ?? defaultStarter);
  const starterLabel = starterQuota >= 1_000_000
    ? `${+(starterQuota / 1_000_000).toFixed(1)}M`
    : starterQuota.toLocaleString();
  const quotaUsed = Number(c.daily_quota_used ?? 0);
  const quotaLimit = Number(c.daily_quota_limit ?? (isPaid ? 50_000_000 : 0));
  const passRemaining = Number(c.pass_quota_remaining ?? Math.max(0, quotaLimit - quotaUsed));
  const passTotal = Number(c.pass_quota_total ?? quotaLimit);
  const quotaWallet = Number(c.quota_wallet ?? 0);
  const debtUnits = Number(c.debt_units ?? 0);

  renderServiceStatus(c.ai_enabled !== false);

  // Tier badges & CTA
  const tierText = isPaid ? "PRO" : (hasPaid && quotaWallet > 0) ? "QUOTA" : "STARTER";
  const tierClass = isPaid || (hasPaid && quotaWallet > 0) ? "badge badge-paid" : "badge badge-free";
  if ($("sidebar-tier")) {
    $("sidebar-tier").textContent = tierText;
    $("sidebar-tier").className = tierClass;
  }
  if ($("metric-tier-badge")) {
    $("metric-tier-badge").textContent = tierText;
    $("metric-tier-badge").className = tierClass;
  }
  if ($("btn-upgrade-cta")) {
    $("btn-upgrade-cta").textContent = isPaid ? "Extend Pro" : "Upgrade to Pro";
  }
  const isAdFree = isPaid || hasPaid;
  window.OpenmiAds?.setAdFree?.(isAdFree);
  $("btn-free-refill-cta")?.classList.toggle("hidden", isAdFree);
  if (!isAdFree) {
    window.OpenmiAds?.mount?.($("dashboard-bottom-ad"));
  }

  const starterPct = Math.max(0, Math.min(100, Math.round((Math.max(0, quotaWallet) / Math.max(1, starterQuota)) * 100)));
  const passPct = passTotal > 0
    ? Math.max(0, Math.min(100, Math.round((Math.max(0, passRemaining) / Math.max(1, passTotal)) * 100)))
    : 0;
  const totalAvailableTokens = Math.max(0, (isPaid ? passRemaining : 0) + quotaWallet);

  const activeUntil = c.ultra_until || c.paid_until;
  const paidNote = isPaid && activeUntil
    ? `Pro until ${fmtDate(activeUntil)}`
    : hasPaid && quotaWallet > 0
      ? `Quota · ${formatTokens(quotaWallet)}`
      : quotaWallet > 0
        ? `Starter · ${starterPct}% left`
        : "Starter quota finished";
  if ($("sidebar-paid-until")) $("sidebar-paid-until").textContent = paidNote;

  // Card 1: Token Balance (exact tokens + percentage bar)
  const tokBar = $("bar-daily-tokens");
  const tokTrack = tokBar?.parentElement;
  if (isPaid && passTotal > 0) {
    $("metric-daily-tokens").textContent = formatTokens(totalAvailableTokens);
    if (tokTrack) tokTrack.style.display = "";
    tokBar.style.width = `${passPct}%`;
    tokBar.className = `progress-fill${passPct === 0 ? " is-danger" : passPct <= 20 ? " is-warn" : ""}`;
    $("metric-token-sub").textContent =
      passRemaining === 0
        ? quotaWallet > 0
          ? "Pass bundle used · drawing from Quota wallet"
          : "Pass bundle exhausted · renew or upgrade"
        : `${passPct}% of pass bundle remaining`;
  } else if (!hasPaid) {
    const rem = Math.max(0, quotaWallet);
    $("metric-daily-tokens").textContent = formatTokens(rem);
    if (tokTrack) tokTrack.style.display = "";
    tokBar.style.width = `${starterPct}%`;
    tokBar.className = `progress-fill${rem === 0 ? " is-danger" : starterPct <= 20 ? " is-warn" : ""}`;
    $("metric-token-sub").textContent =
      rem === 0
        ? "One-time free starter finished"
        : `${starterPct}% of ${starterLabel} starter left (no daily reset)`;
  } else {
    const hasBalance = quotaWallet > 0 && debtUnits === 0;
    const paygPct = hasBalance ? 100 : 0;
    $("metric-daily-tokens").textContent = formatTokens(quotaWallet);
    if (tokTrack) tokTrack.style.display = "";
    tokBar.style.width = `${paygPct}%`;
    tokBar.className = `progress-fill${!hasBalance ? " is-danger" : ""}`;
    $("metric-token-sub").textContent =
      debtUnits > 0
        ? "Overage balance pending · settle via Pricing"
        : hasBalance
          ? "Never-expiring Quota balance active"
          : "No quota left · upgrade to Pro";
  }

  // Card 2: Plan & Expiry (distinct from token count)
  if (isPaid && activeUntil) {
    $("metric-quota-wallet").textContent = "Pro Pass";
    $("metric-token-pct").textContent = "Active";
    $("metric-reset-countdown").textContent = `Valid until ${fmtDate(activeUntil)}`;
  } else if (debtUnits > 0) {
    $("metric-quota-wallet").textContent = "Overdue";
    $("metric-token-pct").textContent = "Action needed";
    $("metric-reset-countdown").textContent = "Upgrade or settle overage on Pricing";
  } else if (hasPaid && quotaWallet > 0) {
    $("metric-quota-wallet").textContent = "Pay-As-You-Go";
    $("metric-token-pct").textContent = "No expiry";
    $("metric-reset-countdown").textContent = "Never-expiring balance for standard models · Pass unlocks paid models";
  } else {
    $("metric-quota-wallet").textContent = "Starter";
    $("metric-token-pct").textContent = quotaWallet > 0 ? "Active" : "Empty";
    $("metric-reset-countdown").textContent = "Free models only · BYOK uses 0 Openmi tokens";
  }

  const cost30 = Number(c.pass_30_coin_cost ?? 29);
  $("metric-max-steps").textContent = `${wallet} ${wallet === 1 ? "Coin" : "Coins"}`;
  $("metric-wallet-line").textContent =
    wallet >= cost30
      ? "Ready to convert into a Pro Pass below"
      : "Earn via promo codes or convert Wallet Coins to pass days";

  // Wallet Coins -> Pass conversion panel
  const cost15 = Number(c.pass_15_coin_cost ?? 15);
  const walletBadge = $("convert-wallet-badge");
  if (walletBadge) walletBadge.textContent = `${wallet} ${wallet === 1 ? "Coin" : "Coins"}`;

  const updateConvertCard = (suffix, cost) => {
    const costEl = $(`convert-cost-${suffix}`);
    const barEl = $(`convert-bar-${suffix}`);
    const btnEl = $(`btn-convert-${suffix}`);
    const topupEl = $(`link-topup-${suffix}`);
    if (costEl) costEl.textContent = `${cost} Coins`;
    const pct = cost > 0 ? Math.min(100, Math.round((wallet / cost) * 100)) : 100;
    if (barEl) barEl.style.width = `${pct}%`;
    const shortBy = Math.max(0, cost - wallet);
    if (shortBy === 0) {
      if (btnEl) btnEl.disabled = false;
      if (topupEl) topupEl.style.display = "none";
    } else {
      if (btnEl) btnEl.disabled = true;
      if (topupEl) topupEl.style.display = "";
    }
  };
  updateConvertCard("15", cost15);
  updateConvertCard("30", cost30);

  // Reveal dashboard now that real data is populated
  $("dashboard-skeleton")?.classList.add("hidden");
  $("usage-section")?.classList.remove("hidden");
  $("sidebar-account")?.classList.remove("hidden");
  renderStarterClaimCard(c, starterLabel);
  mountTurnstile("turnstile-redeem");

  renderModels();
}

function starterDenialExplanation(reason) {
  switch (reason) {
    case "disposable_email":
      return "Your account is active, but disposable/temporary email addresses are not eligible for free starter tokens. You can still use Openmi with your own API key (BYOK) or upgrade to Pro.";
    case "email_already_claimed":
    case "oauth_already_claimed":
      return "Your account is active, but free starter tokens were already claimed with this email or linked account. You can still use Openmi with your own API key (BYOK) or upgrade to Pro.";
    case "device_limit_reached":
      return "Your account is active, but free starter tokens have already been claimed on this device. You can still use Openmi with your own API key (BYOK) or upgrade to Pro.";
    case "ip_limit_reached":
      return "Your account is active, but too many free starter token claims were recently made from this network. You can still use Openmi with your own API key (BYOK) or upgrade to Pro.";
    default:
      return "Your account is active, but free starter tokens could not be granted for this account. You can still use Openmi with your own API key (BYOK) or upgrade to Pro.";
  }
}

function renderStarterClaimCard(c, starterLabel) {
  const card = $("starter-claim-card");
  if (!card) return;
  const granted = Boolean(c.starter_quota_granted) || c.starter_quota_status === "granted";
  if (granted) {
    card.classList.add("hidden");
    return;
  }

  const status = String(c.starter_quota_status || "unclaimed");
  const titleEl = $("starter-claim-title");
  const badgeEl = $("starter-claim-badge");
  const descEl = $("starter-claim-desc");
  const claimActions = $("starter-claim-actions");
  const deniedActions = $("starter-denied-actions");
  const tsEl = $("turnstile-starter");
  const btn = $("btn-claim-starter");

  card.classList.remove("hidden");

  if (status === "denied") {
    if (titleEl) titleEl.textContent = "Starter Tokens Unavailable";
    if (badgeEl) {
      badgeEl.textContent = "BYOK / Pro";
      badgeEl.className = "badge badge-free";
    }
    if (descEl) {
      descEl.style.color = "var(--ink-muted)";
      descEl.textContent = starterDenialExplanation(String(c.starter_quota_denied_reason || ""));
    }
    claimActions?.classList.add("hidden");
    deniedActions?.classList.remove("hidden");
    if (tsEl) tsEl.style.display = "none";
    return;
  }

  if (titleEl) titleEl.textContent = `Claim Your ${starterLabel} Free Starter Tokens`;
  if (badgeEl) {
    badgeEl.textContent = "One-time";
    badgeEl.className = "badge badge-paid";
  }
  if (descEl) {
    descEl.style.color = "var(--ink-muted)";
    descEl.textContent = `Complete the quick verification check below to unlock your one-time ${starterLabel} free starter tokens.`;
  }
  if (btn) btn.textContent = `Claim ${starterLabel} Tokens`;
  claimActions?.classList.remove("hidden");
  deniedActions?.classList.add("hidden");
  if (tsEl) tsEl.style.display = "";
  mountTurnstile("turnstile-starter");
}

async function computeWebDeviceId() {
  try {
    const passed = sessionStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (passed && passed.length >= 8) return passed;
  } catch (_) {}

  // Derive a stable hardware/browser fingerprint so incognito sessions on the
  // same device still map to the same device_id hash on the server.
  let webglRenderer = "";
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    if (gl) {
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      if (ext) {
        webglRenderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || "");
      }
    }
  } catch (_) {}

  const signals = [
    navigator.platform || "",
    navigator.hardwareConcurrency || "",
    navigator.deviceMemory || "",
    screen.width || "",
    screen.height || "",
    screen.colorDepth || "",
    Intl.DateTimeFormat().resolvedOptions().timeZone || "",
    webglRenderer,
  ].join("|");

  try {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`openmi-web-v1:${signals}`));
    const hex = Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return `web:${hex}`;
  } catch (_) {
    let fallback = "";
    try {
      fallback = localStorage.getItem(DEVICE_ID_STORAGE_KEY) || "";
      if (!fallback) {
        fallback = `web:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
        localStorage.setItem(DEVICE_ID_STORAGE_KEY, fallback);
      }
    } catch (_) {}
    return fallback;
  }
}

function renderModels() {
  const tbody = $("models-tbody");
  if (!tbody) return;
  const q = ($("model-search")?.value || "").trim().toLowerCase();
  const isPaid = Boolean(currentCredits?.is_ultra) || Boolean(currentCredits?.is_paid);
  const aiOnline = currentCredits ? currentCredits.ai_enabled !== false : true;
  const activeModel = null;

  const list = loadedModels.filter((m) => {
    if (!q) return true;
    const hay = `${m.id} ${m.display_name || ""} ${m.label || ""} ${m.description || ""}`.toLowerCase();
    return hay.includes(q);
  });

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="3" class="empty-cell">No matching models.</td></tr>`;
    return;
  }

  tbody.innerHTML = list
    .map((m) => {
      const name = m.display_name || m.label || m.id;
      let availHtml = "";
      if (!aiOnline) {
        availHtml = `<span class="badge badge-danger">Service Paused</span>`;
      } else if (activeModel && activeModel === m.id) {
        availHtml = `<span class="badge badge-paid">Active Pass</span>`;
      } else if ((m.paid_only || m.ultra_only) && !isPaid) {
        availHtml = `<span class="badge badge-warn">Pro Only</span> <a href="/pay" class="link-btn" style="margin-left:6px;">Unlock</a>`;
      } else {
        availHtml = `<span class="badge badge-paid">Available</span>`;
      }

      const mainOnlyBadge = m.main_agent_only
        ? ` <span class="badge" style="margin-left:6px;font-size:11px;opacity:0.85;" title="Swarm, subagents, and auxiliary agents are disabled for this model">Main agent only</span>`
        : "";

      return `
        <tr>
          <td>
            <div class="model-name">${escapeHtml(name)}${mainOnlyBadge}</div>
            <div class="model-id mono">${escapeHtml(m.id)}</div>
            ${m.description ? `<div class="model-desc">${escapeHtml(m.description)}</div>` : ""}
          </td>
          <td class="mono">${escapeHtml(fmtContext(m.context_window))}</td>
          <td>${availHtml}</td>
        </tr>
      `;
    })
    .join("");
}

async function fetchModelAgentPolicies() {
  try {
    const resp = await fetch(MODEL_POLICIES_ENDPOINT, {
      method: "POST",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        apikey: SUPABASE_PUBLISHABLE_KEY,
      },
      body: "{}",
    });
    if (!resp.ok) return new Set();
    const data = await resp.json();
    const ids = Array.isArray(data?.main_agent_only_models) ? data.main_agent_only_models : [];
    return new Set(ids.filter((id) => typeof id === "string" && id.trim()));
  } catch (_) {
    return new Set();
  }
}

async function loadModels() {
  try {
    const [resp, mainOnlyIds] = await Promise.all([
      fetch(MODELS_ENDPOINT),
      fetchModelAgentPolicies(),
    ]);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    const raw = Array.isArray(data) ? data : [];
    loadedModels = raw.map((m) =>
      m && typeof m === "object"
        ? { ...m, main_agent_only: Boolean(m.main_agent_only) || mainOnlyIds.has(m.id) }
        : m,
    );
    renderModels();
  } catch (err) {
    $("models-tbody").innerHTML = `<tr><td colspan="3" class="empty-cell">Could not load models (${escapeHtml(err.message)}).</td></tr>`;
  }
}

async function loadDashboard() {
  setError("");
  if (!currentSession?.access_token) {
    renderServiceStatus(true);
    return;
  }

  try {
    const creditsResp = await fetch(CREDITS_ENDPOINT, {
      headers: { Authorization: `Bearer ${currentSession.access_token}` },
    });

    const creditsData = await creditsResp.json().catch(() => ({}));
    if (!creditsResp.ok) {
      throw new Error(creditsData.message || creditsData.error || `HTTP ${creditsResp.status}`);
    }

    renderCredits(creditsData);
    await loadReferrals();
    loadProxyDashboard();
  } catch (err) {
    $("dashboard-skeleton")?.classList.add("hidden");
    setError(`Failed to load account status: ${err.message}`);
  }
}

let currentReferralCode = "";

function renderReferrals(r) {
  currentReferralCode = r.code || "";
  if (!$("referral-code-text")) return;
  const inviterCoins = Number(r.inviter_coins ?? 3);
  const inviteeCoins = Number(r.invitee_coins ?? 3);
  const stats = r.stats || {};

  $("referral-code-text").textContent = currentReferralCode || "—";
  $("referral-earned-badge").textContent = `${stats.coins_earned ?? 0} Coins earned`;
  $("referral-rule-desc").textContent = r.referral_enabled === false
    ? "The referral program is currently paused."
    : `Share your link or code. You earn +${inviterCoins} Coins and your friend earns +${inviteeCoins} Coins once they upgrade to a Paid pass for the first time.`;
  $("ref-stat-total").textContent = String(stats.total_invited ?? 0);
  $("ref-stat-pending").textContent = String(stats.pending_count ?? 0);
  $("ref-stat-rewarded").textContent = String(stats.rewarded_count ?? 0);

  const statusEl = $("referral-referred-status");
  const applyForm = $("apply-ref-form");
  if (r.referred_by) {
    applyForm.classList.add("hidden");
    statusEl.classList.remove("hidden");
    if (r.referred_by.status === "rewarded") {
      statusEl.textContent = `Referred via ${r.referred_by.code} · +${r.referred_by.invitee_coins_granted} Coins welcome bonus granted!`;
    } else {
      statusEl.textContent = `Referred via ${r.referred_by.code} · Pending: upgrade to a Paid pass once to unlock +${inviteeCoins} Coins for you and +${inviterCoins} Coins for your inviter.`;
    }
  } else if (r.referral_enabled !== false && !currentCredits?.is_paid) {
    statusEl.classList.add("hidden");
    applyForm.classList.remove("hidden");
  } else {
    statusEl.classList.add("hidden");
    applyForm.classList.add("hidden");
  }
}

async function loadReferrals() {
  if (!currentSession?.access_token) return;
  try {
    // Auto-apply any pending ?ref=CODE captured before sign-in
    let pendingRef = "";
    try {
      pendingRef = (localStorage.getItem(REF_STORAGE_KEY) || "").trim().toUpperCase();
    } catch (_) {}
    if (pendingRef) {
      try {
        localStorage.removeItem(REF_STORAGE_KEY);
      } catch (_) {}
      await fetch(REFERRALS_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${currentSession.access_token}`,
        },
        body: JSON.stringify({ code: pendingRef }),
      }).catch(() => {});
    }

    const resp = await fetch(REFERRALS_ENDPOINT, {
      headers: { Authorization: `Bearer ${currentSession.access_token}` },
    });
    if (!resp.ok) return;
    const data = await resp.json();
    renderReferrals(data);
  } catch (_) {
    // non-fatal
  }
}

const QUICK_LOGIN_DEFAULT_DESC =
  'Generate a one-time code to sign in on <span class="mono">/login</span> from another device without a password. Expires in 5 minutes or once used.';

let quickLoginCode = "";
let quickLoginExpiresAt = 0;
let quickLoginDurationMs = 300_000;
let quickLoginInFlight = false;
let quickLoginTickerId = null;

function formatQuickLoginRemaining(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function stopQuickLoginTicker() {
  if (quickLoginTickerId) {
    clearInterval(quickLoginTickerId);
    quickLoginTickerId = null;
  }
}

function resetQuickLoginCode() {
  stopQuickLoginTicker();
  quickLoginCode = "";
  quickLoginExpiresAt = 0;
  const codeEl = $("quick-login-code");
  const timerEl = $("quick-login-timer");
  const barEl = $("quick-login-bar");
  const descEl = $("quick-login-desc");
  const copyBtn = $("btn-copy-quick-code");
  const genBtn = $("btn-generate-quick-code");
  if (codeEl) {
    codeEl.textContent = "••••-••••";
    codeEl.classList.remove("is-expired");
  }
  if (timerEl) timerEl.textContent = "One-time";
  if (barEl) {
    barEl.style.width = "0%";
    barEl.classList.remove("is-warn");
  }
  if (descEl) {
    descEl.style.color = "";
    descEl.innerHTML = QUICK_LOGIN_DEFAULT_DESC;
  }
  if (copyBtn) copyBtn.disabled = true;
  if (genBtn) {
    genBtn.textContent = "Generate Code";
    genBtn.title = "Generate a one-time login code";
  }
}

function expireQuickLoginCode() {
  stopQuickLoginTicker();
  quickLoginCode = "";
  quickLoginExpiresAt = 0;
  const codeEl = $("quick-login-code");
  const timerEl = $("quick-login-timer");
  const barEl = $("quick-login-bar");
  const descEl = $("quick-login-desc");
  const copyBtn = $("btn-copy-quick-code");
  const genBtn = $("btn-generate-quick-code");
  if (codeEl) {
    codeEl.textContent = "Expired";
    codeEl.classList.add("is-expired");
  }
  if (timerEl) timerEl.textContent = "Expired";
  if (barEl) {
    barEl.style.width = "0%";
    barEl.classList.remove("is-warn");
  }
  if (descEl) {
    descEl.style.color = "";
    descEl.innerHTML = 'This one-time code has expired. Generate a new code when you are ready to sign in on <span class="mono">/login</span>.';
  }
  if (copyBtn) copyBtn.disabled = true;
  if (genBtn) {
    genBtn.textContent = "Generate Code";
    genBtn.title = "Generate a new one-time login code";
  }
}

function updateQuickLoginCountdown() {
  if (!currentSession?.access_token) {
    resetQuickLoginCode();
    return;
  }
  if (!quickLoginCode || !quickLoginExpiresAt) {
    stopQuickLoginTicker();
    return;
  }

  const now = Date.now();
  const remainingMs = Math.max(0, quickLoginExpiresAt - now);
  if (remainingMs <= 0) {
    expireQuickLoginCode();
    return;
  }

  const remainingSec = Math.ceil(remainingMs / 1000);
  const pct = quickLoginDurationMs > 0
    ? Math.max(0, Math.min(100, (remainingMs / quickLoginDurationMs) * 100))
    : 0;

  const timerEl = $("quick-login-timer");
  const barEl = $("quick-login-bar");
  if (timerEl) {
    timerEl.textContent = `Expires in ${formatQuickLoginRemaining(remainingSec)}`;
  }
  if (barEl) {
    barEl.style.width = `${pct}%`;
    barEl.classList.toggle("is-warn", remainingSec <= 60);
  }
}

async function generateQuickLoginCode() {
  if (!currentSession?.access_token || quickLoginInFlight) return;
  quickLoginInFlight = true;

  const genBtn = $("btn-generate-quick-code");
  const copyBtn = $("btn-copy-quick-code");
  const codeEl = $("quick-login-code");
  const descEl = $("quick-login-desc");
  if (genBtn) {
    genBtn.disabled = true;
    genBtn.textContent = "Generating…";
  }
  if (copyBtn) copyBtn.disabled = true;
  if (codeEl) {
    codeEl.textContent = "••••-••••";
    codeEl.classList.remove("is-expired");
  }

  try {
    const resp = await fetch(QUICK_LOGIN_ISSUE_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${currentSession.access_token}`,
        apikey: SUPABASE_PUBLISHABLE_KEY,
      },
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.code) {
      throw new Error(data.message || data.error || `HTTP ${resp.status}`);
    }

    quickLoginCode = String(data.code);
    quickLoginDurationMs = Math.max(30_000, Number(data.expires_in_seconds || 300) * 1000);
    quickLoginExpiresAt = Date.now() + quickLoginDurationMs;

    if (codeEl) {
      codeEl.textContent = quickLoginCode;
      codeEl.classList.remove("is-expired");
    }
    if (copyBtn) copyBtn.disabled = false;
    if (genBtn) {
      genBtn.textContent = "New Code";
      genBtn.title = "Invalidate current code and generate a new one";
    }
    if (descEl) {
      descEl.style.color = "";
      descEl.innerHTML = 'Enter this one-time code on <span class="mono">/login</span> from another device. It expires once used or when the timer runs out.';
    }
    if (!quickLoginTickerId) {
      quickLoginTickerId = setInterval(updateQuickLoginCountdown, 500);
    }
    updateQuickLoginCountdown();
  } catch (err) {
    stopQuickLoginTicker();
    quickLoginCode = "";
    quickLoginExpiresAt = 0;
    if (descEl) {
      descEl.style.color = "var(--danger)";
      descEl.textContent = err.message || "Could not generate quick login code.";
    }
    if (genBtn) {
      genBtn.textContent = "Generate Code";
      genBtn.title = "Generate a one-time login code";
    }
  } finally {
    quickLoginInFlight = false;
    if (genBtn) genBtn.disabled = false;
  }
}

const SIGNUP_PLATFORM_STORAGE_KEY = "openmi_pending_signup_platform";
const NEW_USER_WINDOW_MS = 15 * 60 * 1000;
let stampedSignupUserId = "";

async function stampSignupPlatformIfNew(session) {
  const user = session?.user;
  if (!user || stampedSignupUserId === user.id) return;
  stampedSignupUserId = user.id;

  let pending = "";
  try {
    const raw = localStorage.getItem(SIGNUP_PLATFORM_STORAGE_KEY);
    if (raw) {
      localStorage.removeItem(SIGNUP_PLATFORM_STORAGE_KEY);
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        typeof parsed.platform === "string" &&
        Number.isFinite(parsed.ts) &&
        Date.now() - parsed.ts <= NEW_USER_WINDOW_MS
      ) {
        pending = parsed.platform;
      }
    }
  } catch (_) {}

  const existing = String(user.user_metadata?.signup_platform || "").trim();
  if (existing) return;
  const createdMs = Date.parse(user.created_at || "");
  if (!Number.isFinite(createdMs) || Date.now() - createdMs > NEW_USER_WINDOW_MS) return;
  const platform = pending || "website";
  try {
    await supabase.auth.updateUser({ data: { signup_platform: platform } });
  } catch (_) {
    // Best-effort tracking; never block dashboard load.
  }
}

async function sendDashboardSignupFingerprint(session) {
  const userId = session?.user?.id;
  const accessToken = session?.access_token;
  if (!userId || !accessToken) return;
  const flagKey = `openmi_fp_sent_${userId}`;
  try {
    if (localStorage.getItem(flagKey) === "1") return;
  } catch (_) {}

  try {
    const deviceId = await computeWebDeviceId();
    const platform =
      (sessionStorage.getItem(CLAIM_PLATFORM_STORAGE_KEY) || "").trim().toLowerCase() || "web";
    const res = await fetch(TRACK_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        event: "signup_fingerprint",
        path: window.location.pathname || "/dashboard",
        platform,
        device_id: deviceId || undefined,
      }),
      keepalive: true,
    });
    if (res.ok) {
      try {
        localStorage.setItem(flagKey, "1");
      } catch (_) {}
    }
  } catch (_) {}
}

function applyAuth(session) {
  currentSession = session;
  const signedIn = Boolean(session?.user);

  $("sidebar-signin-btn")?.classList.toggle("hidden", signedIn);
  $("signed-out-section")?.classList.toggle("hidden", signedIn);

  if (signedIn) {
    stampSignupPlatformIfNew(session);
    sendDashboardSignupFingerprint(session);
    if ($("sidebar-email")) $("sidebar-email").textContent = session.user.email || session.user.id;
    if (!currentCredits) {
      $("dashboard-skeleton")?.classList.remove("hidden");
      $("usage-section")?.classList.add("hidden");
    }
    if (!quickLoginCode) {
      resetQuickLoginCode();
    } else {
      updateQuickLoginCountdown();
    }
  } else {
    currentCredits = null;
    $("dashboard-skeleton")?.classList.add("hidden");
    $("sidebar-account")?.classList.add("hidden");
    $("usage-section")?.classList.add("hidden");
    resetQuickLoginCode();
  }

  fetchDashboardDiscounts();
  loadDashboard();
}

// Event bindings
$("model-search")?.addEventListener("input", renderModels);

$("btn-refresh").addEventListener("click", async () => {
  const btn = $("btn-refresh");
  btn.disabled = true;
  btn.textContent = "Refreshing…";
  try {
    await loadDashboard();
  } finally {
    btn.disabled = false;
    btn.textContent = "Refresh";
  }
});

$("btn-signout").addEventListener("click", async () => {
  window.OpenmiAds?.clearAdFree?.();
  await supabase.auth.signOut();
  window.location.reload();
});

document.querySelectorAll("[data-convert-plan]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    if (!currentSession) return;
    const planId = btn.getAttribute("data-convert-plan");
    if (!planId) return;
    const statusEl = $("convert-status-msg");
    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Converting…";
    if (statusEl) {
      statusEl.style.display = "block";
      statusEl.style.color = "var(--ink-secondary)";
      statusEl.textContent = "Converting Wallet Coins into your pass…";
    }
    try {
      const resp = await fetch(CREDITS_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${currentSession.access_token}`,
          apikey: SUPABASE_PUBLISHABLE_KEY,
        },
        body: JSON.stringify({ plan_id: planId }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.message || data.error || `HTTP ${resp.status}`);
      }
      if (statusEl) {
        statusEl.style.color = "var(--ok)";
        statusEl.textContent = `Success! Converted ${data.coins_spent} Coins into +${data.days_added} pass days.`;
      }
      await loadDashboard();
    } catch (err) {
      if (statusEl) {
        statusEl.style.color = "var(--danger)";
        statusEl.textContent = err.message || "Could not convert Wallet Coins.";
      }
    } finally {
      btn.textContent = origText;
      if (currentCredits) renderCredits(currentCredits);
    }
  });
});

$("redeem-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentSession?.access_token) return;
  const input = $("redeem-code-input");
  const btn = $("btn-redeem-code");
  const statusEl = $("redeem-status-msg");
  const code = (input.value || "").trim().toUpperCase();
  if (!code) {
    statusEl.style.color = "var(--danger)";
    statusEl.textContent = "Please enter a promo code before redeeming.";
    input?.focus();
    return;
  }
  if (code.length < 4) {
    statusEl.style.color = "var(--danger)";
    statusEl.textContent = "Promo code looks too short. Check the code and try again.";
    input?.focus();
    return;
  }

  const captchaRequired = await fetchCaptchaEnabled();
  const tsToken = captchaRequired ? getTurnstileToken("turnstile-redeem") : "";
  if (captchaRequired && !tsToken) {
    mountTurnstile("turnstile-redeem");
    statusEl.style.color = "var(--danger)";
    statusEl.textContent = "Please complete the verification check below, then click Redeem again.";
    return;
  }

  btn.disabled = true;
  btn.textContent = "Redeeming…";
  statusEl.style.color = "var(--ink-muted)";
  statusEl.textContent = "Checking code…";

  try {
    const resp = await fetch(REDEEM_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${currentSession.access_token}`,
      },
      body: JSON.stringify({ code, turnstile_token: tsToken }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.message || data.error || `HTTP ${resp.status}`);
    }
    const parts = [];
    if (data.coins_granted > 0) parts.push(`+${data.coins_granted} Coins`);
    if (data.bonus_pass_days > 0) parts.push(`+${data.bonus_pass_days}d Paid Pass`);
    statusEl.style.color = "var(--ok)";
    statusEl.textContent = `Redeemed ${data.code}: ${parts.join(" & ")} added to your account!`;
    input.value = "";
    await loadDashboard();
  } catch (err) {
    statusEl.style.color = "var(--danger)";
    statusEl.textContent = err.message || "Could not redeem code.";
  } finally {
    resetTurnstile("turnstile-redeem");
    btn.disabled = false;
    btn.textContent = "Redeem";
  }
});

$("btn-claim-starter")?.addEventListener("click", async () => {
  if (!currentSession) return;
  const btn = $("btn-claim-starter");
  const descEl = $("starter-claim-desc");
  const originalLabel = btn?.textContent || "Claim Free Tokens";

  const captchaRequired = await fetchCaptchaEnabled();
  const tsToken = captchaRequired ? getTurnstileToken("turnstile-starter") : "";
  if (captchaRequired && !tsToken) {
    mountTurnstile("turnstile-starter");
    if (descEl) {
      descEl.style.color = "var(--danger)";
      descEl.textContent = "Please complete the verification check below, then click Claim again.";
    }
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.textContent = "Verifying…";
  }
  if (descEl) {
    descEl.style.color = "var(--ink-muted)";
    descEl.textContent = "Checking eligibility and unlocking your starter tokens…";
  }

  try {
    const deviceId = await computeWebDeviceId();
    let platform = "web";
    try {
      const savedPlatform = sessionStorage.getItem(CLAIM_PLATFORM_STORAGE_KEY);
      if (savedPlatform && ["web", "android", "desktop", "cli"].includes(savedPlatform)) {
        platform = savedPlatform;
      }
    } catch (_) {}

    const resp = await fetch(CLAIM_STARTER_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${currentSession.access_token}`,
      },
      body: JSON.stringify({
        turnstile_token: tsToken,
        device_id: deviceId,
        platform,
      }),
    });
    const data = await resp.json().catch(() => ({}));

    if (data.status === "denied") {
      if (currentCredits) {
        currentCredits.starter_quota_status = "denied";
        currentCredits.starter_quota_denied_reason = data.reason || "ineligible";
      }
      renderStarterClaimCard(currentCredits || {
        starter_quota_granted: false,
        starter_quota_status: "denied",
        starter_quota_denied_reason: data.reason || "ineligible",
      }, "2M");
      return;
    }

    if (!resp.ok) {
      throw new Error(data.message || data.error || `HTTP ${resp.status}`);
    }

    if (descEl) {
      descEl.style.color = "var(--ok)";
      descEl.textContent = data.message || "Starter tokens added to your account!";
    }
    await loadDashboard();
  } catch (err) {
    if (descEl) {
      descEl.style.color = "var(--danger)";
      descEl.textContent = err.message || "Could not claim starter tokens right now.";
    }
  } finally {
    resetTurnstile("turnstile-starter");
    if (btn) {
      btn.disabled = false;
      btn.textContent = originalLabel;
    }
  }
});

$("btn-copy-ref-code")?.addEventListener("click", async (e) => {
  if (!currentReferralCode) return;
  try {
    await navigator.clipboard.writeText(currentReferralCode);
    e.currentTarget.textContent = "Copied";
    setTimeout(() => { e.currentTarget.textContent = "Copy Code"; }, 1400);
  } catch (_) {}
});

$("btn-copy-ref-link")?.addEventListener("click", async (e) => {
  if (!currentReferralCode) return;
  const link = `${window.location.origin}/login?ref=${encodeURIComponent(currentReferralCode)}`;
  try {
    await navigator.clipboard.writeText(link);
    e.currentTarget.textContent = "Copied Link";
    setTimeout(() => { e.currentTarget.textContent = "Copy Invite Link"; }, 1400);
  } catch (_) {}
});

$("apply-ref-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentSession?.access_token) return;
  const input = $("apply-ref-input");
  const btn = $("btn-apply-ref");
  const msgEl = $("apply-ref-msg");
  const code = (input.value || "").trim().toUpperCase();
  if (!code) return;

  btn.disabled = true;
  msgEl.style.color = "var(--ink-muted)";
  msgEl.textContent = "Applying…";
  try {
    const resp = await fetch(REFERRALS_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${currentSession.access_token}`,
      },
      body: JSON.stringify({ code }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.message || data.error || `HTTP ${resp.status}`);
    msgEl.style.color = "var(--ok)";
    msgEl.textContent = data.message || "Invite code applied!";
    input.value = "";
    await loadReferrals();
  } catch (err) {
    msgEl.style.color = "var(--danger)";
    msgEl.textContent = err.message || "Could not apply invite code.";
  } finally {
    btn.disabled = false;
  }
});

document.querySelectorAll("[data-copy]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const cmd = btn.dataset.copy || "";
    try {
      await navigator.clipboard.writeText(cmd);
      const prev = btn.textContent;
      btn.textContent = "Copied";
      setTimeout(() => {
        btn.textContent = prev;
      }, 1500);
    } catch (_) {
      // ignore clipboard errors
    }
  });
});

$("btn-copy-quick-code")?.addEventListener("click", async (e) => {
  if (!quickLoginCode) return;
  const btn = e.currentTarget;
  try {
    await navigator.clipboard.writeText(quickLoginCode);
    btn.textContent = "Copied";
    setTimeout(() => {
      btn.textContent = "Copy";
    }, 1400);
  } catch (_) {}
});

$("btn-generate-quick-code")?.addEventListener("click", () => {
  generateQuickLoginCode();
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && currentSession?.access_token && quickLoginCode) {
    updateQuickLoginCountdown();
  }
});

// Keep live countdowns fresh every 30s
setInterval(() => {
  if (currentCredits) renderCredits(currentCredits);
}, 30_000);

async function fetchDashboardDiscounts() {
  const seq = ++discountFetchSeq;
  try {
    const headers = { "Content-Type": "application/json" };
    if (currentSession?.access_token) {
      headers.Authorization = `Bearer ${currentSession.access_token}`;
    }
    const res = await fetch(DISCOUNTS_ENDPOINT, { method: "GET", headers, cache: "no-store" });
    if (seq !== discountFetchSeq) return;
    const data = res.ok ? await res.json().catch(() => null) : null;
    if (seq !== discountFetchSeq) return;
    pricingDiscounts =
      data?.plans && typeof data.plans === "object" && !Array.isArray(data.plans)
        ? data.plans
        : {};
  } catch {
    if (seq !== discountFetchSeq) return;
    pricingDiscounts = {};
  }
  updateUpgradeCtaCurrency();
}

function updateUpgradeCtaCurrency() {
  const cta = $("btn-upgrade-cta");
  if (!cta) return;
  const info = getCurrencyState();
  const basePrices = { "pass-15": 14.99, "pass-30": 29, "ultra-30": 89 };
  let startingMyr = basePrices["pass-15"];
  for (const [planId, base] of Object.entries(basePrices)) {
    const disc = pricingDiscounts?.[planId];
    const percent = Number(disc?.percent ?? 0);
    const final = Number(disc?.final_myr);
    const price = disc && percent > 0 && Number.isFinite(final) ? final : base;
    if (price < startingMyr) startingMyr = price;
  }
  const starting = formatFromMyr(startingMyr, info.currency);
  cta.textContent = `Upgrade Pass · from ${starting.text}`;
}

// ── API Proxy Tab & Credit Dashboard ───────────────────────────────────
let proxyState = null;
let lastGeneratedProxyKey = "";

function getProxyBaseUrl() {
  return `${window.location.origin}/api/v1`;
}

function fmtUsdCredit(val) {
  const n = Number(val ?? 0);
  if (!Number.isFinite(n)) return "$0.0000";
  return `$${n.toFixed(4)}`;
}

function fmtLatencyMs(ms) {
  const n = Number(ms ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "—";
  return n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n)}ms`;
}

function setProxyError(msg) {
  const el = $("proxy-error");
  if (!el) return;
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.textContent = msg;
  el.classList.remove("hidden");
}

function updateProxyCurlSnippet() {
  const pre = $("proxy-curl-snippet");
  if (!pre) return;
  const baseUrl = getProxyBaseUrl();
  const activeKey = (proxyState?.api_keys || []).find((k) => k.status === "active");
  const keyPlaceholder =
    lastGeneratedProxyKey ||
    (activeKey?.key_prefix ? `${activeKey.key_prefix}...` : "opm_live_YOUR_API_KEY");
  pre.textContent = [
    `curl ${baseUrl}/chat/completions \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -H "Authorization: Bearer ${keyPlaceholder}" \\`,
    `  -d '{"model":"gpt-4o-mini","messages":[{"role":"user","content":"Hello from Openmi!"}]}'`,
  ].join("\n");
}

function renderProxyUsageHistory() {
  const tbody = $("proxy-usage-tbody");
  if (!tbody) return;
  const allLogs = Array.isArray(proxyState?.usage_logs) ? proxyState.usage_logs : [];
  const q = ($("proxy-history-filter")?.value || "").trim().toLowerCase();
  const logs = q
    ? allLogs.filter((row) => {
        const hay = `${row.model || ""} ${row.api_key_name || ""} ${row.api_key_prefix || ""} ${row.status_code || ""}`.toLowerCase();
        return hay.includes(q);
      })
    : allLogs;

  if (logs.length === 0) {
    tbody.innerHTML = q
      ? '<tr><td colspan="10" class="proxy-empty-cell">No requests match your filter.</td></tr>'
      : '<tr><td colspan="10" class="proxy-empty-cell">No API requests logged yet. Create a key above and send your first request to <code class="mono">/api/v1/chat/completions</code>.</td></tr>';
    return;
  }

  tbody.innerHTML = logs
    .map((row) => {
      const ts = escapeHtml(fmtDateTime(row.created_at));
      const keyName = escapeHtml(row.api_key_name || "Default Key");
      const keyPrefix = row.api_key_prefix ? `<div class="mono" style="font-size:11px;color:var(--ink-muted);">${escapeHtml(row.api_key_prefix)}••••</div>` : "";
      const model = escapeHtml(row.model || "unknown");
      const modeBadge = row.is_stream
        ? '<span class="badge badge-paid">Stream</span>'
        : '<span class="badge badge-free">JSON</span>';
      const statusCode = Number(row.status_code || 200);
      const statusCls = statusCode >= 400 ? "badge badge-danger mono" : "badge badge-paid mono";
      const promptTok = Number(row.prompt_tokens || 0).toLocaleString();
      const compTok = Number(row.completion_tokens || 0).toLocaleString();
      const totalTok = Number(row.total_tokens || (Number(row.prompt_tokens || 0) + Number(row.completion_tokens || 0))).toLocaleString();
      const latency = escapeHtml(fmtLatencyMs(row.latency_ms));
      const cost = escapeHtml(fmtUsdCredit(row.cost_deducted));
      return `<tr>
        <td>${ts}</td>
        <td><strong>${keyName}</strong>${keyPrefix}</td>
        <td class="mono">${model}</td>
        <td>${modeBadge}</td>
        <td><span class="${statusCls}">${statusCode}</span></td>
        <td class="num">${promptTok}</td>
        <td class="num">${compTok}</td>
        <td class="num">${totalTok}</td>
        <td class="num">${latency}</td>
        <td class="num">${cost}</td>
      </tr>`;
    })
    .join("");
}

function renderProxyDashboard(data) {
  proxyState = data;
  const credits = Number(data?.credits_remaining ?? 0);
  const keys = Array.isArray(data?.api_keys) ? data.api_keys : [];
  const logs = Array.isArray(data?.usage_logs) ? data.usage_logs : [];
  const activeKeys = keys.filter((k) => k.status === "active");

  const creditsEl = $("proxy-credits-value");
  const badgeEl = $("proxy-balance-badge");
  if (creditsEl) creditsEl.textContent = fmtUsdCredit(credits);
  if (badgeEl) {
    if (credits > 0) {
      badgeEl.textContent = "Active";
      badgeEl.className = "badge badge-paid";
    } else {
      badgeEl.textContent = "Empty";
      badgeEl.className = "badge badge-free";
    }
  }

  const keyPrefixEl = $("proxy-key-prefix");
  const keyStatusEl = $("proxy-key-status");
  const setupPrefixEl = $("proxy-setup-prefix");
  if (keyPrefixEl) keyPrefixEl.textContent = String(activeKeys.length);
  if (keyStatusEl) {
    keyStatusEl.textContent = `${activeKeys.length} active / ${keys.length} total`;
    keyStatusEl.className = activeKeys.length > 0 ? "badge badge-paid mono" : "badge badge-free mono";
  }
  if (setupPrefixEl) {
    setupPrefixEl.textContent = activeKeys[0]?.key_prefix
      ? `${activeKeys[0].key_prefix}•••••••• (${activeKeys[0].name})`
      : "Create a key to view prefix";
  }

  const baseUrlEl = $("proxy-base-url");
  if (baseUrlEl) baseUrlEl.textContent = getProxyBaseUrl();

  const totalSpent = logs.reduce((acc, row) => acc + (Number(row.cost_deducted) || 0), 0);
  const reqCountEl = $("proxy-requests-count");
  const totalSpentEl = $("proxy-total-spent");
  if (reqCountEl) reqCountEl.textContent = String(logs.length);
  if (totalSpentEl) totalSpentEl.textContent = `Total logged cost: ${fmtUsdCredit(totalSpent)}`;

  const keysTbody = $("proxy-keys-tbody");
  if (keysTbody) {
    if (keys.length === 0) {
      keysTbody.innerHTML = '<tr><td colspan="7" class="proxy-empty-cell">No API keys yet. Give your key a name above and click Create API Key.</td></tr>';
    } else {
      keysTbody.innerHTML = keys
        .map((k) => {
          const statusBadge =
            k.status === "active"
              ? '<span class="badge badge-paid">Active</span>'
              : k.status === "expired"
                ? '<span class="badge badge-warn">Expired</span>'
                : '<span class="badge badge-danger">Revoked</span>';
          const expiresText = k.expires_at ? escapeHtml(fmtDateTime(k.expires_at)) : "Never";
          const lastUsedText = k.last_used_at ? escapeHtml(fmtDateTime(k.last_used_at)) : "Never";
          const usageText = `${Number(k.request_count || 0).toLocaleString()} req · ${fmtUsdCredit(k.total_cost)}`;
          const revokeBtn =
            k.status === "active"
              ? `<button type="button" class="btn btn-secondary btn-sm" data-proxy-key-revoke="${escapeHtml(k.id)}" data-key-name="${escapeHtml(k.name)}">Revoke</button>`
              : "";
          return `<tr>
            <td><strong>${escapeHtml(k.name)}</strong><div style="font-size:11px;color:var(--ink-muted);">Created ${escapeHtml(fmtDate(k.created_at))}</div></td>
            <td class="mono">${escapeHtml(k.key_prefix)}••••</td>
            <td>${statusBadge}</td>
            <td>${expiresText}</td>
            <td class="num">${escapeHtml(usageText)}</td>
            <td>${lastUsedText}</td>
            <td>
              <div class="proxy-key-actions">
                <button type="button" class="btn btn-secondary btn-sm" data-proxy-key-rename="${escapeHtml(k.id)}" data-key-name="${escapeHtml(k.name)}">Rename</button>
                ${revokeBtn}
                <button type="button" class="btn btn-secondary btn-sm" style="color:var(--danger);" data-proxy-key-delete="${escapeHtml(k.id)}" data-key-name="${escapeHtml(k.name)}">Delete</button>
              </div>
            </td>
          </tr>`;
        })
        .join("");
    }
  }

  renderProxyUsageHistory();
  renderUserTopupRequests();
  updateProxyCurlSnippet();
}

let lastTopupRefCode = "";

function getSelectedTopupUsd() {
  const input = $("proxy-topup-amount-usd");
  if (!input) return 5;
  const parsed = Number(input.value);
  if (!Number.isFinite(parsed) || parsed <= 0) return NaN;
  return Math.round(parsed * 100) / 100;
}

function syncTopupPresetChips(amountUsd) {
  document.querySelectorAll("[data-topup-usd]").forEach((btn) => {
    const preset = Number(btn.dataset.topupUsd);
    const matches = Number.isFinite(amountUsd) && Math.abs(amountUsd - preset) < 0.001;
    btn.classList.toggle("is-active", matches);
    btn.setAttribute("aria-pressed", String(matches));
  });
}

function formatLocalWithCode(conv) {
  if (conv.isUsd) return `$${conv.roundedAmount.toFixed(2)} USD`;
  return conv.text.includes(conv.currency) ? conv.text : `${conv.text} ${conv.currency}`;
}

function updateTopupLocalPreview() {
  const localEl = $("proxy-topup-local-amount");
  const creditEl = $("proxy-topup-credit-summary");
  const rateNoteEl = $("proxy-topup-rate-note");
  if (!localEl || !creditEl || !rateNoteEl) return;

  const usd = getSelectedTopupUsd();
  syncTopupPresetChips(usd);

  const currState = getCurrencyState();
  if (!Number.isFinite(usd) || usd < 1) {
    localEl.textContent = "Min $1.00 USD";
    creditEl.innerHTML = "Enter at least <strong>$1.00 USD</strong> to see your local payment amount";
    rateNoteEl.textContent = `${currState.flag} ${currState.countryName} · ${currState.currency}`;
    return;
  }

  const conv = formatFromUsd(usd, currState.currency);
  const usdFormatted = `$${usd.toFixed(2)} USD`;

  localEl.textContent = formatLocalWithCode(conv);
  creditEl.innerHTML = `You&rsquo;ll receive <strong>${escapeHtml(usdFormatted)}</strong> in API credits`;

  if (conv.isUsd) {
    rateNoteEl.textContent = `${currState.flag} ${currState.countryName} · Paying in USD · Switch country above to view another currency`;
  } else {
    const unitRateText = formatExactMoney(conv.rate, conv.currency);
    const unitRateLabel = unitRateText.includes(conv.currency) ? unitRateText : `${unitRateText} ${conv.currency}`;
    const rateSource = currState.ratesLive ? "Live FX rate" : "Estimated FX rate";
    rateNoteEl.textContent = `${currState.flag} ${currState.countryName} · 1 USD ≈ ${unitRateLabel} · ${rateSource}`;
  }
}

function renderUserTopupRequests() {
  const wrap = $("proxy-topup-history-wrap");
  const tbody = $("proxy-user-topups-tbody");
  const sbBtn = $("btn-open-sociabuzz");
  if (sbBtn && proxyState?.payment_link) {
    sbBtn.href = proxyState.payment_link;
  }
  if (!wrap || !tbody) return;
  const list = Array.isArray(proxyState?.topup_requests) ? proxyState.topup_requests : [];
  if (list.length === 0) {
    wrap.classList.add("hidden");
    tbody.innerHTML = "";
    return;
  }
  wrap.classList.remove("hidden");
  tbody.innerHTML = list
    .map((r) => {
      const statusBadge =
        r.status === "approved"
          ? '<span class="badge badge-paid">Approved</span>'
          : r.status === "rejected"
            ? '<span class="badge badge-danger">Rejected</span>'
            : '<span class="badge badge-warn">Pending</span>';
      const hasUsd = r.amount_usd !== null && r.amount_usd !== undefined && Number.isFinite(Number(r.amount_usd)) && Number(r.amount_usd) > 0;
      const hasLocal =
        r.paid_currency &&
        r.paid_currency !== "ANY" &&
        r.paid_currency !== "USD" &&
        r.paid_amount !== null &&
        r.paid_amount !== undefined &&
        Number.isFinite(Number(r.paid_amount)) &&
        Number(r.paid_amount) > 0;
      const localSuffix = hasLocal ? ` (${formatExactMoney(r.paid_amount, r.paid_currency)})` : "";
      const creditedText =
        r.status === "approved" && hasUsd
          ? fmtUsdCredit(r.amount_usd)
          : r.status === "rejected"
            ? "—"
            : hasUsd
              ? `$${Number(r.amount_usd).toFixed(2)}${localSuffix}`
              : "Pending review";
      return `<tr>
        <td>${escapeHtml(fmtDateTime(r.created_at))}</td>
        <td class="mono"><strong>${escapeHtml(r.reference_code)}</strong></td>
        <td>${statusBadge}</td>
        <td class="num">${escapeHtml(creditedText)}</td>
      </tr>`;
    })
    .join("");
}

async function loadProxyDashboard() {
  if (!currentSession?.access_token) return;
  setProxyError("");
  try {
    const resp = await fetch(PROXY_DASHBOARD_ENDPOINT, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${currentSession.access_token}`,
        apikey: SUPABASE_PUBLISHABLE_KEY,
      },
      cache: "no-store",
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.message || data.error || `HTTP ${resp.status}`);
    }
    renderProxyDashboard(data);
  } catch (err) {
    setProxyError(`Could not load API Keys data: ${err.message}`);
  }
}

async function callProxyKeyAction(payload) {
  const resp = await fetch(PROXY_DASHBOARD_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${currentSession.access_token}`,
      apikey: SUPABASE_PUBLISHABLE_KEY,
    },
    body: JSON.stringify(payload),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.message || data.error || `HTTP ${resp.status}`);
  }
  return data;
}

function setActiveDashboardTab(tabName) {
  const isApiKeys = tabName === "api-keys" || tabName === "api-proxy";
  const overviewBtn = $("tab-btn-overview");
  const proxyBtn = $("tab-btn-api-proxy");
  const overviewPanel = $("tab-panel-overview");
  const proxyPanel = $("tab-panel-api-proxy");

  overviewBtn?.classList.toggle("is-active", !isApiKeys);
  overviewBtn?.setAttribute("aria-selected", String(!isApiKeys));
  proxyBtn?.classList.toggle("is-active", isApiKeys);
  proxyBtn?.setAttribute("aria-selected", String(isApiKeys));

  overviewPanel?.classList.toggle("hidden", isApiKeys);
  proxyPanel?.classList.toggle("hidden", !isApiKeys);

  if (isApiKeys && currentSession?.access_token) {
    loadProxyDashboard();
  }
}

document.querySelectorAll("[data-dashboard-tab]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const tab = btn.dataset.dashboardTab || "overview";
    setActiveDashboardTab(tab);
    try {
      const nextHash = tab === "api-keys" || tab === "api-proxy" ? "#api-keys" : "#overview";
      if (window.location.hash !== nextHash) {
        history.replaceState(null, "", `${window.location.pathname}${window.location.search}${nextHash}`);
      }
    } catch (_) {}
  });
});

$("btn-proxy-refresh")?.addEventListener("click", () => {
  loadProxyDashboard();
});

document.querySelectorAll("[data-topup-usd]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const input = $("proxy-topup-amount-usd");
    if (!input) return;
    input.value = String(btn.dataset.topupUsd || "5");
    updateTopupLocalPreview();
  });
});

$("proxy-topup-amount-usd")?.addEventListener("input", () => {
  updateTopupLocalPreview();
});

$("proxy-user-topup-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentSession?.access_token) return;
  const amountInput = $("proxy-topup-amount-usd");
  const sbNameInput = $("proxy-topup-sb-name");
  const btn = $("btn-submit-user-topup");

  const amountUsd = getSelectedTopupUsd();
  if (!Number.isFinite(amountUsd) || amountUsd < 1 || amountUsd > 10000) {
    setProxyError("Please enter a valid top-up amount between $1.00 and $10,000 USD.");
    amountInput?.focus();
    return;
  }

  const currState = getCurrencyState();
  const conv = formatFromUsd(amountUsd, currState.currency);

  if (btn) {
    btn.disabled = true;
    btn.textContent = "Generating…";
  }
  setProxyError("");

  try {
    const data = await callProxyKeyAction({
      action: "create_topup_request",
      amount_usd: amountUsd,
      paid_currency: conv.currency,
      paid_amount: conv.roundedAmount,
      sociabuzz_name: (sbNameInput?.value || "").trim(),
    });
    const refCode = data?.request?.reference_code || "";
    lastTopupRefCode = refCode;
    const usdLabel = `$${amountUsd.toFixed(2)} USD`;
    const payLabel = formatLocalWithCode(conv);
    if ($("proxy-topup-ref-code")) $("proxy-topup-ref-code").textContent = refCode;
    if ($("proxy-topup-reveal-badge")) {
      $("proxy-topup-reveal-badge").textContent = conv.isUsd
        ? `Pay ${usdLabel}`
        : `Pay ${payLabel} → ${usdLabel}`;
    }
    if ($("proxy-topup-reveal-summary")) {
      $("proxy-topup-reveal-summary").innerHTML =
        `Send <strong>${escapeHtml(payLabel)}</strong> on SociaBuzz for <strong>${escapeHtml(usdLabel)}</strong> in API credits, and paste this code in the <strong>SociaBuzz Message</strong> box. First-time top-ups include a <strong>free +$1.00 USD bonus</strong>.`;
    }
    if ($("btn-open-sociabuzz") && data?.payment_link) {
      $("btn-open-sociabuzz").href = data.payment_link;
    }
    $("proxy-topup-instructions")?.classList.remove("hidden");
    await loadProxyDashboard();
  } catch (err) {
    setProxyError(`Could not generate payment code: ${err.message}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Generate Payment Code";
    }
  }
});

$("btn-copy-topup-ref")?.addEventListener("click", async (e) => {
  if (!lastTopupRefCode) return;
  try {
    await navigator.clipboard.writeText(lastTopupRefCode);
    const btn = e.currentTarget;
    btn.textContent = "Copied";
    setTimeout(() => { btn.textContent = "Copy Code"; }, 1500);
  } catch (_) {}
});

$("proxy-history-filter")?.addEventListener("input", () => {
  renderProxyUsageHistory();
});

$("proxy-new-key-expiry")?.addEventListener("change", (e) => {
  const isCustom = e.currentTarget.value === "custom";
  $("proxy-custom-expiry-wrap")?.classList.toggle("hidden", !isCustom);
});

$("proxy-create-key-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentSession?.access_token) return;
  const nameInput = $("proxy-new-key-name");
  const expirySelect = $("proxy-new-key-expiry");
  const customExpiryInput = $("proxy-new-key-custom-expiry");
  const btn = $("btn-generate-proxy-key");

  const name = (nameInput?.value || "").trim();
  if (!name) {
    setProxyError("Please give your API key a name.");
    nameInput?.focus();
    return;
  }

  const expiryVal = expirySelect?.value || "never";
  const payload = { action: "create_key", name };
  if (expiryVal === "custom") {
    const rawDate = (customExpiryInput?.value || "").trim();
    if (!rawDate) {
      setProxyError("Please choose a custom expiration date.");
      customExpiryInput?.focus();
      return;
    }
    payload.expires_at = new Date(rawDate).toISOString();
  } else if (expiryVal !== "never") {
    payload.expires_in_days = Number(expiryVal);
  }

  if (btn) {
    btn.disabled = true;
    btn.textContent = "Creating…";
  }
  setProxyError("");

  try {
    const data = await callProxyKeyAction(payload);
    window.openmiTrackFeature?.("proxy_api_key");
    lastGeneratedProxyKey = data.api_key || "";
    const banner = $("proxy-new-key-banner");
    const titleEl = $("proxy-new-key-title");
    const valEl = $("proxy-new-key-value");
    if (titleEl) titleEl.textContent = `New key "${name}" (shown once)`;
    if (valEl) valEl.textContent = lastGeneratedProxyKey;
    banner?.classList.remove("hidden");
    if (nameInput) nameInput.value = "";
    await loadProxyDashboard();
  } catch (err) {
    setProxyError(`Failed to create API key: ${err.message}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Create API Key";
    }
  }
});

$("proxy-keys-tbody")?.addEventListener("click", async (e) => {
  if (!currentSession?.access_token) return;

  const renameBtn = e.target.closest("[data-proxy-key-rename]");
  if (renameBtn) {
    const keyId = renameBtn.getAttribute("data-proxy-key-rename");
    const oldName = renameBtn.getAttribute("data-key-name") || "";
    const nextName = window.prompt("Rename API key:", oldName);
    if (!nextName || !nextName.trim() || nextName.trim() === oldName) return;
    setProxyError("");
    try {
      await callProxyKeyAction({ action: "rename_key", key_id: keyId, name: nextName.trim() });
      await loadProxyDashboard();
    } catch (err) {
      setProxyError(`Could not rename key: ${err.message}`);
    }
    return;
  }

  const revokeBtn = e.target.closest("[data-proxy-key-revoke]");
  if (revokeBtn) {
    const keyId = revokeBtn.getAttribute("data-proxy-key-revoke");
    const keyName = revokeBtn.getAttribute("data-key-name") || "this key";
    if (!window.confirm(`Revoke "${keyName}"? Any client using this key will immediately stop working.`)) return;
    setProxyError("");
    try {
      await callProxyKeyAction({ action: "revoke_key", key_id: keyId });
      await loadProxyDashboard();
    } catch (err) {
      setProxyError(`Could not revoke key: ${err.message}`);
    }
    return;
  }

  const deleteBtn = e.target.closest("[data-proxy-key-delete]");
  if (deleteBtn) {
    const keyId = deleteBtn.getAttribute("data-proxy-key-delete");
    const keyName = deleteBtn.getAttribute("data-key-name") || "this key";
    if (!window.confirm(`Delete "${keyName}"? Past request history will still be preserved.`)) return;
    setProxyError("");
    try {
      await callProxyKeyAction({ action: "delete_key", key_id: keyId });
      await loadProxyDashboard();
    } catch (err) {
      setProxyError(`Could not delete key: ${err.message}`);
    }
  }
});

$("btn-copy-new-proxy-key")?.addEventListener("click", async (e) => {
  if (!lastGeneratedProxyKey) return;
  try {
    await navigator.clipboard.writeText(lastGeneratedProxyKey);
    const btn = e.currentTarget;
    btn.textContent = "Copied";
    setTimeout(() => { btn.textContent = "Copy Key"; }, 1500);
  } catch (_) {}
});

$("btn-copy-proxy-base-url")?.addEventListener("click", async (e) => {
  try {
    await navigator.clipboard.writeText(getProxyBaseUrl());
    const btn = e.currentTarget;
    btn.textContent = "Copied";
    setTimeout(() => { btn.textContent = "Copy"; }, 1500);
  } catch (_) {}
});

$("btn-copy-proxy-curl")?.addEventListener("click", async (e) => {
  const text = $("proxy-curl-snippet")?.textContent || "";
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    const btn = e.currentTarget;
    btn.textContent = "Copied";
    setTimeout(() => { btn.textContent = "Copy cURL"; }, 1500);
  } catch (_) {}
});

const initialTabParam = (initialParams.get("tab") || "").toLowerCase();
if (
  window.location.hash === "#api-keys" ||
  window.location.hash === "#api-proxy" ||
  initialTabParam === "api-keys" ||
  initialTabParam === "api-proxy"
) {
  setActiveDashboardTab("api-keys");
} else {
  updateProxyCurlSnippet();
}

initCurrency();
mountCountrySelector($("country-selector-slot"), () => {
  updateUpgradeCtaCurrency();
  updateTopupLocalPreview();
});
updateUpgradeCtaCurrency();
updateTopupLocalPreview();

supabase.auth.onAuthStateChange((_event, session) => {
  applyAuth(session);
});

const { data } = await supabase.auth.getSession();
applyAuth(data.session);
