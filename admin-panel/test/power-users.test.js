import assert from "node:assert/strict";
import { test } from "node:test";
import powerUsersHandler from "../api/power-users.js";

test("GET /api/power-users applies the selected range and validates custom dates", async (t) => {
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
    if (target.includes("/rest/v1/rpc/admin_top_token_users")) {
      rpcBodies.push(JSON.parse(options.body));
      return Response.json([]);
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
    await powerUsersHandler(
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

  const custom = await request("/api/power-users?range=custom&from=2026-12-01&to=2026-12-02");
  assert.equal(custom.statusCode, 200);
  assert.deepEqual(rpcBodies[0], {
    p_from: "2026-12-01T00:00:00.000Z",
    p_to: "2026-12-03T00:00:00.000Z",
  });

  const invalid = await request("/api/power-users?range=custom&from=2026-12-03&to=2026-12-02");
  assert.equal(invalid.statusCode, 400);
  assert.equal(rpcBodies.length, 1);
});
