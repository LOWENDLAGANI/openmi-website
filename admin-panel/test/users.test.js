import assert from "node:assert/strict";
import { test } from "node:test";
import usersHandler, { extractUserSignupPlatform, normalizeSignupPlatform } from "../api/users.js";

test("normalizeSignupPlatform accepts canonical platforms and rejects unknown values", () => {
  assert.equal(normalizeSignupPlatform("cli"), "cli");
  assert.equal(normalizeSignupPlatform("CLI"), "cli");
  assert.equal(normalizeSignupPlatform(" android "), "android");
  assert.equal(normalizeSignupPlatform("Website"), "website");
  assert.equal(normalizeSignupPlatform("desktop"), "desktop");
  assert.equal(normalizeSignupPlatform("admin"), "admin");
  assert.equal(normalizeSignupPlatform(""), null);
  assert.equal(normalizeSignupPlatform(null), null);
  assert.equal(normalizeSignupPlatform("ios"), null);
});

test("extractUserSignupPlatform reads user_metadata and raw_user_meta_data", () => {
  assert.equal(extractUserSignupPlatform({ user_metadata: { signup_platform: "android" } }), "android");
  assert.equal(extractUserSignupPlatform({ raw_user_meta_data: { signup_platform: "cli" } }), "cli");
  assert.equal(extractUserSignupPlatform({ user_metadata: {} }), null);
  assert.equal(extractUserSignupPlatform(null), null);
});

test("GET /api/users includes signup_platform and platform_counts", async (t) => {
  const keys = [
    "ADMIN_PASSPHRASE",
    "ADMIN_SESSION_SECRET",
    "ADMIN_TOTP_SECRET",
    "SUPABASE_SERVICE_ROLE_KEY",
    "SUPABASE_URL",
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN",
  ];
  const previous = new Map(keys.map((k) => [k, process.env[k]]));
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
    for (const [k, v] of previous) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  delete process.env.ADMIN_TOTP_SECRET;
  process.env.ADMIN_PASSPHRASE = "test-passphrase";
  process.env.ADMIN_SESSION_SECRET = "test-session-secret";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
  process.env.UPSTASH_REDIS_REST_URL = "https://redis.example";
  process.env.UPSTASH_REDIS_REST_TOKEN = "test-redis-token";

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.startsWith("https://redis.example")) {
      return Response.json({ result: 0 });
    }
    if (s.includes("/auth/v1/admin/users")) {
      return Response.json({
        users: [
          { id: "u-web", email: "web@example.com", created_at: "2026-12-23T01:00:00Z", user_metadata: { signup_platform: "website" } },
          { id: "u-cli", email: "cli@example.com", created_at: "2026-12-23T02:00:00Z", user_metadata: { signup_platform: "cli" } },
          { id: "u-and", email: "and@example.com", created_at: "2026-12-23T03:00:00Z", user_metadata: { signup_platform: "android" } },
          { id: "u-old", email: "old@example.com", created_at: "2026-11-01T00:00:00Z", user_metadata: {} },
        ],
      });
    }
    if (s.includes("/rest/v1/user_credits")) {
      return Response.json([]);
    }
    throw new Error(`Unexpected fetch: ${s}`);
  };

  const res = {
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
    end(data) {
      this.body = JSON.parse(data);
    },
  };

  await usersHandler(
    {
      method: "GET",
      headers: {
        "x-forwarded-for": "203.0.113.42",
        "x-admin-passphrase": "test-passphrase",
      },
    },
    res,
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.total, 4);
  assert.deepEqual(res.body.platform_counts, {
    cli: 1,
    android: 1,
    website: 1,
    other: 0,
    unknown: 1,
  });
  const byId = Object.fromEntries(res.body.users.map((u) => [u.id, u.signup_platform]));
  assert.deepEqual(byId, {
    "u-web": "website",
    "u-cli": "cli",
    "u-and": "android",
    "u-old": null,
  });
});
