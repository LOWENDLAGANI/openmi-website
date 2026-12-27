// Non-fatal Resend transactional email helper for admin-panel actions.
// Coin notification emails share the per-user 5/day UTC cap in Postgres
// (`claim_coin_email_slot` / `release_coin_email_slot`) with Supabase Edge Functions.
import { supabaseFetch } from "./_supabase.js";

const DEFAULT_FROM = "Openmi Billing <billing@openmi.space>";
export const DEFAULT_BROADCAST_FROM = "Openmi <hello@openmi.space>";
export const COIN_EMAIL_DAILY_LIMIT = 5;

const SIMPLE_EMAIL_RE = /^[^\s<>@,;:"()[\]\\]+@[^\s<>@,;:"()[\]\\]+\.[^\s<>@,;:"()[\]\\]+$/;
const NAMED_EMAIL_RE = /^[^<>\r\n]+<\s*([^\s<>@,;:"()[\]\\]+@[^\s<>@,;:"()[\]\\]+\.[^\s<>@,;:"()[\]\\]+)\s*>$/;

export function isValidEmailAddress(raw) {
  const s = String(raw || "").trim();
  if (!s || s.length > 254 || /[\r\n]/.test(s)) return false;
  return SIMPLE_EMAIL_RE.test(s);
}

export function isValidFromAddress(raw) {
  const s = String(raw || "").trim();
  if (!s || s.length > 254 || /[\r\n]/.test(s)) return false;
  return SIMPLE_EMAIL_RE.test(s) || NAMED_EMAIL_RE.test(s);
}

export function getDefaultBroadcastFrom() {
  const broadcastEnv = String(process.env.BROADCAST_FROM_EMAIL || "").trim();
  if (broadcastEnv && isValidFromAddress(broadcastEnv)) return broadcastEnv;
  if (isValidFromAddress(DEFAULT_BROADCAST_FROM)) return DEFAULT_BROADCAST_FROM;
  const receiptEnv = String(process.env.RECEIPT_FROM_EMAIL || "").trim();
  if (receiptEnv && isValidFromAddress(receiptEnv)) return receiptEnv;
  return DEFAULT_FROM;
}

function escapeHtml(raw) {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtDateUtc(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toUTCString().replace(/:\d\d GMT$/, " UTC");
  } catch {
    return String(iso);
  }
}

function pluralCoins(n) {
  return n === 1 ? "Wallet Coin" : "Wallet Coins";
}

export async function getUserEmailById(userId) {
  if (!userId) return "";
  try {
    const user = await supabaseFetch(`/auth/v1/admin/users/${encodeURIComponent(userId)}`);
    return String(user?.email || "").trim();
  } catch {
    return "";
  }
}

async function getUserWalletBalance(userId) {
  if (!userId) return null;
  try {
    const rows = await supabaseFetch(
      `/rest/v1/user_credits?user_id=eq.${encodeURIComponent(userId)}&select=wallet_credit`,
    );
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (row && typeof row.wallet_credit === "number") {
      return row.wallet_credit;
    }
    return null;
  } catch {
    return null;
  }
}

export async function sendUserEmail({ to, subject, text, html, from, replyTo }) {
  const apiKey = String(process.env.RESEND_API_KEY || "").trim();
  const recipient = String(to || "").trim();
  if (!apiKey) {
    console.warn("Resend email skipped: RESEND_API_KEY is not set in admin-panel env");
    return { ok: false, skipped: true, error: "RESEND_API_KEY not configured on admin-panel" };
  }
  if (!recipient) {
    return { ok: false, skipped: true, error: "User has no email address" };
  }

  const sender =
    (from && isValidFromAddress(from) ? String(from).trim() : "") ||
    String(process.env.RECEIPT_FROM_EMAIL || DEFAULT_FROM).trim() ||
    DEFAULT_FROM;
  const payload = { from: sender, to: [recipient], subject, text };
  if (html) payload.html = html;
  if (replyTo && isValidEmailAddress(replyTo)) {
    payload.reply_to = String(replyTo).trim();
  }

  try {
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      let detail = `HTTP ${resp.status}`;
      try {
        const errBody = await resp.json();
        detail = errBody?.message || errBody?.error || detail;
      } catch {
        // ignore JSON parse failure
      }
      console.warn(`Resend email rejected (${resp.status}) to ${recipient}:`, detail);
      return { ok: false, status: resp.status, error: detail };
    }
    return { ok: true, status: resp.status };
  } catch (err) {
    const msg = err?.message || String(err);
    console.warn("Resend email failed (non-fatal):", msg);
    return { ok: false, error: msg };
  }
}

export function buildCoinReceivedEmail({
  coins,
  source,
  reference,
  note,
  newBalance,
  paidUntil,
  planLabel,
  occurredAt,
  subjectOverride,
  headlineOverride,
  sentCount,
  dailyLimit = COIN_EMAIL_DAILY_LIMIT,
}) {
  const amt = Math.max(0, Math.floor(Number(coins) || 0));
  const coinWord = pluralCoins(amt);
  const src = String(source || "Rewards").trim();
  const ref = String(reference || "").trim();
  const detailNote = String(note || "").trim();
  const plan = String(planLabel || "").trim();
  const paidUntilStr = paidUntil ? fmtDateUtc(paidUntil) : "";
  const timestampStr = fmtDateUtc(occurredAt || new Date().toISOString());
  const hasBalance =
    newBalance !== undefined && newBalance !== null && Number.isFinite(Number(newBalance));
  const balanceNum = hasBalance ? Math.max(0, Math.floor(Number(newBalance))) : null;
  const cap = Math.max(1, Math.floor(Number(dailyLimit) || COIN_EMAIL_DAILY_LIMIT));
  const hitCapToday = typeof sentCount === "number" && sentCount >= cap;

  const subject =
    (subjectOverride && String(subjectOverride).trim()) ||
    `+${amt} ${coinWord} added to your Openmi account`;
  const headline =
    (headlineOverride && String(headlineOverride).trim()) ||
    `You received +${amt} ${coinWord}!`;

  const textLines = [
    "Hi,",
    "",
    headline,
    "",
    `Coins Added: +${amt} ${coinWord}`,
    balanceNum !== null ? `New Wallet Balance: ${balanceNum} ${pluralCoins(balanceNum)}` : "",
    `Source: ${src}`,
    plan ? `Plan: ${plan}` : "",
    paidUntilStr ? `Paid Pass Active Until: ${paidUntilStr}` : "",
    ref ? `Reference / Code: ${ref}` : "",
    detailNote ? `Details: ${detailNote}` : "",
    `Date: ${timestampStr}`,
    "",
    "You can convert Wallet Coins into Quota tokens or Paid Passes anytime at:",
    "https://www.openmi.space/pay",
  ];
  if (hitCapToday) {
    textLines.push(
      "",
      `Note: You have reached today's limit of ${cap} coin notification emails (UTC). Future coins received today will still be credited automatically, and email notifications will resume tomorrow.`,
    );
  }
  textLines.push(
    "",
    "Need help? Visit https://www.openmi.space/support or email support@openmi.space.",
    "— The Openmi Team",
  );
  const text = textLines.filter((l, i, arr) => l !== "" || (i > 0 && arr[i - 1] !== "")).join("\n");

  const detailRows = [["Coins Added", `+${amt} ${coinWord}`]];
  if (balanceNum !== null) {
    detailRows.push(["New Wallet Balance", `${balanceNum} ${pluralCoins(balanceNum)}`]);
  }
  detailRows.push(["Source", src]);
  if (plan) detailRows.push(["Plan", plan]);
  if (paidUntilStr) detailRows.push(["Paid Pass Active Until", paidUntilStr]);
  if (ref) detailRows.push(["Reference / Code", ref]);
  if (detailNote) detailRows.push(["Details", detailNote]);
  detailRows.push(["Date (UTC)", timestampStr]);

  const rowsHtml = detailRows
    .map(
      ([label, val], idx) => `
        <tr>
          <td style="padding:10px 14px;font-size:13px;color:#6e6e77;border-top:${idx === 0 ? "none" : "1px solid #ececf0"};white-space:nowrap;vertical-align:top;">${escapeHtml(label)}</td>
          <td style="padding:10px 14px;font-size:13.5px;color:#141417;font-weight:${idx < 2 ? "600" : "500"};border-top:${idx === 0 ? "none" : "1px solid #ececf0"};text-align:right;word-break:break-word;">${escapeHtml(val)}</td>
        </tr>`,
    )
    .join("");

  const capNoticeHtml = hitCapToday
    ? `<div style="margin:18px 0 0;padding:12px 14px;background:#f8f8fa;border:1px solid #e6e6ec;border-radius:10px;font-size:12.5px;color:#52525b;line-height:1.5;">
         <strong>Daily email limit reached (${cap}/${cap}):</strong> You won't receive additional coin notification emails for the rest of today (UTC). All coins will still be credited to your wallet automatically, and email alerts resume tomorrow.
       </div>`
    : "";

  const html = `
  <div style="background:#f5f5f7;padding:28px 14px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,sans-serif;color:#141417;line-height:1.6;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e7e7ec;border-radius:16px;overflow:hidden;box-shadow:0 6px 24px rgba(20,20,23,0.06);">
      <div style="background:#141417;padding:22px 24px;">
        <div style="display:inline-block;background:#232329;color:#FFB5D8;font-weight:700;padding:5px 11px;border-radius:8px;font-size:13px;letter-spacing:0.2px;margin-bottom:14px;">Openmi</div>
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.9px;color:#a1a1aa;margin-bottom:4px;">Wallet Coins Received</div>
        <div style="font-size:28px;font-weight:800;color:#FFB5D8;line-height:1.2;">+${amt} ${escapeHtml(coinWord)}</div>
        <div style="font-size:14px;color:#e4e4e7;margin-top:6px;">${escapeHtml(headline)}</div>
      </div>

      <div style="padding:22px 24px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#fafafa;border:1px solid #ececf0;border-radius:12px;overflow:hidden;">
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>

        <p style="margin:18px 0 18px;font-size:13.5px;color:#4a4a52;">
          Your Wallet Coins are ready to use right away. Convert them into Quota tokens or activate a Paid Pass anytime from your billing dashboard.
        </p>

        <div style="margin:0 0 8px;">
          <a href="https://www.openmi.space/pay" style="display:inline-block;background:#FFB5D8;color:#141417;text-decoration:none;font-weight:700;font-size:14px;padding:11px 20px;border-radius:10px;">View Wallet &amp; Balance &rarr;</a>
        </div>

        ${capNoticeHtml}

        <hr style="border:none;border-top:1px solid #ececf0;margin:22px 0 16px;" />
        <p style="margin:0;font-size:12px;color:#6e6e77;">
          Questions about your balance? Contact <a href="mailto:support@openmi.space" style="color:#9d174d;text-decoration:none;font-weight:600;">support@openmi.space</a> or visit <a href="https://www.openmi.space/support" style="color:#9d174d;text-decoration:none;font-weight:600;">openmi.space/support</a>.
        </p>
      </div>
    </div>
  </div>`.trim();

  return { subject, text, html };
}

export async function notifyCoinsReceived({
  userId,
  toEmail,
  coins,
  source,
  reference,
  note,
  newBalance,
  paidUntil,
  planLabel,
  occurredAt,
  subjectOverride,
  headlineOverride,
  dailyLimit = COIN_EMAIL_DAILY_LIMIT,
}) {
  const amt = Math.floor(Number(coins) || 0);
  if (amt <= 0 || !userId) {
    return { ok: false, skipped: true, error: "No coins to notify" };
  }

  const apiKey = String(process.env.RESEND_API_KEY || "").trim();
  if (!apiKey) {
    console.warn("Resend coin email skipped: RESEND_API_KEY is not set in admin-panel env");
    return { ok: false, skipped: true, error: "RESEND_API_KEY not configured on admin-panel" };
  }

  const recipient = String(toEmail || "").trim() || (await getUserEmailById(userId));
  if (!recipient) {
    return { ok: false, skipped: true, error: "User email not found" };
  }

  const cap = Math.max(1, Math.floor(Number(dailyLimit) || COIN_EMAIL_DAILY_LIMIT));
  let slot;
  try {
    slot = await supabaseFetch("/rest/v1/rpc/claim_coin_email_slot", {
      method: "POST",
      body: JSON.stringify({ p_user_id: userId, p_daily_limit: cap }),
    });
  } catch (err) {
    console.warn("claim_coin_email_slot failed (non-fatal):", err?.message || err);
    return { ok: false, skipped: true, error: err?.message || "Slot check failed" };
  }

  const allowed = Boolean(slot?.allowed);
  const sentCount = Number(slot?.sent_count ?? 0);
  const remaining = Number(slot?.remaining ?? 0);
  const dayUtc = String(slot?.day_utc ?? "");

  if (!allowed) {
    console.info(
      `Coin email suppressed for user ${userId}: daily limit (${sentCount}/${cap}) reached for ${dayUtc}`,
    );
    return {
      ok: false,
      skipped: true,
      rate_limited: true,
      sent_count: sentCount,
      daily_limit: cap,
      remaining: 0,
      day_utc: dayUtc,
    };
  }

  let resolvedBalance = newBalance;
  if (resolvedBalance === undefined || resolvedBalance === null) {
    resolvedBalance = await getUserWalletBalance(userId);
  }

  const { subject, text, html } = buildCoinReceivedEmail({
    coins: amt,
    source,
    reference,
    note,
    newBalance: resolvedBalance,
    paidUntil,
    planLabel,
    occurredAt,
    subjectOverride,
    headlineOverride,
    sentCount,
    dailyLimit: cap,
  });

  const sendRes = await sendUserEmail({ to: recipient, subject, text, html });
  if (!sendRes.ok) {
    try {
      await supabaseFetch("/rest/v1/rpc/release_coin_email_slot", {
        method: "POST",
        body: JSON.stringify({ p_user_id: userId, p_day_utc: dayUtc || null }),
      });
    } catch {
      // non-fatal
    }
    return sendRes;
  }

  return {
    ...sendRes,
    sent_count: sentCount,
    daily_limit: cap,
    remaining,
    day_utc: dayUtc,
  };
}

export async function notifySettledReferralCoins(inviteeUserId) {
  if (!inviteeUserId) return;
  try {
    const data = await supabaseFetch("/rest/v1/rpc/claim_referral_coin_notifications", {
      method: "POST",
      body: JSON.stringify({ p_invitee_id: inviteeUserId }),
    });
    if (!data || !data.found) return;

    const code = String(data.code || "").trim();
    const inviterId = String(data.inviter_id || "").trim();
    const inviterCoins = Math.floor(Number(data.inviter_coins) || 0);
    const inviterBalance = Number(data.inviter_wallet_balance);
    const inviteeId = String(data.invitee_id || "").trim();
    const inviteeCoins = Math.floor(Number(data.invitee_coins) || 0);
    const inviteeBalance = Number(data.invitee_wallet_balance);
    const rewardedAt = data.rewarded_at ? String(data.rewarded_at) : new Date().toISOString();

    const tasks = [];
    if (inviterId && inviterCoins > 0) {
      tasks.push(
        notifyCoinsReceived({
          userId: inviterId,
          coins: inviterCoins,
          source: "Referral Commission",
          reference: code || null,
          note: "Your invited friend upgraded to a Paid Pass!",
          newBalance: Number.isFinite(inviterBalance) ? inviterBalance : null,
          occurredAt: rewardedAt,
        }),
      );
    }
    if (inviteeId && inviteeCoins > 0) {
      tasks.push(
        notifyCoinsReceived({
          userId: inviteeId,
          coins: inviteeCoins,
          source: "Referral Welcome Bonus",
          reference: code || null,
          note: code
            ? `Welcome bonus for upgrading to a Paid Pass with invite code ${code}.`
            : "Welcome bonus for upgrading to a Paid Pass via referral.",
          newBalance: Number.isFinite(inviteeBalance) ? inviteeBalance : null,
          occurredAt: rewardedAt,
        }),
      );
    }
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
  } catch (err) {
    console.warn("notifySettledReferralCoins failed (non-fatal):", err?.message || err);
  }
}

export async function notifyPaymentReview({
  userId,
  decision,
  planId,
  reference,
  paidUntil,
  creditGranted,
  unitsGranted,
  decisionNote,
}) {
  const planLabel =
    planId === "ultra-30"
      ? "Ultra 30-day Pass"
      : planId === "pass-30"
        ? "30-day Paid Pass"
        : planId === "pass-15"
          ? "15-day Paid Pass"
          : planId === "wallet-topup"
            ? "Quota Top-Up"
            : planId;

  const coins = Math.max(0, Math.floor(Number(creditGranted) || 0));
  const units = Math.max(0, Math.floor(Number(unitsGranted) || 0));
  const isQuotaTopup = decision === "converted" || planId === "wallet-topup";

  if (!isQuotaTopup && decision === "approved" && coins > 0) {
    return await notifyCoinsReceived({
      userId,
      coins,
      source: "Payment Approval Bonus",
      reference,
      note: decisionNote
        ? `Operator note: ${decisionNote}`
        : `Your payment (${reference}) has been approved and your ${planLabel} is now active!`,
      paidUntil,
      planLabel,
      subjectOverride: `Your Openmi ${planLabel} is now active (+${coins} ${pluralCoins(coins)})!`,
      headlineOverride: `Your ${planLabel} is active with +${coins} bonus ${pluralCoins(coins)}!`,
    });
  }

  const email = await getUserEmailById(userId);
  if (!email) return;

  const noteLine = decisionNote ? `Operator note: ${decisionNote}` : "";

  if (isQuotaTopup && (decision === "converted" || decision === "approved")) {
    return await sendUserEmail({
      to: email,
      subject:
        decision === "converted"
          ? "Your Openmi payment was converted to Quota tokens!"
          : "Your Openmi Quota top-up is approved!",
      text: [
        `Hi,`,
        ``,
        decision === "converted"
          ? `Your payment (ref: ${reference}) has been converted into never-expiring Quota tokens.`
          : `Your Quota top-up (ref: ${reference}) has been approved and credited to your account.`,
        units > 0 ? `Tokens Added: +${units.toLocaleString("en-US")} tokens` : "",
        noteLine,
        ``,
        `View your balance anytime at https://www.openmi.space/pay`,
        `— Openmi Team`,
      ]
        .filter(Boolean)
        .join("\n"),
    });
  }

  if (decision === "approved") {
    return await sendUserEmail({
      to: email,
      subject: `Your Openmi ${planLabel} is now active!`,
      text: [
        `Hi,`,
        ``,
        `Your payment (ref: ${reference}) has been approved and your ${planLabel} is now active!`,
        units > 0 ? `Bundle Added: +${units.toLocaleString("en-US")} tokens` : "",
        paidUntil ? `Active until: ${fmtDateUtc(paidUntil)}` : "",
        noteLine,
        ``,
        `View your balance anytime at https://www.openmi.space/pay`,
        `— Openmi Team`,
      ]
        .filter(Boolean)
        .join("\n"),
    });
  } else if (decision === "rejected") {
    return await sendUserEmail({
      to: email,
      subject: `Update on your Openmi payment receipt (${reference})`,
      text: [
        `Hi,`,
        ``,
        `Unfortunately, your payment receipt (ref: ${reference}) could not be approved.`,
        noteLine.trim(),
        ``,
        `If you believe this was a mistake, please re-submit your receipt at https://www.openmi.space/pay or contact us at https://www.openmi.space/support.`,
        `— Openmi Team`,
      ]
        .filter(Boolean)
        .join("\n"),
    });
  }
}

export async function notifyPlanGranted({ userId, paidUntil, label }) {
  const email = await getUserEmailById(userId);
  if (!email) return { ok: false, skipped: true, error: "User email not found" };

  return await sendUserEmail({
    to: email,
    subject: "Your Openmi Paid Pass has been activated!",
    text: [
      `Hi,`,
      ``,
      `A Paid Pass (${label || "Paid Pass"}) has been granted to your Openmi account!`,
      paidUntil ? `Active until: ${fmtDateUtc(paidUntil)}` : "",
      ``,
      `View your balance anytime at https://www.openmi.space/pay`,
      `— Openmi Team`,
    ]
      .filter(Boolean)
      .join("\n"),
  });
}

export async function notifyWalletGranted({ userId, delta, note, newBalance, reference }) {
  return await notifyCoinsReceived({
    userId,
    coins: delta,
    source: "Admin Grant",
    reference: reference || null,
    note: note || "Wallet Coins granted by Openmi team.",
    newBalance: newBalance !== undefined ? newBalance : null,
  });
}

function sanitizeHttpUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    return u.toString();
  } catch {
    return "";
  }
}

