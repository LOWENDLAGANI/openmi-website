import assert from "node:assert/strict";
import { test } from "node:test";
import broadcast from "../api/broadcast.js";
import { buildBroadcastEmail } from "../api/_email.js";

async function request(method, headers = {}, body) {
  headers = { "x-forwarded-for": "203.0.113.42", ...headers };
  const response = {
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
    end(data) {
      this.body = JSON.parse(data);
    },
  };
  await broadcast({ method, headers, body }, response);
  return response;
}

function withEnv(t, overrides) {
  const keys = [
    "ADMIN_PASSPHRASE",
    "ADMIN_SESSION_SECRET",
    "ADMIN_TOTP_SECRET",
    "SUPABASE_SERVICE_ROLE_KEY",
    "SUPABASE_URL",
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN",
    "RESEND_API_KEY",
    "BROADCAST_FROM_EMAIL",
    "RECEIPT_FROM_EMAIL",
    ...Object.keys(overrides),
  ];
  const previous = new Map(keys.map((k) => [k, process.env[k]]));
  t.after(() => {
    for (const [k, v] of previous) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  delete process.env.ADMIN_TOTP_SECRET;
  delete process.env.BROADCAST_FROM_EMAIL;
  Object.assign(
    process.env,
    {
      UPSTASH_REDIS_REST_URL: "https://redis.example",
      UPSTASH_REDIS_REST_TOKEN: "test-redis-token",
    },
    overrides,
  );
}

test("broadcast API rejects unauthenticated requests", async (t) => {
  withEnv(t, {
    ADMIN_PASSPHRASE: "secret-pass",
    ADMIN_SESSION_SECRET: "session-secret",
    SUPABASE_SERVICE_ROLE_KEY: "service-key",
    SUPABASE_URL: "https://supabase.example",
  });
  const res = await request("GET", {});
  assert.equal(res.statusCode, 401);
});

test("broadcast GET computes audience counts and excludes banned users", async (t) => {
  const passphrase = "secret-pass";
  withEnv(t, {
    ADMIN_PASSPHRASE: passphrase,
    ADMIN_SESSION_SECRET: "session-secret",
    SUPABASE_SERVICE_ROLE_KEY: "service-key",
    SUPABASE_URL: "https://supabase.example",
    RESEND_API_KEY: "re_test_key",
  });

  const futureIso = new Date(Date.now() + 7 * 86400_000).toISOString();
  const authUsers = [
    { id: "u-free", email: "free@example.com", email_confirmed_at: "2026-01-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z" },
    { id: "u-paid", email: "paid@example.com", email_confirmed_at: "2026-01-02T00:00:00Z", created_at: "2026-01-02T00:00:00Z" },
    { id: "u-ultra", email: "ultra@example.com", email_confirmed_at: "2026-01-03T00:00:00Z", created_at: "2026-01-03T00:00:00Z" },
    { id: "u-unconf", email: "unconf@example.com", email_confirmed_at: null, created_at: "2026-01-04T00:00:00Z" },
    { id: "u-banned", email: "banned@example.com", banned_until: futureIso, email_confirmed_at: "2026-01-05T00:00:00Z", created_at: "2026-01-05T00:00:00Z" },
  ];
  const creditRows = [
    { user_id: "u-paid", paid_until: futureIso, ultra_until: null },
    { user_id: "u-ultra", paid_until: futureIso, ultra_until: futureIso },
  ];
  const waitlistRows = [
    { email: "free@example.com", created_at: "2026-01-01T00:00:00Z" },
    { email: "waitonly@example.com", created_at: "2026-01-06T00:00:00Z" },
  ];

  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const u = String(url);
    if (u === "https://redis.example") {
      const cmd = JSON.parse(options.body || "[]");
      if (cmd[0] === "EVAL") return Response.json({ result: 0 });
      if (cmd[0] === "DEL") return Response.json({ result: "OK" });
      return Response.json({ result: null });
    }
    if (u.includes("/functions/v1/mobile-admin")) {
      return Response.json({ configured: true, valid: true });
    }
    if (u.includes("/auth/v1/admin/users")) return Response.json({ users: authUsers });
    if (u.includes("/rest/v1/user_credits")) return Response.json(creditRows);
    if (u.includes("/rest/v1/windows_waitlist")) return Response.json(waitlistRows);
    throw new Error(`Unexpected fetch: ${url}`);
  });

  const res = await request("GET", { "x-admin-passphrase": passphrase });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.default_from, "Openmi <hello@openmi.space>");
  assert.equal(res.body.resend_configured, true);
  assert.deepEqual(res.body.counts, {
    all: 4,
    free: 2,
    paid: 1,
    ultra: 1,
    unconfirmed: 1,
    waitlist: 2,
    all_and_waitlist: 5,
  });
});

