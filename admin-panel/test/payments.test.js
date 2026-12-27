import assert from "node:assert/strict";
import { test } from "node:test";
import paymentsHandler from "../api/payments.js";

function setupEnv(t) {
  const keys = [
    "ADMIN_PASSPHRASE",
    "ADMIN_SESSION_SECRET",
    "ADMIN_TOTP_SECRET",
    "SUPABASE_SERVICE_ROLE_KEY",
    "SUPABASE_URL",
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN",
  ];
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  delete process.env.ADMIN_TOTP_SECRET;
  process.env.ADMIN_PASSPHRASE = "test-passphrase";
  process.env.ADMIN_SESSION_SECRET = "test-session-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
  process.env.UPSTASH_REDIS_REST_URL = "https://redis.example";
  process.env.UPSTASH_REDIS_REST_TOKEN = "test-redis-token";
}

async function runGetPayments() {
  const res = {
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
    end(data) {
      this.body = JSON.parse(data);
    },
  };
  await paymentsHandler(
    {
      method: "GET",
      url: "/api/payments",
      headers: {
        "x-forwarded-for": "203.0.113.42",
        "x-admin-passphrase": "test-passphrase",
      },
    },
    res,
  );
  return res;
}

test("GET /api/payments computes 30-day financial KPIs from admin_financial_kpis RPC", async (t) => {
  setupEnv(t);

  const fetchedPaths = [];
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.startsWith("https://redis.example")) return Response.json({ result: 0 });
    fetchedPaths.push(target);

    if (target.includes("/rest/v1/payment_requests?select=*&status=eq.pending")) {
      return Response.json([
        { id: "req-1", user_id: "user-1", status: "pending", amount_myr: 25, receipt_path: "" },
      ]);
    }
    if (target.includes("/rest/v1/payment_requests?select=*&status=neq.pending")) {
      return Response.json([]);
    }
    if (target.includes("/rest/v1/rpc/admin_financial_kpis")) {
      assert.deepEqual(JSON.parse(options.body), { p_days: 30 });
      return Response.json({
        window_days: 30,
        gross_revenue_myr: 500,
        approved_payments_count: 14,
        total_units: 20_000_000,
        token_charge_count: 4200,
        cogs_usd_per_million_units: 0.5,
        myr_per_usd: 4.45,
      });
    }
    if (target.includes("/rest/v1/user_credits?")) {
      assert.ok(target.includes("user_id=in.(user-1)"));
      return Response.json([{ user_id: "user-1", balance: 3, wallet_credit: 10, paid_until: null }]);
    }
    if (target.includes("/auth/v1/admin/users/user-1")) {
      return Response.json({ id: "user-1", email: "alice@example.com" });
    }
    throw new Error(`Unexpected fetch: ${target}`);
  };

  const res = await runGetPayments();
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.pending_count, 1);
  assert.equal(res.body.requests[0].user_email, "alice@example.com");
  assert.deepEqual(res.body.financial_kpis, {
    window_days: 30,
    gross_revenue_myr: 500,
    approved_payments_count: 14,
    total_units_30d: 20_000_000,
    token_charge_count: 4200,
    est_cogs_usd: 10,
    est_cogs_myr: 44.5,
    est_gross_margin_pct: 91.1,
    cogs_usd_per_million_units: 0.5,
    myr_per_usd: 4.45,
    source: "rpc",
  });
  // Verify we did not scan all auth users
  assert.ok(!fetchedPaths.some((p) => p.includes("/auth/v1/admin/users?page=")));
});

test("GET /api/payments paginates beyond 1,000 rows when admin_financial_kpis RPC is not yet applied", async (t) => {
  setupEnv(t);

  const ledgerOffsets = [];
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.startsWith("https://redis.example")) return Response.json({ result: 0 });
    if (target.includes("/rest/v1/payment_requests?select=*&status=eq.pending")) {
      return Response.json([]);
    }
    if (target.includes("/rest/v1/payment_requests?select=*&status=neq.pending")) {
      return Response.json([]);
    }
    if (target.includes("/rest/v1/rpc/admin_financial_kpis")) {
      return new Response(
        JSON.stringify({ code: "PGRST202", message: "Could not find the function public.admin_financial_kpis" }),
        { status: 404, headers: { "Content-Type": "application/json" } },
      );
    }
    if (target.includes("/rest/v1/payment_requests?select=id,amount_myr")) {
      const parsed = new URL(target);
      const offset = Number(parsed.searchParams.get("offset") || 0);
      if (offset === 0) {
        return Response.json([
          { id: "p1", amount_myr: 45 },
          { id: "p2", amount_myr: 155 },
        ]);
      }
      return Response.json([]);
    }
    if (target.includes("/rest/v1/credit_ledger?select=id,unit_delta")) {
      const parsed = new URL(target);
      const offset = Number(parsed.searchParams.get("offset") || 0);
      ledgerOffsets.push(offset);
      if (offset === 0) {
        // Full 1,000-row page (each 10,000 units = 10,000,000 units)
        return Response.json(
          Array.from({ length: 1000 }, (_, i) => ({ id: `l-${i}`, unit_delta: -10_000, wallet_delta: 0 })),
        );
      }
      if (offset === 1000) {
        // Second page with 250 rows (2,500,000 units) + 1 fallback wallet_delta row (500,000 units)
        return Response.json([
          ...Array.from({ length: 250 }, (_, i) => ({ id: `l-2-${i}`, unit_delta: -10_000, wallet_delta: 0 })),
          { id: "l-2-wallet", unit_delta: 0, wallet_delta: -500_000 },
        ]);
      }
      return Response.json([]);
    }
    if (target.includes("/rest/v1/app_settings?id=eq.1")) {
      return Response.json([{ cogs_usd_per_million_units: 0.6, myr_per_usd: 4.5 }]);
    }
    throw new Error(`Unexpected fetch: ${target}`);
  };

  const res = await runGetPayments();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(ledgerOffsets, [0, 1000]);
  assert.deepEqual(res.body.financial_kpis, {
    window_days: 30,
    gross_revenue_myr: 200,
    approved_payments_count: 2,
    total_units_30d: 13_000_000,
    token_charge_count: 1251,
    est_cogs_usd: 7.8,
    est_cogs_myr: 35.1,
    est_gross_margin_pct: 82.5,
    cogs_usd_per_million_units: 0.6,
    myr_per_usd: 4.5,
    source: "paginated_fallback",
  });
});