function formatTokenCount(n) {
  const num = Math.max(0, Math.floor(Number(n) || 0));
  if (num >= 1_000_000 && num % 1_000_000 === 0) return `${num / 1_000_000}M`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (num >= 1_000 && num % 1_000 === 0) return `${num / 1_000}K`;
  return num.toLocaleString("en-US");
}

export function buildBroadcastEmail({
  subject,
  heading,
  message,
  ctaLabel,
  ctaUrl,
  compensation,
  recipientEmail,
  includeUnsubscribe = false,
  unsubscribeUrl = "{{{RESEND_UNSUBSCRIBE_URL}}}",
}) {
  const cleanSubject = String(subject || "").replace(/[\r\n]+/g, " ").trim();
  const cleanHeading = String(heading || "").replace(/[\r\n]+/g, " ").trim() || cleanSubject;
  const rawMessage = String(message || "").trim();
  const personalizedMessage = recipientEmail
    ? rawMessage.replace(/\{\{\s*email\s*\}\}/gi, String(recipientEmail).trim())
    : rawMessage;
  const safeCtaUrl = sanitizeHttpUrl(ctaUrl);
  const safeCtaLabel = String(ctaLabel || "").trim() || (safeCtaUrl ? "Open Openmi" : "");
  const resolvedUnsubscribeUrl = includeUnsubscribe
    ? String(unsubscribeUrl || "{{{RESEND_UNSUBSCRIBE_URL}}}").trim()
    : "";

  const coins = Math.max(0, Math.floor(Number(compensation?.coins) || 0));
  const tokens = Math.max(0, Math.floor(Number(compensation?.tokens) || 0));
  const passDays = Math.max(0, Math.floor(Number(compensation?.passDays) || 0));
  const passTier = String(compensation?.passTier || "paid").toLowerCase() === "ultra" ? "ultra" : "paid";
  const passTierLabel = passTier === "ultra" ? "Ultra Pass" : "Paid Pass";
  const compNote = String(compensation?.note || "").trim();
  const safeClaimUrl = sanitizeHttpUrl(compensation?.claimUrl);
  const expiresAtIso = String(compensation?.expiresAt || "").trim();
  const expiresLabel = expiresAtIso ? fmtDateUtc(expiresAtIso) : "";
  const hasComp = coins > 0 || tokens > 0 || passDays > 0;

  const compItems = [];
  if (coins > 0) compItems.push(`+${coins.toLocaleString("en-US")} ${pluralCoins(coins)}`);
  if (tokens > 0) compItems.push(`+${formatTokenCount(tokens)} Permanent Tokens`);
  if (passDays > 0) compItems.push(`+${passDays} ${passDays === 1 ? "day" : "days"} of ${passTierLabel}`);

  const textParts = [personalizedMessage];
  if (hasComp) {
    textParts.push(
      [
        "---",
        safeClaimUrl ? "Compensation waiting for your Openmi account:" : "Compensation for your Openmi account:",
        ...compItems.map((item) => `• ${item}`),
        compNote ? `Note: ${compNote}` : "",
        safeClaimUrl ? `Claim your compensation: ${safeClaimUrl}` : "View your balance at https://www.openmi.space/pay",
        expiresLabel ? `Claim before: ${expiresLabel}` : "",
        recipientEmail && safeClaimUrl ? `Locked to ${String(recipientEmail).trim()} (sign in with this email to claim).` : "",
        "---",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }
  if (safeCtaUrl) {
    textParts.push(`${safeCtaLabel}: ${safeCtaUrl}`);
  }
  textParts.push(
    "Need help? Reply to this email, contact support@openmi.space, or visit https://www.openmi.space/support.\n— The Openmi Team",
  );
  if (resolvedUnsubscribeUrl) {
    textParts.push(`Unsubscribe: ${resolvedUnsubscribeUrl}`);
  }
  const text = textParts.filter(Boolean).join("\n\n");

  const paragraphs = personalizedMessage
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map(
      (p) =>
        `<p style="margin:0 0 14px;font-size:14.5px;color:#27272a;line-height:1.65;">${escapeHtml(p).replace(/\r?\n/g, "<br />")}</p>`,
    )
    .join("");

  const compBoxHtml = hasComp
    ? `<div style="margin:20px 0;padding:18px 20px;background:#fff0f7;border:1px solid #f59ec7;border-radius:12px;">
        <div style="font-size:11.5px;text-transform:uppercase;letter-spacing:0.8px;color:#9d174d;font-weight:700;margin-bottom:6px;">${safeClaimUrl ? "Claim Your Compensation" : "Compensation Gift"}</div>
        <div style="font-size:16px;font-weight:700;color:#141417;line-height:1.45;">${compItems.map((item) => escapeHtml(item)).join(" &nbsp;&middot;&nbsp; ")}</div>
        ${compNote ? `<div style="font-size:13px;color:#52525b;margin-top:6px;">${escapeHtml(compNote)}</div>` : ""}
        ${
          safeClaimUrl
            ? `<div style="margin:14px 0 8px;">
                <a href="${escapeHtml(safeClaimUrl)}" style="display:inline-block;background:#141417;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:11px 20px;border-radius:10px;">Claim Compensation &rarr;</a>
              </div>
              <div style="font-size:12px;color:#6e6e77;line-height:1.5;">
                Click the button above and sign in${recipientEmail ? ` with <strong>${escapeHtml(String(recipientEmail).trim())}</strong>` : ""} to add this gift to your account.${expiresLabel ? ` Expires ${escapeHtml(expiresLabel)}.` : ""}
              </div>`
            : `<div style="font-size:12.5px;color:#6e6e77;margin-top:8px;">Check your balance anytime at <a href="https://www.openmi.space/pay" style="color:#9d174d;font-weight:600;text-decoration:none;">openmi.space/pay</a>.</div>`
        }
      </div>`
    : "";

  const ctaHtml = safeCtaUrl
    ? `<div style="margin:22px 0 6px;">
        <a href="${escapeHtml(safeCtaUrl)}" style="display:inline-block;background:#FFB5D8;color:#141417;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:10px;">${escapeHtml(safeCtaLabel)} &rarr;</a>
      </div>`
    : "";

  const unsubscribeHtml = resolvedUnsubscribeUrl
    ? `<p style="margin:10px 0 0;font-size:11.5px;color:#8b8b95;line-height:1.5;">
          Don't want to receive announcements like this? <a href="${escapeHtml(resolvedUnsubscribeUrl)}" style="color:#6e6e77;text-decoration:underline;">Unsubscribe</a>.
        </p>`
    : "";

  const html = `
  <div style="background:#f5f5f7;padding:28px 14px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,sans-serif;color:#141417;line-height:1.6;">
    <div style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #e7e7ec;border-radius:16px;overflow:hidden;box-shadow:0 6px 24px rgba(20,20,23,0.06);">
      <div style="background:#141417;padding:24px 26px;">
        <div style="display:inline-block;background:#232329;color:#FFB5D8;font-weight:700;padding:5px 11px;border-radius:8px;font-size:13px;letter-spacing:0.2px;margin-bottom:14px;">Openmi</div>
        <div style="font-size:22px;font-weight:800;color:#ffffff;line-height:1.28;letter-spacing:-0.02em;">${escapeHtml(cleanHeading)}</div>
      </div>

      <div style="padding:24px 26px;">
        ${paragraphs}
        ${compBoxHtml}
        ${ctaHtml}

        <hr style="border:none;border-top:1px solid #ececf0;margin:24px 0 16px;" />
        <p style="margin:0;font-size:12px;color:#6e6e77;line-height:1.55;">
          Sent to registered Openmi users. Need help or have feedback? Contact <a href="mailto:support@openmi.space" style="color:#9d174d;text-decoration:none;font-weight:600;">support@openmi.space</a> or visit <a href="https://www.openmi.space/support" style="color:#9d174d;text-decoration:none;font-weight:600;">openmi.space/support</a>.
        </p>
        ${unsubscribeHtml}
      </div>
    </div>
  </div>`.trim();

  return { subject: cleanSubject, text, html };
}

export async function sendBatchEmails(messages, { pauseMs = 0 } = {}) {
  const apiKey = String(process.env.RESEND_API_KEY || "").trim();
  if (!apiKey) {
    return {
      ok: false,
      sent: 0,
      failed: messages.length,
      errors: [{ email: "*", error: "RESEND_API_KEY not configured on admin-panel" }],
    };
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    return { ok: true, sent: 0, failed: 0, errors: [] };
  }

  const payloads = messages.map((m) => {
    const sender =
      (m.from && isValidFromAddress(m.from) ? String(m.from).trim() : "") ||
      getDefaultBroadcastFrom();
    const item = {
      from: sender,
      to: [String(m.to).trim()],
      subject: m.subject,
      text: m.text,
    };
    if (m.html) item.html = m.html;
    if (m.replyTo && isValidEmailAddress(m.replyTo)) {
      item.reply_to = String(m.replyTo).trim();
    }
    return item;
  });

  // Try Resend Batch API first (1 request for up to 100 emails)
  try {
    const resp = await fetch("https://api.resend.com/emails/batch", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payloads),
    });
    if (resp.ok) {
      return { ok: true, sent: payloads.length, failed: 0, errors: [] };
    }
    let detail = `HTTP ${resp.status}`;
    try {
      const errBody = await resp.json();
      detail = errBody?.message || errBody?.error || detail;
    } catch {
      // ignore JSON parse failure
    }
    // Auth / quota errors won't succeed per-email either
    if (resp.status === 401 || resp.status === 403 || resp.status === 429) {
      return {
        ok: false,
        sent: 0,
        failed: payloads.length,
        errors: [{ email: "*", error: detail }],
      };
    }
    console.warn(`Resend batch rejected (${resp.status}), falling back to per-email send:`, detail);
  } catch (err) {
    console.warn("Resend batch network error, falling back to per-email send:", err?.message || err);
  }

  // Fallback: send one-by-one so one bad address doesn't fail the batch
  let sent = 0;
  let failed = 0;
  const errors = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const r = await sendUserEmail({
      to: m.to,
      subject: m.subject,
      text: m.text,
      html: m.html,
      from: m.from,
      replyTo: m.replyTo,
    });
    if (r.ok) {
      sent++;
    } else {
      failed++;
      errors.push({ email: m.to, error: r.error || "Send failed" });
    }
    if (pauseMs > 0 && i < messages.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }
  return { ok: failed === 0, sent, failed, errors };
}

