import assert from "node:assert/strict";
import { test } from "node:test";
import settingsHandler from "../api/settings.js";

test("GET and POST /api/settings expose and persist per-model main_agent_only flag", async (t) => {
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

  let storedRow = { id: 1 };
  const patchPayloads = [];

  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.startsWith("https://redis.example")) return Response.json({ result: 0 });
    if (target.includes("/rest/v1/app_settings")) {
      if (options.method === "PATCH") {
        const body = JSON.parse(options.body);
        patchPayloads.push(body);
        storedRow = { ...storedRow, ...body };
        return Response.json([storedRow]);
      }
      return Response.json([storedRow]);
    }
    throw new Error(`Unexpected fetch: ${target}`);
  };

  const request = async (method, body) => {
    const res = {
      headers: {},
      setHeader(name, value) {
        this.headers[name] = value;
      },
      end(data) {
        this.body = JSON.parse(data);
      },
    };
    await settingsHandler(
      {
        method,
        url: "/api/settings",
        body,
        headers: {
          "x-forwarded-for": "203.0.113.42",
          "x-admin-passphrase": "test-passphrase",
        },
      },
      res,
    );
    return res;
  };

  const updated = await request("POST", {
    models: [
      { id: "openmi-fast", label: "Openmi Fast", main_agent_only: true },
      { id: "openmi-pro", label: "Openmi Pro", main_agent_only: false },
    ],
    chat_models: [
      { id: "chat-lite", label: "Chat Lite", main_agent_only: true },
    ],
  });

  assert.equal(updated.statusCode, 200);
  assert.equal(patchPayloads.length, 1);
  assert.equal(patchPayloads[0].models[0].main_agent_only, true);
  assert.equal(patchPayloads[0].models[1].main_agent_only, false);
  assert.equal(patchPayloads[0].chat_models[0].main_agent_only, true);
  assert.equal(updated.body.models[0].main_agent_only, true);
  assert.equal(updated.body.models[1].main_agent_only, false);
  assert.equal(updated.body.chat_models[0].main_agent_only, true);

  const fetched = await request("GET");
  assert.equal(fetched.statusCode, 200);
  assert.equal(fetched.body.models[0].main_agent_only, true);
  assert.equal(fetched.body.models[1].main_agent_only, false);
  assert.equal(fetched.body.chat_models[0].main_agent_only, true);
});
