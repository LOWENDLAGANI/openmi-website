import crypto from "node:crypto";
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
const CLAIM_BASE_URL = "https://www.openmi.space/claim";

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
  const tokens = Math.max(0, Math.min(1_000_000_000, Math.floor(Number(body.comp_tokens) || 0)));
  const passDays = Math.max(0, Math.min(365, Math.floor(Number(body.comp_pass_days) || 0)));
  const passTier = String(body.comp_pass_tier || "paid").trim().toLowerCase() === "ultra" ? "ultra" : "paid";
  const rawExpires = body.comp_expires_days;
  let expiresDays = null;
  if (rawExpires !== undefined && rawExpires !== null && String(rawExpires).trim() !== "") {
    const parsedDays = Math.floor(Number(rawExpires));
    if (Number.isFinite(parsedDays) && parsedDays > 0) {
      expiresDays = Math.min(365, parsedDays);
    }
  }
  const note = String(body.comp_note || "").trim().slice(0, 240);
  const enabled = coins > 0 || tokens > 0 || passDays > 0;
  return {
    coins,
    tokens,
    passDays,
    passTier,
    expiresDays,
    note: note || (enabled ? "Apology & compensation from Openmi" : ""),
    enabled,
  };
}

function computeExpiresAtIso(expiresDays) {
  if (!expiresDays || expiresDays <= 0) return null;
  return new Date(Date.now() + expiresDays * 86400_000).toISOString();
}

function buildClaimUrl(rawToken) {
  return `${CLAIM_BASE_URL}?token=${encodeURIComponent(rawToken)}`;
}

function sha256Hex(raw) {
  return crypto.createHash("sha256").update(String(raw), "utf8").digest("hex");
}

function generateClaimToken() {
  return crypto.randomBytes(24).toString("base64url");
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

async function createCompensationClaimsBatch(recipients, compensation, campaignId) {
  const expiresAt = computeExpiresAtIso(compensation.expiresDays);
  const prepared = recipients.map((r) => {
    const rawToken = generateClaimToken();
    return {
      email: r.email,
      rawToken,
      claimUrl: buildClaimUrl(rawToken),
      expiresAt,
      row: {
        token_hash: sha256Hex(rawToken),
        campaign_id: campaignId,
        recipient_email: r.email.toLowerCase(),
        recipient_user_id: r.user_id || null,
        coins: compensation.coins,
        tokens: compensation.tokens,
        pass_days: compensation.passDays,
        pass_tier: compensation.passTier,
        note: compensation.note,
        expires_at: expiresAt,
      },
    };
  });

  await supabaseFetch("/rest/v1/compensation_claims", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify(prepared.map((p) => p.row)),
  });

  const byEmail = new Map();
  for (const p of prepared) {
    byEmail.set(p.email.toLowerCase(), { claimUrl: p.claimUrl, expiresAt: p.expiresAt });
  }
  return { byEmail, expiresAt, createdCount: prepared.length };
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
      let compForEmail = null;
      let claimCreated = false;
      if (parsed.compensation.enabled) {
        const campaignId = `test-${Date.now()}`;
        const created = await createCompensationClaimsBatch(
          [{ email: testEmail, user_id: null }],
          parsed.compensation,
          campaignId,
        );
        const entry = created.byEmail.get(testEmail.toLowerCase());
        compForEmail = {
          ...parsed.compensation,
          claimUrl: entry.claimUrl,
          expiresAt: entry.expiresAt,
        };
        claimCreated = true;
      }
      const rendered = buildBroadcastEmail({
        subject: `[TEST] ${parsed.subject}`,
        heading: parsed.heading,
        message: parsed.message,
        ctaLabel: parsed.ctaLabel,
        ctaUrl: parsed.ctaUrl,
        compensation: compForEmail,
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
        claim_created: claimCreated,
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
      const previewComp = parsed.compensation.enabled
        ? {
            ...parsed.compensation,
            claimUrl: buildClaimUrl("PREVIEW_CLAIM_LINK"),
            expiresAt: computeExpiresAtIso(parsed.compensation.expiresDays),
          }
        : null;
      const preview = buildBroadcastEmail({
        subject: parsed.subject,
        heading: parsed.heading,
        message: parsed.message,
        ctaLabel: parsed.ctaLabel,
        ctaUrl: parsed.ctaUrl,
        compensation: previewComp,
        recipientEmail: sampleRecipient,
      });

      return sendJson(res, 200, {
        ok: true,
        audience,
        campaign_id: `bc-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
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
          claims_created: 0,
          claim_failed: 0,
          errors: [],
          claim_errors: [],
        });
      }

      const campaignId =
        String(body.campaign_id || "")
          .trim()
          .replace(/[^A-Za-z0-9_-]/g, "")
          .slice(0, 64) || `bc-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;

      let claimsByEmail = new Map();
      let claimsCreated = 0;
      let claimFailed = 0;
      const claimErrors = [];

      if (parsed.compensation.enabled) {
        try {
          const created = await createCompensationClaimsBatch(
            batchRecipients,
            parsed.compensation,
            campaignId,
          );
          claimsByEmail = created.byEmail;
          claimsCreated = created.createdCount;
        } catch (err) {
          claimFailed = batchRecipients.length;
          const errMsg = err?.message || "Failed to create compensation claim links";
          claimErrors.push({ email: "*", error: errMsg });
          return sendJson(res, 502, {
            ok: false,
            error: `Could not create compensation claim links: ${errMsg}`,
            attempted: batchRecipients.length,
            sent: 0,
            failed: batchRecipients.length,
            claims_created: 0,
            claim_failed: claimFailed,
            errors: [],
            claim_errors: claimErrors,
          });
        }
      }

      const emailMessages = [];
      for (const r of batchRecipients) {
        const claimEntry = claimsByEmail.get(r.email.toLowerCase());
        const compForEmail =
          parsed.compensation.enabled && claimEntry
            ? {
                ...parsed.compensation,
                claimUrl: claimEntry.claimUrl,
                expiresAt: claimEntry.expiresAt,
              }
            : null;

        const rendered = buildBroadcastEmail({
          subject: parsed.subject,
          heading: parsed.heading,
          message: parsed.message,
          ctaLabel: parsed.ctaLabel,
          ctaUrl: parsed.ctaUrl,
          compensation: compForEmail,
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
        ok: sendRes.ok && claimFailed === 0,
        campaign_id: campaignId,
        attempted: batchRecipients.length,
        sent: sendRes.sent,
        failed: sendRes.failed,
        claims_created: claimsCreated,
        claim_failed: claimFailed,
        errors: sendRes.errors,
        claim_errors: claimErrors,
      });
    }

    return sendJson(res, 400, { error: `Unknown action: ${action}` });
  } catch (err) {
    return sendJson(res, err.status || 500, { error: err.message });
  }
}