async function resendApiRequest(path, { method = "GET", body } = {}) {
  const apiKey = String(process.env.RESEND_API_KEY || "").trim();
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      data: null,
      error: "RESEND_API_KEY not configured on admin-panel",
    };
  }

  const headers = { Authorization: `Bearer ${apiKey}` };
  const init = { method, headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }

  try {
    const resp = await fetch(`https://api.resend.com${path}`, init);
    let data = null;
    try {
      data = await resp.json();
    } catch {
      // ignore empty or non-JSON response bodies
    }
    if (!resp.ok) {
      const detail = data?.message || data?.error || `HTTP ${resp.status}`;
      const retryAfterSec = Number(resp.headers?.get?.("retry-after"));
      return {
        ok: false,
        status: resp.status,
        data,
        error: detail,
        retryAfterMs: Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 0,
      };
    }
    return { ok: true, status: resp.status, data, error: "" };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      data: null,
      error: err?.message || String(err),
    };
  }
}

export async function listResendSegments(limit = 100) {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 100)));
  const res = await resendApiRequest(`/segments?limit=${safeLimit}`);
  if (!res.ok) {
    return { ok: false, status: res.status, segments: [], error: res.error };
  }
  const raw = Array.isArray(res.data?.data) ? res.data.data : [];
  const segments = raw
    .filter((s) => s && s.id)
    .map((s) => ({
      id: String(s.id),
      name: String(s.name || s.id),
      created_at: s.created_at ? String(s.created_at) : "",
    }));
  return { ok: true, status: res.status, segments };
}

