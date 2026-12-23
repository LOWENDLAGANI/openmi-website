import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = "https://umjlmqeghfrfpduhkits.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_5VfWWlMRio4X-dCfq8IZnw_oYPbh6db";
const CLAIM_ENDPOINT = `${SUPABASE_URL}/functions/v1/claim-compensation`;

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

const $ = (id) => document.getElementById(id);

const params = new URLSearchParams(window.location.search);
const claimToken = (params.get("token") || "").trim();

function showView(viewId) {
  for (const id of [
    "view-loading",
    "view-signed-out",
    "view-success",
    "view-already",
    "view-wrong-account",
    "view-error",
  ]) {
    $(id)?.classList.toggle("hidden", id !== viewId);
  }
}

function formatTokens(n) {
  const num = Math.max(0, Math.floor(Number(n) || 0));
  if (num >= 1_000_000 && num % 1_000_000 === 0) return `${num / 1_000_000}M`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (num >= 1_000 && num % 1_000 === 0) return `${num / 1_000}K`;
  return num.toLocaleString("en-US");
}

function formatDateUtc(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function renderRewardList(container, data) {
  if (!container) return;
  container.textContent = "";
  const coins = Math.max(0, Math.floor(Number(data.coins_granted) || 0));
  const tokens = Math.max(0, Math.floor(Number(data.tokens_granted) || 0));
  const passDays = Math.max(0, Math.floor(Number(data.pass_days_granted) || 0));
  const passTier = String(data.pass_tier || "paid").toLowerCase() === "ultra" ? "Ultra Pass" : "Paid Pass";
  const items = [];

  if (coins > 0) {
    items.push(`+${coins.toLocaleString("en-US")} Wallet ${coins === 1 ? "Coin" : "Coins"}`);
  }
  if (tokens > 0) {
    items.push(`+${formatTokens(tokens)} Permanent Tokens (${tokens.toLocaleString("en-US")} tokens)`);
  }
  if (passDays > 0) {
    items.push(`+${passDays} ${passDays === 1 ? "day" : "days"} of ${passTier}`);
  }

  for (const label of items) {
    const row = document.createElement("div");
    row.className = "claim-reward-item";
    row.textContent = label;
    container.appendChild(row);
  }

  const note = String(data.note || "").trim();
  if (note) {
    const noteEl = document.createElement("div");
    noteEl.className = "claim-note";
    noteEl.textContent = note;
    container.appendChild(noteEl);
  }

  container.classList.toggle("hidden", items.length === 0 && !note);
}

function renderBalances(container, data) {
  if (!container) return;
  container.textContent = "";
  const lines = [];

  if (data.quota_wallet !== undefined && data.quota_wallet !== null) {
    const qw = Math.max(0, Math.floor(Number(data.quota_wallet) || 0));
    lines.push(`Permanent Token Wallet: ${formatTokens(qw)} (${qw.toLocaleString("en-US")} tokens)`);
  }
  if (data.wallet_credit !== undefined && data.wallet_credit !== null) {
    const wc = Math.max(0, Math.floor(Number(data.wallet_credit) || 0));
    lines.push(`Wallet Coins: ${wc.toLocaleString("en-US")}`);
  }
  const activeUntil = data.plan === "ultra" ? data.ultra_until : data.paid_until;
  if (activeUntil && Date.parse(activeUntil) > Date.now()) {
    const planName = data.plan === "ultra" ? "Ultra Pass" : "Paid Pass";
    lines.push(`${planName} active until: ${formatDateUtc(activeUntil)}`);
  }

  for (const line of lines) {
    const el = document.createElement("div");
    el.textContent = line;
    container.appendChild(el);
  }
  container.classList.toggle("hidden", lines.length === 0);
}

function buildLoginUrl() {
  const next = `/claim${window.location.search}`;
  return `/login?next=${encodeURIComponent(next)}`;
}

async function processClaim(session) {
  if (!claimToken) {
    $("error-pill").textContent = "Missing Link Token";
    $("error-message").textContent =
      "No compensation token was found in this link. Please open the claim button directly from your Openmi email.";
    $("btn-retry-claim")?.classList.add("hidden");
    showView("view-error");
    return;
  }

  if (!session?.access_token) {
    const signinBtn = $("btn-signin-claim");
    if (signinBtn) signinBtn.href = buildLoginUrl();
    showView("view-signed-out");
    return;
  }

  showView("view-loading");
  if ($("loading-text")) {
    $("loading-text").textContent = `Claiming compensation for ${session.user?.email || "your account"}…`;
  }

  try {
    const resp = await fetch(CLAIM_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ token: claimToken }),
    });
    const data = await resp.json().catch(() => ({}));

    if (resp.ok && data.ok) {
      if ($("claim-title")) $("claim-title").textContent = "Compensation Added!";
      if ($("claim-subtitle")) $("claim-subtitle").textContent = "Your gift is ready to use right away.";
      if ($("success-email")) $("success-email").textContent = session.user?.email || "your account";
      renderRewardList($("success-rewards"), data);
      renderBalances($("success-balances"), data);
      showView("view-success");
      return;
    }

    const code = String(data.error || "");
    if (code === "already_claimed") {
      if ($("already-message")) {
        const when = formatDateUtc(data.claimed_at);
        $("already-message").textContent = when
          ? `This compensation was already claimed on ${when}.`
          : data.message || "You have already claimed this compensation.";
      }
      renderRewardList($("already-rewards"), data);
      showView("view-already");
      return;
    }

    if (code === "wrong_account") {
      if ($("wrong-account-message")) {
        $("wrong-account-message").textContent =
          data.message || "This compensation link was issued for a different email address.";
      }
      if ($("wrong-account-email")) {
        $("wrong-account-email").textContent = session.user?.email || "your current account";
      }
      showView("view-wrong-account");
      return;
    }

    if (code === "expired") {
      $("error-pill").textContent = "Link Expired";
      const when = formatDateUtc(data.expires_at);
      $("error-message").textContent = when
        ? `This compensation link expired on ${when}.`
        : data.message || "This compensation link has expired.";
      $("btn-retry-claim")?.classList.add("hidden");
      showView("view-error");
      return;
    }

    if (code === "not_found" || code === "invalid_token") {
      $("error-pill").textContent = "Invalid Link";
      $("error-message").textContent =
        data.message || "This compensation link is invalid or does not exist.";
      $("btn-retry-claim")?.classList.add("hidden");
      showView("view-error");
      return;
    }

    $("error-pill").textContent = "Unable to Claim";
    $("error-message").textContent = data.message || `Could not claim compensation (HTTP ${resp.status}).`;
    $("btn-retry-claim")?.classList.remove("hidden");
    showView("view-error");
  } catch (err) {
    $("error-pill").textContent = "Connection Error";
    $("error-message").textContent =
      err?.message || "Could not reach Openmi servers. Please check your connection and try again.";
    $("btn-retry-claim")?.classList.remove("hidden");
    showView("view-error");
  }
}

$("btn-switch-account")?.addEventListener("click", async () => {
  try {
    await supabase.auth.signOut();
  } catch (_) {}
  window.location.href = buildLoginUrl();
});

$("btn-retry-claim")?.addEventListener("click", async () => {
  const { data } = await supabase.auth.getSession();
  await processClaim(data?.session || null);
});

(async () => {
  const { data } = await supabase.auth.getSession();
  await processClaim(data?.session || null);
})();
