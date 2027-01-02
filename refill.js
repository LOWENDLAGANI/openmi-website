import { mountTurnstile, getTurnstileToken, resetTurnstile } from "/turnstile.js?v=20261223a";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = "https://umjlmqeghfrfpduhkits.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_5VfWWlMRio4X-dCfq8IZnw_oYPbh6db";
const REFILL_ENDPOINT = `${SUPABASE_URL}/functions/v1/claim-refill`;
const COUNTDOWN_SECONDS = 30;

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

const $ = (id) => document.getElementById(id);

const params = new URLSearchParams(window.location.search);
const sourcePlatform = (() => {
  const p = (params.get("from") || params.get("platform") || "web").trim().toLowerCase();
  return ["web", "android", "desktop", "cli"].includes(p) ? p : "web";
})();

let activeSession = null;
let countdownTimer = null;
let secondsLeft = COUNTDOWN_SECONDS;
// null = still checking, true = an ad rendered, false = ads blocked / failed to load
let adsVerified = null;
let adsRequired = true;
let captchaRequired = true;
let turnstileMounted = false;
let claiming = false;

function showView(viewId) {
  for (const id of [
    "view-loading",
    "view-signed-out",
    "view-paid",
    "view-ready",
    "view-cooldown",
    "view-success",
    "view-error",
  ]) {
    $(id)?.classList.toggle("hidden", id !== viewId);
  }
}

function showStatus(msg, isError = false) {
  const el = $("status-msg");
  if (!el) return;
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.textContent = msg;
  el.classList.remove("hidden");
  el.classList.toggle("error", isError);
}

function formatTokens(n) {
  const num = Math.max(0, Math.floor(Number(n) || 0));
  if (num >= 1_000_000 && num % 1_000_000 === 0) return `${num / 1_000_000}M`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (num >= 1_000 && num % 1_000 === 0) return `${num / 1_000}K`;
  return num.toLocaleString("en-US");
}

function formatRemaining(iso) {
  if (!iso) return "soon";
  const target = Date.parse(iso);
  if (!Number.isFinite(target)) return "soon";
  const diffMs = Math.max(0, target - Date.now());
  const totalSecs = Math.ceil(diffMs / 1000);
  if (totalSecs < 60) return `${Math.max(1, totalSecs)}s`;
  const totalMins = Math.ceil(diffMs / 60000);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h`;
  return `${Math.max(1, mins)}m`;
}

function renderBalanceLines(container, data) {
  if (!container) return;
  container.textContent = "";
  const lines = [];
  if (data.quota_wallet !== undefined && data.quota_wallet !== null) {
    const qw = Math.max(0, Math.floor(Number(data.quota_wallet) || 0));
    lines.push(`Permanent Token Wallet: ${formatTokens(qw)} (${qw.toLocaleString("en-US")} tokens)`);
  }
  if (data.claims_last_24h !== undefined && data.max_claims_per_day !== undefined) {
    const maxTok = Number(data.max_tokens_per_day ?? 1_000_000);
    lines.push(`Today's Refills Used: ${data.claims_last_24h} / ${data.max_claims_per_day} (max ${formatTokens(maxTok)}/day)`);
  }
  if (data.next_eligible_at) {
    lines.push(`Next Refill Available In: ${formatRemaining(data.next_eligible_at)}`);
  }
  for (const text of lines) {
    const row = document.createElement("div");
    row.textContent = text;
    container.appendChild(row);
  }
}