export async function createResendSegment(name) {
  const cleanName = String(name || "").replace(/[\r\n]+/g, " ").trim().slice(0, 120);
  if (!cleanName) {
    return { ok: false, status: 400, segment: null, error: "Segment name is required." };
  }
  const res = await resendApiRequest("/segments", {
    method: "POST",
    body: { name: cleanName },
  });
  if (!res.ok) {
    return { ok: false, status: res.status, segment: null, error: res.error };
  }
  return {
    ok: true,
    status: res.status,
    segment: {
      id: String(res.data?.id || ""),
      name: String(res.data?.name || cleanName),
      created_at: new Date().toISOString(),
    },
  };
}

export async function syncContactsToResendSegment(segmentId, emails, { pauseMs = 550 } = {}) {
  const cleanSegmentId = String(segmentId || "").trim();
  if (!cleanSegmentId) {
    return { ok: false, synced: 0, failed: emails?.length || 0, errors: [{ email: "*", error: "Segment ID is required." }] };
  }
  if (!Array.isArray(emails) || emails.length === 0) {
    return { ok: true, synced: 0, failed: 0, errors: [] };
  }

  let synced = 0;
  let failed = 0;
  const errors = [];

  for (let i = 0; i < emails.length; i++) {
    const email = String(emails[i] || "").trim();
    if (!isValidEmailAddress(email)) {
      failed++;
      errors.push({ email: email || "(empty)", error: "Invalid email address" });
      continue;
    }

    let res = await resendApiRequest("/contacts", {
      method: "POST",
      body: {
        email,
        segments: [{ id: cleanSegmentId }],
      },
    });

    if (!res.ok && res.status === 429) {
      const waitMs = Math.min(2000, Math.max(600, res.retryAfterMs || 1000));
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      res = await resendApiRequest("/contacts", {
        method: "POST",
        body: {
          email,
          segments: [{ id: cleanSegmentId }],
        },
      });
    }

    // If the contact already exists and POST /contacts returns conflict, attach to segment directly
    // so we preserve the contact's existing unsubscribed status.
    if (!res.ok && (res.status === 409 || /already exists/i.test(res.error))) {
      res = await resendApiRequest(
        `/contacts/${encodeURIComponent(email)}/segments/${encodeURIComponent(cleanSegmentId)}`,
        { method: "POST" },
      );
    }

    if (res.ok) {
      synced++;
    } else {
      failed++;
      errors.push({ email, error: res.error || "Sync failed" });
      // Stop early on auth errors (invalid/restricted API key)
      if (res.status === 401 || res.status === 403) {
        const remaining = emails.length - i - 1;
        failed += remaining;
        break;
      }
    }

    if (pauseMs > 0 && i < emails.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }

  return { ok: failed === 0, synced, failed, errors };
}

export async function listResendBroadcasts(limit = 30) {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 30)));
  const res = await resendApiRequest(`/broadcasts?limit=${safeLimit}`);
  if (!res.ok) {
    return { ok: false, status: res.status, broadcasts: [], error: res.error };
  }
  const raw = Array.isArray(res.data?.data) ? res.data.data : [];
  const broadcasts = raw
    .filter((b) => b && b.id)
    .map((b) => ({
      id: String(b.id),
      segment_id: String(b.segment_id || b.audience_id || ""),
      name: String(b.name || ""),
      status: String(b.status || "draft"),
      created_at: b.created_at ? String(b.created_at) : "",
      scheduled_at: b.scheduled_at ? String(b.scheduled_at) : "",
      sent_at: b.sent_at ? String(b.sent_at) : "",
    }));
  return { ok: true, status: res.status, broadcasts };
}

