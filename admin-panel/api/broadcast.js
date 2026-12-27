import crypto from "node:crypto";
import { readBody, requireAdminAuth, sendJson, supabaseFetch } from "./_supabase.js";
import {
  buildBroadcastEmail,
  createResendBroadcast,
  createResendSegment,
  deleteResendBroadcast,
  getDefaultBroadcastFrom,
  isValidEmailAddress,
  isValidFromAddress,
  listResendBroadcasts,
  listResendSegments,
  sendBatchEmails,
  sendResendBroadcast,
  sendUserEmail,
  syncContactsToResendSegment,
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
const MAX_SYNC_BATCH_SIZE = 20;
const RESEND_ID_RE = /^[A-Za-z0-9_-]{4,128}$/;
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

    if (action === "resend_meta") {
      if (!String(process.env.RESEND_API_KEY || "").trim()) {
        return sendJson(res, 200, {
          ok: false,
          resend_configured: false,
          segments: [],
          broadcasts: [],
          error: "RESEND_API_KEY is not configured on admin-panel.",
        });
      }
      const [segRes, bcRes] = await Promise.all([
        listResendSegments(100),
        listResendBroadcasts(30),
      ]);
      const restrictedHint =
        segRes.status === 401 || segRes.status === 403 || bcRes.status === 401 || bcRes.status === 403
          ? " Make sure RESEND_API_KEY is a full-access Resend key (sending-only keys cannot access Segments or Broadcasts)."
          : "";
      return sendJson(res, 200, {
        ok: segRes.ok && bcRes.ok,
        resend_configured: true,
        segments: segRes.segments || [],
        broadcasts: bcRes.broadcasts || [],
        segments_error: segRes.ok ? "" : `${segRes.error || "Failed to load segments"}${restrictedHint}`,
        broadcasts_error: bcRes.ok ? "" : `${bcRes.error || "Failed to load broadcasts"}${restrictedHint}`,
      });
    }

    if (action === "resend_create_segment") {
      if (!String(process.env.RESEND_API_KEY || "").trim()) {
        return sendJson(res, 503, { error: "RESEND_API_KEY is not configured on admin-panel." });
      }
      const name = String(body.name || "").replace(/[\r\n]+/g, " ").trim();
      if (!name || name.length > 120) {
        return sendJson(res, 400, { error: "Segment name is required (max 120 characters)." });
      }
      const created = await createResendSegment(name);
      if (!created.ok) {
        return sendJson(res, created.status >= 400 && created.status < 600 ? created.status : 502, {
          error: created.error || "Failed to create Resend segment.",
        });
      }
      return sendJson(res, 200, { ok: true, segment: created.segment });
    }

    if (action === "audience_recipients") {
      const audience = String(body.audience || "all").trim().toLowerCase();
      if (!VALID_AUDIENCES.has(audience)) {
        return sendJson(res, 400, { error: `Unknown audience: ${audience}` });
      }
      const dataset = await loadAudienceDataset();
      const matched = selectRecipientsForAudience(dataset, audience);
      const emails = matched.map((r) => r.email);
      return sendJson(res, 200, {
        ok: true,
        audience,
        total: emails.length,
        emails,
      });
    }

    if (action === "resend_sync_contacts") {
      if (!String(process.env.RESEND_API_KEY || "").trim()) {
        return sendJson(res, 503, { error: "RESEND_API_KEY is not configured on admin-panel." });
      }
      const segmentId = String(body.segment_id || "").trim();
      if (!RESEND_ID_RE.test(segmentId)) {
        return sendJson(res, 400, { error: "Select a valid Resend Segment first." });
      }
      const rawEmails = Array.isArray(body.emails)
        ? body.emails
        : Array.isArray(body.recipients)
          ? body.recipients.map((r) => r?.email)
          : [];
      if (rawEmails.length === 0) {
        return sendJson(res, 400, { error: "No emails provided to sync." });
      }
      if (rawEmails.length > MAX_SYNC_BATCH_SIZE) {
        return sendJson(res, 400, { error: `Sync batch size exceeds limit of ${MAX_SYNC_BATCH_SIZE}.` });
      }
      const seen = new Set();
      const validEmails = [];
      for (const raw of rawEmails) {
        const email = String(raw || "").trim();
        if (!isValidEmailAddress(email)) continue;
        const key = email.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        validEmails.push(email);
      }
      const pauseMs = Number.isFinite(Number(body.pause_ms))
        ? Math.max(0, Math.min(2000, Math.floor(Number(body.pause_ms))))
        : 550;
      const syncRes = await syncContactsToResendSegment(segmentId, validEmails, { pauseMs });
      return sendJson(res, 200, {
        ok: syncRes.ok,
        segment_id: segmentId,
        attempted: validEmails.length,
        synced: syncRes.synced,
        failed: syncRes.failed,
        errors: syncRes.errors,
      });
    }

    if (action === "resend_broadcast_send") {
      if (!String(process.env.RESEND_API_KEY || "").trim()) {
        return sendJson(res, 503, { error: "RESEND_API_KEY is not configured on admin-panel." });
      }
      const broadcastId = String(body.broadcast_id || "").trim();
      if (!RESEND_ID_RE.test(broadcastId)) {
        return sendJson(res, 400, { error: "Invalid Resend broadcast ID." });
      }
      const rawScheduled = String(body.scheduled_at || "").trim();
      let scheduledAt = "";
      if (rawScheduled) {
        const parsedMs = Date.parse(rawScheduled);
        if (!Number.isFinite(parsedMs) || parsedMs <= Date.now()) {
          return sendJson(res, 400, { error: "Scheduled time must be a valid future date/time." });
        }
        scheduledAt = new Date(parsedMs).toISOString();
      }
      const sent = await sendResendBroadcast(broadcastId, { scheduledAt });
      if (!sent.ok) {
        return sendJson(res, sent.status >= 400 && sent.status < 600 ? sent.status : 502, {
          error: sent.error || "Failed to send Resend broadcast.",
        });
      }
      return sendJson(res, 200, {
        ok: true,
        id: sent.id,
        scheduled_at: scheduledAt || null,
      });
    }

    if (action === "resend_broadcast_delete") {
      if (!String(process.env.RESEND_API_KEY || "").trim()) {
        return sendJson(res, 503, { error: "RESEND_API_KEY is not configured on admin-panel." });
      }
      const broadcastId = String(body.broadcast_id || "").trim();
      if (!RESEND_ID_RE.test(broadcastId)) {
        return sendJson(res, 400, { error: "Invalid Resend broadcast ID." });
      }
      const deleted = await deleteResendBroadcast(broadcastId);
      if (!deleted.ok) {
        return sendJson(res, deleted.status >= 400 && deleted.status < 600 ? deleted.status : 502, {
          error: deleted.error || "Failed to delete Resend broadcast.",
        });
      }
      return sendJson(res, 200, { ok: true, id: deleted.id });
    }

    const parsed = validateBroadcastInput(body);
    if (parsed.error) {
      return sendJson(res, 400, { error: parsed.error });
    }

    const isResendBroadcastMode =
      String(body.delivery_mode || "").trim().toLowerCase() === "resend_broadcast";

    if (action === "test") {
      const testEmail = String(body.test_email || "").trim();
      if (!isValidEmailAddress(testEmail)) {
        return sendJson(res, 400, { error: "Enter a valid test recipient email address." });
      }
      let compForEmail = null;
      let claimCreated = false;
      if (!isResendBroadcastMode && parsed.compensation.enabled) {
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
        recipientEmail: isResendBroadcastMode ? "" : testEmail,
        includeUnsubscribe: isResendBroadcastMode,
        unsubscribeUrl: "https://www.openmi.space/settings",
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
      if (isResendBroadcastMode) {
        const preview = buildBroadcastEmail({
          subject: parsed.subject,
          heading: parsed.heading,
          message: parsed.message,
          ctaLabel: parsed.ctaLabel,
          ctaUrl: parsed.ctaUrl,
          compensation: null,
          recipientEmail: "",
          includeUnsubscribe: true,
          unsubscribeUrl: "#unsubscribe",
        });
        return sendJson(res, 200, {
          ok: true,
          delivery_mode: "resend_broadcast",
          segment_id: String(body.segment_id || "").trim(),
          from: parsed.from,
          preview,
        });
      }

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

    if (action === "resend_broadcast_create") {
      if (!String(process.env.RESEND_API_KEY || "").trim()) {
        return sendJson(res, 503, { error: "RESEND_API_KEY is not configured on admin-panel." });
      }
      const segmentId = String(body.segment_id || "").trim();
      if (!RESEND_ID_RE.test(segmentId)) {
        return sendJson(res, 400, { error: "Select a valid Resend Segment first." });
      }
      const sendMode = String(body.send_mode || "send").trim().toLowerCase();
      if (sendMode !== "send" && sendMode !== "draft" && sendMode !== "schedule") {
        return sendJson(res, 400, { error: `Invalid send_mode: ${sendMode}` });
      }

      let scheduledAt = "";
      if (sendMode === "schedule") {
        const rawScheduled = String(body.scheduled_at || "").trim();
        const parsedMs = Date.parse(rawScheduled);
        if (!rawScheduled || !Number.isFinite(parsedMs) || parsedMs <= Date.now()) {
          return sendJson(res, 400, { error: "Please choose a valid future date and time to schedule." });
        }
        scheduledAt = new Date(parsedMs).toISOString();
      }

      const broadcastName =
        String(body.broadcast_name || "").replace(/[\r\n]+/g, " ").trim().slice(0, 120) ||
        parsed.subject.slice(0, 120);

      const rendered = buildBroadcastEmail({
        subject: parsed.subject,
        heading: parsed.heading,
        message: parsed.message,
        ctaLabel: parsed.ctaLabel,
        ctaUrl: parsed.ctaUrl,
        compensation: null,
        recipientEmail: "",
        includeUnsubscribe: true,
        unsubscribeUrl: "{{{RESEND_UNSUBSCRIBE_URL}}}",
      });

      const created = await createResendBroadcast({
        segmentId,
        from: parsed.from,
        subject: rendered.subject,
        replyTo: parsed.replyTo || undefined,
        html: rendered.html,
        text: rendered.text,
        name: broadcastName,
        send: sendMode === "send" || sendMode === "schedule",
        scheduledAt,
      });

      if (!created.ok) {
        return sendJson(res, created.status >= 400 && created.status < 600 ? created.status : 502, {
          error: created.error || "Failed to create Resend broadcast.",
        });
      }

      return sendJson(res, 200, {
        ok: true,
        id: created.id,
        segment_id: segmentId,
        name: broadcastName,
        send_mode: sendMode,
        status: sendMode === "draft" ? "draft" : sendMode === "schedule" ? "scheduled" : "queued",
        scheduled_at: scheduledAt || null,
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