function stopCountdown() {
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

function updateClaimButton() {
  const btn = $("btn-claim-refill");
  const timerBox = $("refill-timer-box");
  const timerLabel = $("refill-timer-label");
  const timerCount = $("refill-timer-count");
  if (!btn) return;

  if (claiming) {
    btn.disabled = true;
    btn.textContent = "Adding +100,000 tokens…";
    return;
  }

  if (secondsLeft > 0) {
    btn.disabled = true;
    btn.textContent = `Wait ${secondsLeft}s to Claim +100,000 Tokens`;
    if (timerCount) timerCount.textContent = `${secondsLeft}s`;
    if (timerLabel) timerLabel.textContent = "Preparing your free refill… please wait 30 seconds while our sponsor loads.";
    if (timerBox) timerBox.style.borderColor = "";
    return;
  }

  if (adsRequired && adsVerified !== true) {
    btn.disabled = true;
    btn.textContent = adsVerified === false ? "Ads failed to load" : "Checking sponsor ad…";
    if (timerCount) timerCount.textContent = adsVerified === false ? "Blocked" : "…";
    if (timerLabel) {
      timerLabel.textContent = adsVerified === false
        ? "The sponsor ad did not load. Turn off your ad blocker / VPN for openmi.space, then reload this page. Refills are funded by these ads."
        : "Checking that the sponsor ad has loaded…";
    }
    if (timerBox) timerBox.style.borderColor = adsVerified === false ? "#fca5a5" : "";
    return;
  }

  btn.disabled = false;
  btn.textContent = "Claim +100,000 Free Tokens";
  if (timerCount) timerCount.textContent = "Ready";
  if (timerLabel) timerLabel.textContent = "Ready! Complete the verification below and tap Claim.";
  if (timerBox) timerBox.style.borderColor = "#86efac";
}

function startCountdown(initialSeconds = COUNTDOWN_SECONDS) {
  stopCountdown();
  secondsLeft = Math.max(COUNTDOWN_SECONDS, Math.ceil(initialSeconds));
  updateClaimButton();
  countdownTimer = setInterval(() => {
    if (document.hidden) return;
    secondsLeft = Math.max(0, secondsLeft - 1);
    updateClaimButton();
    if (secondsLeft <= 0) stopCountdown();
  }, 1000);
}

function mountTurnstileIfNeeded() {
  const wrap = $("turnstile-refill");
  if (!wrap) return;
  if (!captchaRequired) {
    wrap.classList.add("hidden");
    return;
  }
  wrap.classList.remove("hidden");
  if (turnstileMounted) return;
  turnstileMounted = true;
  mountTurnstile("turnstile-refill");
}

function setupSmartlink() {
  const wrap = $("smartlink-wrap");
  const btn = $("btn-smartlink");
  const url = window.OpenmiAds?.getSmartlinkUrl?.() || "";
  if (!wrap || !btn) return;
  if (!url) {
    wrap.classList.add("hidden");
    return;
  }
  btn.href = url;
  wrap.classList.remove("hidden");
}

async function loadRefillStatus(session) {
  showStatus("");
  if (!session?.access_token) {
    const signinBtn = $("btn-signin-refill");
    if (signinBtn) {
      const next = `/refill${window.location.search}`;
      signinBtn.href = `/login?next=${encodeURIComponent(next)}`;
    }
    showView("view-signed-out");
    return;
  }

  activeSession = session;
  showView("view-loading");
  if ($("loading-text")) {
    $("loading-text").textContent = `Checking refill eligibility for ${session.user?.email || "your account"}…`;
  }

  try {
    const resp = await fetch(REFILL_ENDPOINT, {
      method: "GET",
      headers: { Authorization: `Bearer ${session.access_token}` },
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.ok) {
      throw new Error(data.message || data.error || `HTTP ${resp.status}`);
    }

    const isAdFree = Boolean(data.is_ad_free);
    window.OpenmiAds?.setAdFree?.(isAdFree);
    captchaRequired = data.captcha_enabled !== false;

    if (isAdFree) {
      renderBalanceLines($("paid-balance-box"), data);
      showView("view-paid");
      return;
    }

    if (!data.can_claim && data.reason === "daily_limit") {
      if ($("cooldown-pill")) {
        $("cooldown-pill").textContent = `Daily Limit Reached (${data.max_claims_per_day || 10}/${data.max_claims_per_day || 10})`;
      }
      if ($("cooldown-message")) {
        $("cooldown-message").textContent =
          `You have claimed today's maximum of 1,000,000 free tokens (${data.max_claims_per_day || 10} refills). Your next refill unlocks in ${formatRemaining(data.next_eligible_at)}.`;
      }
      $("btn-cooldown-refresh")?.classList.add("hidden");
      renderBalanceLines($("cooldown-balance-box"), data);
      showView("view-cooldown");
      return;
    }

    if ($("stat-reward")) $("stat-reward").textContent = `+${formatTokens(data.reward_tokens || 100000)}`;
    if ($("stat-claims")) $("stat-claims").textContent = `${data.claims_last_24h || 0} / ${data.max_claims_per_day || 10}`;
    if ($("stat-wallet")) $("stat-wallet").textContent = formatTokens(data.quota_wallet || 0);

    // If user is within the 30s cooldown, let the 30s timer naturally cover it
    const remainingSecs = data.next_eligible_at
      ? Math.max(0, Math.ceil((Date.parse(data.next_eligible_at) - Date.now()) / 1000))
      : 0;

    showView("view-ready");
    window.openmiTrack?.("refill_started", { source_platform: sourcePlatform });
    setupSmartlink();
    mountTurnstileIfNeeded();
    startCountdown(Math.max(COUNTDOWN_SECONDS, remainingSecs));
  } catch (err) {
    if ($("error-pill")) $("error-pill").textContent = "Could Not Load Refill";
    if ($("error-message")) $("error-message").textContent = err?.message || "Please try again in a moment.";
    showView("view-error");
  }
}

async function handleClaim() {
  if (adsRequired && adsVerified !== true) return;
  if (claiming || secondsLeft > 0 || !activeSession?.access_token) return;
  showStatus("");

  let turnstileToken = "";
  if (captchaRequired) {
    turnstileToken = getTurnstileToken("turnstile-refill") || "";
    if (!turnstileToken) {
      showStatus("Please complete the verification check above first.", true);
      return;
    }
  }

  claiming = true;
  updateClaimButton();

  try {
    const resp = await fetch(REFILL_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${activeSession.access_token}`,
      },
      body: JSON.stringify({
        turnstile_token: turnstileToken,
        platform: sourcePlatform,
      }),
    });
    const data = await resp.json().catch(() => ({}));

    if (resp.ok && data.ok) {
      stopCountdown();
      window.openmiTrack?.("refill_done", {
        outcome: "claimed",
        source_platform: sourcePlatform,
        tokens_total: Number(data.reward_tokens || 100000),
      });
      if ($("success-message")) {
        $("success-message").textContent =
          data.message || "+100,000 permanent tokens added! Return to Openmi Android, Desktop, or CLI to continue.";
      }
      renderBalanceLines($("success-balance-box"), data);
      const remaining = Number(data.remaining_today ?? 0);
      $("btn-claim-another")?.classList.toggle("hidden", remaining <= 0);
      showView("view-success");
      return;
    }

    if (data.status === "paid_exempt") {
      window.OpenmiAds?.setAdFree?.(true);
      renderBalanceLines($("paid-balance-box"), data);
      showView("view-paid");
      return;
    }

    if (data.status === "cooldown" || data.status === "daily_limit") {
      stopCountdown();
      window.openmiTrack?.("refill_blocked", {
        outcome: data.status,
        source_platform: sourcePlatform,
      });
      if ($("cooldown-pill")) {
        $("cooldown-pill").textContent = data.status === "daily_limit" ? "Daily Limit Reached (1M/day)" : "Cooldown Active";
      }
      if ($("cooldown-message")) {
        $("cooldown-message").textContent = data.message || "Please wait until your cooldown finishes.";
      }
      $("btn-cooldown-refresh")?.classList.toggle("hidden", data.status === "daily_limit");
      renderBalanceLines($("cooldown-balance-box"), data);
      showView("view-cooldown");
      return;
    }

    if (captchaRequired) {
      resetTurnstile("turnstile-refill");
    }
    showStatus(data.message || data.error || "Could not claim refill. Please try again.", true);
  } catch (err) {
    showStatus(err?.message || "Network error. Please try again.", true);
  } finally {
    claiming = false;
    updateClaimButton();
  }
}

$("btn-claim-refill")?.addEventListener("click", handleClaim);
$("btn-retry-refill")?.addEventListener("click", () => loadRefillStatus(activeSession));
$("btn-cooldown-refresh")?.addEventListener("click", () => loadRefillStatus(activeSession));
$("btn-claim-another")?.addEventListener("click", () => window.location.reload());

(async () => {
  const { data } = await supabase.auth.getSession();
  await loadRefillStatus(data?.session || null);
})();

// Ads must actually render before a refill can be claimed (blocked ads => no refill).
(async () => {
  const ads = window.OpenmiAds;
  const cfg = window.OPENMI_ADS_CONFIG;
  if (!ads || !cfg?.enabled) {
    adsVerified = ads ? true : false;
    adsRequired = Boolean(ads);
    if (!ads) {
      adsVerified = false;
      adsRequired = true;
      window.openmiTrack?.("refill_blocked", { outcome: "adblock", source_platform: sourcePlatform });
    }
    updateClaimButton();
    return;
  }
  if (await ads.isAdFree()) {
    adsRequired = false;
    updateClaimButton();
    return;
  }
  adsVerified = await ads.waitForAdLoad(20000);
  if (adsVerified === false) {
    window.openmiTrack?.("refill_blocked", { outcome: "adblock", source_platform: sourcePlatform });
  }
  updateClaimButton();
})();