export async function createResendBroadcast({
  segmentId,
  from,
  subject,
  replyTo,
  html,
  text,
  name,
  send = false,
  scheduledAt = "",
}) {
  const cleanSegmentId = String(segmentId || "").trim();
  if (!cleanSegmentId) {
    return { ok: false, status: 400, id: "", error: "Resend Segment is required." };
  }
  const sender =
    (from && isValidFromAddress(from) ? String(from).trim() : "") || getDefaultBroadcastFrom();

  const payload = {
    segment_id: cleanSegmentId,
    from: sender,
    subject: String(subject || "").trim(),
    html: String(html || ""),
    text: String(text || ""),
  };
  if (name && String(name).trim()) {
    payload.name = String(name).replace(/[\r\n]+/g, " ").trim().slice(0, 120);
  }
  if (replyTo && isValidEmailAddress(replyTo)) {
    payload.reply_to = String(replyTo).trim();
  }
  if (send) {
    payload.send = true;
    if (scheduledAt && String(scheduledAt).trim()) {
      payload.scheduled_at = String(scheduledAt).trim();
    }
  }

  const res = await resendApiRequest("/broadcasts", {
    method: "POST",
    body: payload,
  });
  if (!res.ok) {
    return { ok: false, status: res.status, id: "", data: res.data, error: res.error };
  }
  return {
    ok: true,
    status: res.status,
    id: String(res.data?.id || ""),
    data: res.data,
  };
}

