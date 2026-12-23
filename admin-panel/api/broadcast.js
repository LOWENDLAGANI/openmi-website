import { readBody, requireAdminAuth, sendJson, supabaseFetch } from "./_supabase.js";
import {
  buildBroadcastEmail,
  getDefaultBroadcastFrom,
  isValidEmailAddress,
  isValidFromAddress,
  sendBatchEmails,
  sendUserEmail,
} from "./_email.js";

const VALID_AUDIENCES = new Set([
  "all",
  "free",
  "paid",
  "ultra",
  "unconfirmed",
  "waitlist",
  "all_and_waitlist",
]);

const MAX_BATCH_SIZE = 50;

function isCurrentlyBanned(user) {
  if (!user?.banned_until) return false;
  const ts = Date.parse(user.banned_until);
  return Number.isFinite(ts) && ts > Date.now();
}

async function fetchAllAuthUsers() {
  const all = [];
  const perPage = 200;
  for (let page = 1; page <= 50; page++) {
    const data = await supabaseFetch(`/auth/v1/admin/users?page=${page}&per_page=${perPage}`);
    const batch = Array.isArray(data?.users) ? data.users : [];
    all.push(...batch);
    if (batch.length < perPage) break;
  }
  return all;
}

async function fetchActiveWaitlist() {
  try {
    const rows = await supabaseFetch(
      "/rest/v1/windows_waitlist?status=eq.active&select=email,created_at&order=created_at.asc&limit=5000",
    );
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

async function loadAudienceDataset() {
  const [rawUsers, creditRows, waitlistRows] = await Promise.all([
    fetchAllAuthUsers(),
    supabaseFetch("/rest/v1/user_credits?select=user_id,paid_until,ultra_until").catch(() => []),
    fetchActiveWaitlist(),
  ]);

  const creditMap = new Map();
  if (Array.isArray(creditRows)) {
    for (const row of creditRows) {
      creditMap.set(row.user_id, row);
    }
  }

  const nowMs = Date.now();
  const byEmail = new Map();
  const signedUpUsers = [];

  for (const u of rawUsers) {
    if (isCurrentlyBanned(u)) continue;
    const email = String(u?.email || "").trim();
    if (!isValidEmailAddress(email)) continue;
    const key = email.toLowerCase();
    if (byEmail.has(key)) continue;

    const c = creditMap.get(u.id);
    const isUltra = Boolean(c?.ultra_until && Date.parse(c.ultra_until) > nowMs);
    const isPaid = !isUltra && Boolean(c?.paid_until && Date.parse(c.paid_until) > nowMs);
    const unconfirmed = !u.email_confirmed_at;

    const entry = {
      user_id: u.id,
      email,
      plan: isUltra ? "ultra" : isPaid ? "paid" : "free",
      unconfirmed,
      created_at: u.created_at || "",
    };
    byEmail.set(key, entry);
    signedUpUsers.push(entry);
  }

  signedUpUsers.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.email.localeCompare(b.email));

  const waitlistSeen = new Set();
  const waitlistEntries = [];
  for (const w of waitlistRows) {
    const email = String(w?.email || "").trim();
    if (!isValidEmailAddress(email)) continue;
    const key = email.toLowerCase();
    if (waitlistSeen.has(key)) continue;
    waitlistSeen.add(key);
    const existingAccount = byEmail.get(key);
    waitlistEntries.push({
      user_id: existingAccount ? existingAccount.user_id : null,
      email: existingAccount ? existingAccount.email : email,
      plan: existingAccount ? existingAccount.plan : "waitlist",
      unconfirmed: existingAccount ? existingAccount.unconfirmed : false,
      created_at: w.created_at || "",
    });
  }

  return { signedUpUsers, waitlistEntries, byEmail };
}

export function selectRecipientsForAudience(dataset, audience) {
  const { signedUpUsers, waitlistEntries, byEmail } = dataset;
  switch (audience) {
    case "all":
      return signedUpUsers;
    case "free":
      return signedUpUsers.filter((u) => u.plan === "free");
    case "paid":
      return signedUpUsers.filter((u) => u.plan === "paid");
    case "ultra":
      return signedUpUsers.filter((u) => u.plan === "ultra");
    case "unconfirmed":
      return signedUpUsers.filter((u) => u.unconfirmed);
    case "waitlist":
      return waitlistEntries;
    case "all_and_waitlist": {
      const merged = [...signedUpUsers];
      for (const w of waitlistEntries) {
        if (!byEmail.has(w.email.toLowerCase())) {
          merged.push(w);
        }
      }
      return merged;
    }
    default:
      return [];
  }
}

function parseCompensation(body) {
  const coins = Math.max(0, Math.min(100000, Math.floor(Number(body.comp_coins) || 0)));
  const passDays = Math.max(0, Math.min(365, Math.floor(Number(body.comp_pass_days) || 0)));
  const passTier = String(body.comp_pass_tier || "paid").trim().toLowerCase() === "ultra" ? "ultra" : "paid";
  const note = String(body.comp_note || "").trim().slice(0, 240);
  return {
    coins,
    passDays,
    passTier,
    note: note || (coins > 0 || passDays > 0 ? "Apology & compensation from Openmi" : ""),
    enabled: coins > 0 || passDays > 0,
  };
}

function validateBroadcastInput(body) {
  const subject = String(body.subject || "").replace(/[\r\n]+/g, " ").trim();
  const heading = String(body.heading || "").replace(/[\r\n]+/g, " ").trim();
  const message = String(body.message || "").trim();
  const ctaLabel = String(body.cta_label || "").trim().slice(0, 80);
  const ctaUrl = String(body.cta_url || "").trim().slice(0, 500);
  const rawFrom = String(body.from || "").trim();
  const rawReplyTo = String(body.reply_to || "").trim();

  if (!subject || subject.length > 200) {
    return { error: "Subject is required (max 200 characters)." };
  }
  if (!message || message.length > 20000) {
    return { error: "Message body is required (max 20,000 characters)." };
  }
  if (rawFrom && !isValidFromAddress(rawFrom)) {
    return { error: 'Invalid "From" address format. Use e.g. Openmi <hello@openmi.space>.' };
  }
  if (rawReplyTo && !isValidEmailAddress(rawReplyTo)) {
    return { error: 'Invalid "Reply-To" email address.' };
  }
  if (ctaUrl) {
    try {
      const u = new URL(ctaUrl);
      if (u.protocol !== "https:" && u.protocol !== "http:") {
        return { error: "CTA URL must start with https:// or http://." };
      }
    } catch {
      return { error: "CTA URL must be a valid https:// or http:// URL." };
    }
  }

  const from = rawFrom || getDefaultBroadcastFrom();
  const compensation = parseCompensation(body);

  return {
    subject,
    heading,
    message,
    ctaLabel,
    ctaUrl,
    from,
    replyTo: rawReplyTo || "",
    compensation,
  };
}

async function grantCompensationToUser(userId, compensation) {
  if (!userId || !compensation.enabled) return { ok: true, granted: false };
  try {
    if (compensation.coins > 0) {
      await supabaseFetch("/rest/v1/rpc/admin_grant_credit", {
        method: "POST",
        body: JSON.stringify({
          p_user_id: userId,
          p_wallet_delta: compensation.coins,
          p_note: compensation.note,
          p_actor: "admin-panel-broadcast",
        }),
      });
    }
    if (compensation.passDays > 0) {
      await supabaseFetch("/rest/v1/rpc/admin_set_pass", {
        method: "POST",
        body: JSON.stringify({
          p_user_id: userId,
          p_days: compensation.passDays,
          p_note: compensation.note,
          p_actor: "admin-panel-broadcast",
          p_tier: compensation.passTier,
        }),
      });
    }
    return { ok: true, granted: true };
  } catch (err) {
    return { ok: false, granted: false, error: err?.message || "Compensation grant failed" };
  }
}

export default async function handler(req, res) {
  try {
    if (!(await requireAdminAuth(req, res))) return;

    if (req.method === "GET") {
      const dataset = await loadAudienceDataset();
      const counts = {};
      for (const aud of VALID_AUDIENCES) {
        counts[aud] = selectRecipientsForAudience(dataset, aud).length;
      }
      return sendJson(res, 200, {
        counts,
        default_from: getDefaultBroadcastFrom(),
        receipt_from: String(process.env.RECEIPT_FROM_EMAIL || "").trim() || "Openmi Billing <billing@openmi.space>",
        resend_configured: Boolean(String(process.env.RESEND_API_KEY || "").trim()),
      });
    }

    if (req.method !== "POST") {
      return sendJson(res, 405, { error: "Method not allowed" });
    }

    const body = await readBody(req);
    const action = String(body.action || "preview").trim().toLowerCase();

    const parsed = validateBroadcastInput(body);
    if (parsed.error) {
      return sendJson(res, 400, { error: parsed.error });
    }

    if (action === "test") {
      const testEmail = String(body.test_email || "").trim();
      if (!isValidEmailAddress(testEmail)) {
        return sendJson(res, 400, { error: "Enter a valid test recipient email address." });
      }
      const rendered = buildBroadcastEmail({
        subject: `[TEST] ${parsed.subject}`,
        heading: parsed.heading,
        message: parsed.message,
        ctaLabel: parsed.ctaLabel,
        ctaUrl: parsed.ctaUrl,
        compensation: parsed.compensation.enabled ? parsed.compensation : null,
        recipientEmail: testEmail,
      });
      const sendRes = await sendUserEmail({
        to: testEmail,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        from: parsed.from,
        replyTo: parsed.replyTo || undefined,
      });
      if (!sendRes.ok) {
        return sendJson(res, 502, {
          ok: false,
          to: testEmail,
          from: parsed.from,
          error: sendRes.error || "Failed to send test email",
        });
      }
      return sendJson(res, 200, {
        ok: true,
        to: testEmail,
        from: parsed.from,
      });
    }

    if (action === "preview") {
      const audience = String(body.audience || "all").trim().toLowerCase();
      if (!VALID_AUDIENCES.has(audience)) {
        return sendJson(res, 400, { error: `Unknown audience: ${audience}` });
      }
      const dataset = await loadAudienceDataset();
      const matched = selectRecipientsForAudience(dataset, audience);
      const recipients = matched.map((r) => ({ user_id: r.user_id || null, email: r.email }));
      const withAccountCount = recipients.filter((r) => Boolean(r.user_id)).length;
      const sampleRecipient = recipients[0]?.email || "user@example.com";
      const preview = buildBroadcastEmail({
        subject: parsed.subject,
        heading: parsed.heading,
        message: parsed.message,
        ctaLabel: parsed.ctaLabel,
        ctaUrl: parsed.ctaUrl,
        compensation: parsed.compensation.enabled ? parsed.compensation : null,
        recipientEmail: sampleRecipient,
      });

      return sendJson(res, 200, {
        ok: true,
        audience,
        from: parsed.from,
        total: recipients.length,
        with_account_count: withAccountCount,
        waitlist_only_count: recipients.length - withAccountCount,
        sample_emails: recipients.slice(0, 10).map((r) => r.email),
        recipients,
        preview,
      });
    }

    if (action === "send_batch") {
      if (!String(process.env.RESEND_API_KEY || "").trim()) {
        return sendJson(res, 503, { error: "RESEND_API_KEY is not configured on admin-panel." });
      }

      let batchRecipients = [];
      if (Array.isArray(body.recipients)) {
        if (body.recipients.length === 0) {
          return sendJson(res, 400, { error: "No recipients provided in batch." });
        }
        if (body.recipients.length > MAX_BATCH_SIZE) {
          return sendJson(res, 400, { error: `Batch size exceeds limit of ${MAX_BATCH_SIZE}.` });
        }
        const seen = new Set();
        for (const item of body.recipients) {
          const email = String(item?.email || "").trim();
          if (!isValidEmailAddress(email)) continue;
          const key = email.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          batchRecipients.push({
            email,
            user_id: item?.user_id ? String(item.user_id).trim() : null,
          });
        }
      } else {
        const audience = String(body.audience || "all").trim().toLowerCase();
        if (!VALID_AUDIENCES.has(audience)) {
          return sendJson(res, 400, { error: `Unknown audience: ${audience}` });
        }
        const offset = Math.max(0, Math.floor(Number(body.offset) || 0));
        const limit = Math.max(1, Math.min(MAX_BATCH_SIZE, Math.floor(Number(body.limit) || 25)));
        const dataset = await loadAudienceDataset();
        const matched = selectRecipientsForAudience(dataset, audience);
        batchRecipients = matched.slice(offset, offset + limit).map((r) => ({
          email: r.email,
          user_id: r.user_id || null,
        }));
      }

      if (batchRecipients.length === 0) {
        return sendJson(res, 200, {
          ok: true,
          attempted: 0,
          sent: 0,
          failed: 0,
          granted: 0,
          grant_failed: 0,
          skipped_comp_no_account: 0,
          errors: [],
          grant_errors: [],
        });
      }

      let granted = 0;
      let grantFailed = 0;
      let skippedCompNoAccount = 0;
      const grantErrors = [];
      const emailMessages = [];

      for (const r of batchRecipients) {
        let includeCompBox = false;
        if (parsed.compensation.enabled) {
          if (r.user_id) {
            const grantRes = await grantCompensationToUser(r.user_id, parsed.compensation);
            if (grantRes.ok && grantRes.granted) {
              granted++;
              includeCompBox = true;
            } else {
              grantFailed++;
              grantErrors.push({ email: r.email, user_id: r.user_id, error: grantRes.error });
            }
          } else {
            skippedCompNoAccount++;
          }
        }

        const rendered = buildBroadcastEmail({
          subject: parsed.subject,
          heading: parsed.heading,
          message: parsed.message,
          ctaLabel: parsed.ctaLabel,
          ctaUrl: parsed.ctaUrl,
          compensation: includeCompBox ? parsed.compensation : null,
          recipientEmail: r.email,
        });

        emailMessages.push({
          to: r.email,
          subject: rendered.subject,
          text: rendered.text,
          html: rendered.html,
          from: parsed.from,
          replyTo: parsed.replyTo || undefined,
        });
      }

      const sendRes = await sendBatchEmails(emailMessages, { pauseMs: 550 });

      return sendJson(res, 200, {
        ok: sendRes.ok && grantFailed === 0,
        attempted: batchRecipients.length,
        sent: sendRes.sent,
        failed: sendRes.failed,
        granted,
        grant_failed: grantFailed,
        skipped_comp_no_account: skippedCompNoAccount,
        errors: sendRes.errors,
        grant_errors: grantErrors,
      });
    }

    return sendJson(res, 400, { error: `Unknown action: ${action}` });
  } catch (err) {
    return sendJson(res, err.status || 500, { error: err.message });
  }
}
