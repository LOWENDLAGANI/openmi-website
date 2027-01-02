import assert from "node:assert/strict";
import { test } from "node:test";
import analyticsHandler from "../api/analytics.js";

test("GET /api/analytics validates filters and forwards parameters to admin_analytics_summary RPC", async (t) => {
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

  const rpcBodies = [];
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.startsWith("https://redis.example")) return Response.json({ result: 0 });
    if (target.includes("/rest/v1/rpc/admin_analytics_summary")) {
      rpcBodies.push(JSON.parse(options.body));
      return Response.json({
        overview: { total_events: 42, dau: 5, wau: 12, mau: 28 },
        countries: [{ country: "MY", actors: 10, events: 25, paid_users: 3, free_users: 5 }],
        platforms: [{ platform: "android", actors: 8, events: 20, paid_users: 2, free_users: 4 }],
      });
    }
    throw new Error(`Unexpected fetch: ${target}`);
  };

  const request = async (path) => {
    const res = {
      headers: {},
      setHeader(name, value) {
        this.headers[name] = value;
      },
      end(data) {
        this.body = JSON.parse(data);
      },
    };
    await analyticsHandler(
      {
        method: "GET",
        url: path,
        headers: {
          "x-forwarded-for": "203.0.113.42",
          "x-admin-passphrase": "test-passphrase",
        },
      },
      res,
    );
    return res;
  };

  const ok = await request("/api/analytics?days=7&platform=android&tier=paid");
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(rpcBodies[0], {
    p_days: 7,
    p_platform: "android",
    p_tier: "paid",
  });
  assert.equal(ok.body.overview.total_events, 42);
  assert.equal(ok.body.filters.days, 7);

  const defaultAll = await request("/api/analytics");
  assert.equal(defaultAll.statusCode, 200);
  assert.deepEqual(rpcBodies[1], {
    p_days: 30,
    p_platform: null,
    p_tier: null,
  });

  const badDays = await request("/api/analytics?days=14");
  assert.equal(badDays.statusCode, 400);

  const badPlatform = await request("/api/analytics?platform=xbox");
  assert.equal(badPlatform.statusCode, 400);

  const badTier = await request("/api/analytics?tier=enterprise");
  assert.equal(badTier.statusCode, 400);

  assert.equal(rpcBodies.length, 2);
});

test("GET /api/analytics?resource=live validates window/filters and forwards to admin_live_presence RPC", async (t) => {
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

  const rpcBodies = [];
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.startsWith("https://redis.example")) return Response.json({ result: 0 });
    if (target.includes("/rest/v1/rpc/admin_live_presence")) {
      rpcBodies.push(JSON.parse(options.body));
      return Response.json({
        active_now: 14,
        active_15m: 29,
        streaming_now: 4,
        by_platform: [{ platform: "desktop", active_now: 6, streaming_now: 2 }],
        by_source: [{ source: "byok", active_now: 5, streaming_now: 1 }],
      });
    }
    throw new Error(`Unexpected fetch: ${target}`);
  };

  const request = async (path) => {
    const res = {
      headers: {},
      setHeader(name, value) {
        this.headers[name] = value;
      },
      end(data) {
        this.body = JSON.parse(data);
      },
    };
    await analyticsHandler(
      {
        method: "GET",
        url: path,
        headers: {
          "x-forwarded-for": "203.0.113.42",
          "x-admin-passphrase": "test-passphrase",
        },
      },
      res,
    );
    return res;
  };

  const ok = await request("/api/analytics?resource=live&platform=desktop&tier=free&window=240");
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(rpcBodies[0], {
    p_window_secs: 240,
    p_platform: "desktop",
    p_tier: "free",
  });
  assert.equal(ok.body.active_now, 14);
  assert.equal(ok.body.streaming_now, 4);

  const badWindow = await request("/api/analytics?resource=live&window=10");
  assert.equal(badWindow.statusCode, 400);

  const badPlatform = await request("/api/analytics?resource=live&platform=switch");
  assert.equal(badPlatform.statusCode, 400);

  assert.equal(rpcBodies.length, 1);
});