export async function sendResendBroadcast(broadcastId, { scheduledAt = "" } = {}) {
  const cleanId = String(broadcastId || "").trim();
  if (!cleanId) {
    return { ok: false, status: 400, id: "", error: "Broadcast ID is required." };
  }
  const body = scheduledAt && String(scheduledAt).trim() ? { scheduled_at: String(scheduledAt).trim() } : {};
  const res = await resendApiRequest(`/broadcasts/${encodeURIComponent(cleanId)}/send`, {
    method: "POST",
    body,
  });
  if (!res.ok) {
    return { ok: false, status: res.status, id: cleanId, error: res.error };
  }
  return { ok: true, status: res.status, id: String(res.data?.id || cleanId), data: res.data };
}

export async function deleteResendBroadcast(broadcastId) {
  const cleanId = String(broadcastId || "").trim();
  if (!cleanId) {
    return { ok: false, status: 400, id: "", error: "Broadcast ID is required." };
  }
  const res = await resendApiRequest(`/broadcasts/${encodeURIComponent(cleanId)}`, {
    method: "DELETE",
  });
  if (!res.ok) {
    return { ok: false, status: res.status, id: cleanId, error: res.error };
  }
  return { ok: true, status: res.status, id: String(res.data?.id || cleanId), data: res.data };
}