test("broadcast preview, test email, and batched send with click-to-claim compensation and fallback", async (t) => {
  const passphrase = "secret-pass";
  withEnv(t, {
    ADMIN_PASSPHRASE: passphrase,
    ADMIN_SESSION_SECRET: "session-secret",
    SUPABASE_SERVICE_ROLE_KEY: "service-key",
    SUPABASE_URL: "https://supabase.example",
    RESEND_API_KEY: "re_test_key",
  });

  const rpcCalls = [];
  const claimInsertBatches = [];
  const resendBatchCalls = [];
  const resendSingleCalls = [];
  let failBatchOnce = false;

  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const u = String(url);
    if (u === "https://redis.example") {
      const cmd = JSON.parse(options.body || "[]");
      if (cmd[0] === "EVAL") return Response.json({ result: 0 });
      if (cmd[0] === "DEL") return Response.json({ result: "OK" });
      return Response.json({ result: null });
    }
    if (u.includes("/functions/v1/mobile-admin")) {
      return Response.json({ configured: true, valid: true });
    }
    if (u.includes("/auth/v1/admin/users")) {
      return Response.json({
        users: [
          { id: "u-1", email: "alice@example.com", email_confirmed_at: "2026-01-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z" },
        ],
      });
    }
    if (u.includes("/rest/v1/user_credits")) return Response.json([]);
    if (u.includes("/rest/v1/windows_waitlist")) {
      return Response.json([{ email: "wait@example.com", created_at: "2026-01-02T00:00:00Z" }]);
    }
    if (u.includes("/rest/v1/compensation_claims")) {
      claimInsertBatches.push(JSON.parse(options.body));
      return new Response("", { status: 201 });
    }
    if (u.includes("/rest/v1/rpc/")) {
      rpcCalls.push({ url: u, body: JSON.parse(options.body) });
      return Response.json({ ok: true });
    }
    if (u === "https://api.resend.com/emails/batch") {
      const payload = JSON.parse(options.body);
      resendBatchCalls.push(payload);
      if (failBatchOnce) {
        failBatchOnce = false;
        return Response.json({ message: "Validation error" }, { status: 422 });
      }
      return Response.json({ data: payload.map((_, i) => ({ id: `id_${i}` })) });
    }
    if (u === "https://api.resend.com/emails") {
      const payload = JSON.parse(options.body);
      resendSingleCalls.push(payload);
      return Response.json({ id: "single_id" });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });

  const authHeaders = { "x-admin-passphrase": passphrase };

  // 1. Rejects javascript: CTA URL
  const badCta = await request("POST", authHeaders, {
    action: "preview",
    audience: "all",
    subject: "Sorry!",
    message: "Hello",
    cta_url: "javascript:alert(1)",
  });
  assert.equal(badCta.statusCode, 400);

  // 2. Preview all_and_waitlist with tokens + coins + pass days + expiry
  const prev = await request("POST", authHeaders, {
    action: "preview",
    audience: "all_and_waitlist",
    subject: "Sorry about sign-up",
    message: "Hi {{email}},\n\nWe fixed the bug <script>alert(1)</script>.",
    cta_label: "Return",
    cta_url: "https://www.openmi.space/dashboard",
    comp_tokens: 2000000,
    comp_coins: 50,
    comp_pass_days: 7,
    comp_pass_tier: "paid",
    comp_expires_days: 14,
  });
  assert.equal(prev.statusCode, 200);
  assert.equal(prev.body.total, 2);
  assert.equal(prev.body.with_account_count, 1);
  assert.equal(prev.body.waitlist_only_count, 1);
  assert.ok(prev.body.campaign_id);
  assert.ok(prev.body.preview.html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!prev.body.preview.html.includes("<script>"));
  assert.ok(prev.body.preview.html.includes("+50 Wallet Coins"));
  assert.ok(prev.body.preview.html.includes("+2M Permanent Tokens"));
  assert.ok(prev.body.preview.html.includes("+7 days of Paid Pass"));
  assert.ok(prev.body.preview.html.includes("Claim Compensation &rarr;"));
  assert.ok(prev.body.preview.html.includes("https://www.openmi.space/claim?token=PREVIEW_CLAIM_LINK"));
  assert.equal(claimInsertBatches.length, 0);

  // 3. Test send creates a real claim row for test_email and does NOT auto-grant RPCs
  const testRes = await request("POST", authHeaders, {
    action: "test",
    test_email: "owner@example.com",
    subject: "Sorry about sign-up",
    message: "Body text",
    comp_tokens: 1000000,
    comp_coins: 50,
    comp_expires_days: 14,
  });
  assert.equal(testRes.statusCode, 200);
  assert.equal(testRes.body.claim_created, true);
  assert.equal(rpcCalls.length, 0);
  assert.equal(claimInsertBatches.length, 1);
  assert.equal(claimInsertBatches[0].length, 1);
  assert.equal(claimInsertBatches[0][0].recipient_email, "owner@example.com");
  assert.equal(claimInsertBatches[0][0].tokens, 1000000);
  assert.equal(claimInsertBatches[0][0].coins, 50);
  assert.equal(claimInsertBatches[0][0].token_hash.length, 64);
  assert.ok(claimInsertBatches[0][0].expires_at);
  assert.equal(resendSingleCalls.length, 1);
  assert.equal(resendSingleCalls[0].subject, "[TEST] Sorry about sign-up");
  assert.equal(resendSingleCalls[0].from, "Openmi <hello@openmi.space>");
  assert.ok(resendSingleCalls[0].html.includes("https://www.openmi.space/claim?token="));

  // 4. Send batch creates unique claim links for ALL recipients (never auto-grants RPCs)
  const sendRes = await request("POST", authHeaders, {
    action: "send_batch",
    campaign_id: prev.body.campaign_id,
    subject: "Sorry about sign-up",
    message: "We fixed it!",
    comp_tokens: 2000000,
    comp_coins: 50,
    comp_pass_days: 7,
    comp_pass_tier: "paid",
    comp_expires_days: 14,
    comp_note: "Apology gift",
    recipients: [
      { user_id: "u-1", email: "alice@example.com" },
      { user_id: null, email: "wait@example.com" },
    ],
  });
  assert.equal(sendRes.statusCode, 200);
  assert.equal(sendRes.body.sent, 2);
  assert.equal(sendRes.body.failed, 0);
  assert.equal(sendRes.body.claims_created, 2);
  assert.equal(sendRes.body.claim_failed, 0);
  assert.equal(rpcCalls.length, 0);

  assert.equal(claimInsertBatches.length, 2);
  const batchRows = claimInsertBatches[1];
  assert.equal(batchRows.length, 2);
  assert.equal(batchRows[0].recipient_email, "alice@example.com");
  assert.equal(batchRows[0].recipient_user_id, "u-1");
  assert.equal(batchRows[0].tokens, 2000000);
  assert.equal(batchRows[0].coins, 50);
  assert.equal(batchRows[0].pass_days, 7);
  assert.equal(batchRows[1].recipient_email, "wait@example.com");
  assert.equal(batchRows[1].recipient_user_id, null);
  assert.notEqual(batchRows[0].token_hash, batchRows[1].token_hash);

  assert.equal(resendBatchCalls.length, 1);
  const [aliceMsg, waitMsg] = resendBatchCalls[0];
  assert.equal(aliceMsg.to[0], "alice@example.com");
  assert.ok(aliceMsg.html.includes("Claim Your Compensation"));
  assert.ok(aliceMsg.html.includes("https://www.openmi.space/claim?token="));
  assert.equal(waitMsg.to[0], "wait@example.com");
  assert.ok(waitMsg.html.includes("Claim Your Compensation"));
  assert.ok(waitMsg.html.includes("https://www.openmi.space/claim?token="));
  // Ensure each recipient received a distinct claim URL
  const aliceUrl = aliceMsg.text.match(/https:\/\/www\.openmi\.space\/claim\?token=[A-Za-z0-9_-]+/)?.[0];
  const waitUrl = waitMsg.text.match(/https:\/\/www\.openmi\.space\/claim\?token=[A-Za-z0-9_-]+/)?.[0];
  assert.ok(aliceUrl && waitUrl);
  assert.notEqual(aliceUrl, waitUrl);

  // 5. Batch 422 automatically falls back to individual sends
  failBatchOnce = true;
  const fallbackRes = await request("POST", authHeaders, {
    action: "send_batch",
    subject: "Fallback test",
    message: "Hello!",
    recipients: [{ user_id: "u-1", email: "alice@example.com" }],
  });
  assert.equal(fallbackRes.statusCode, 200);
  assert.equal(fallbackRes.body.sent, 1);
  assert.equal(resendSingleCalls.length, 2);
});

test("buildBroadcastEmail renders safe plain text and HTML with tokens and claim link", () => {
  const out = buildBroadcastEmail({
    subject: "Update",
    message: "Line 1\nLine 2\n\nSecond paragraph for {{email}}",
    recipientEmail: "dev@example.com",
    ctaLabel: "Open",
    ctaUrl: "https://www.openmi.space",
    compensation: {
      tokens: 1500000,
      coins: 25,
      passDays: 3,
      passTier: "ultra",
      note: "Sorry for the downtime",
      claimUrl: "https://www.openmi.space/claim?token=abc1234567890123456",
      expiresAt: "2027-01-06T00:00:00.000Z",
    },
  });
  assert.equal(out.subject, "Update");
  assert.ok(out.text.includes("Second paragraph for dev@example.com"));
  assert.ok(out.text.includes("+1.5M Permanent Tokens"));
  assert.ok(out.text.includes("Claim your compensation: https://www.openmi.space/claim?token=abc1234567890123456"));
  assert.ok(out.html.includes("Line 1<br />Line 2"));
  assert.ok(out.html.includes('href="https://www.openmi.space/"'));
  assert.ok(out.html.includes('href="https://www.openmi.space/claim?token=abc1234567890123456"'));
  assert.ok(out.html.includes("+1.5M Permanent Tokens"));
  assert.ok(out.html.includes("+3 days of Ultra Pass"));
});
