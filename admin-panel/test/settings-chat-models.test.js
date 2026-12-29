import assert from "node:assert/strict";
import { test } from "node:test";
import settingsHandler from "../api/settings.js";

test("GET and POST /api/settings expose, persist, and mask dedicated chat_models", async (t) => {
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

  let storedRow = { id: 1, chat_models: [] };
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

  const initial = await request("GET");
  assert.equal(initial.statusCode, 200);
  assert.deepEqual(initial.body.chat_models, []);

  const saved = await request("POST", {
    chat_models: [
      {
        id: "openai/gpt-4o-mini",
        display_name: "Mino Fast",
        description: "Snappy personal chat model",
        base_url: "https://api.openai.com/v1",
        api_key: "sk-chat-secret-1234",
        context_window: 128000,
        token_multiplier: 1.0,
        fallbacks: [
          {
            model: "meta-llama/llama-3.3-70b-instruct",
            base_url: "https://openrouter.ai/api/v1",
            api_key: "sk-fb-secret-5678",
          },
        ],
      },
    ],
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.body.chat_models.length, 1);
  assert.equal(saved.body.chat_models[0].id, "openai/gpt-4o-mini");
  assert.equal(saved.body.chat_models[0].display_name, "Mino Fast");
  assert.equal(saved.body.chat_models[0].has_api_key, true);
  assert.equal(saved.body.chat_models[0].api_key, undefined);
  assert.equal(saved.body.chat_models[0].fallbacks[0].has_api_key, true);
  assert.equal(saved.body.chat_models[0].fallbacks[0].api_key, undefined);

  // Updating without re-sending api_key preserves saved secrets
  const updated = await request("POST", {
    chat_models: [
      {
        id: "openai/gpt-4o-mini",
        display_name: "Mino Turbo",
        base_url: "https://api.openai.com/v1",
        api_key: "",
        fallbacks: [
          {
            model: "meta-llama/llama-3.3-70b-instruct",
            base_url: "https://openrouter.ai/api/v1",
            api_key: "",
            _orig_idx: 0,
          },
        ],
      },
    ],
  });
  assert.equal(updated.statusCode, 200);
  assert.equal(patchPayloads.at(-1).chat_models[0].api_key, "sk-chat-secret-1234");
  assert.equal(patchPayloads.at(-1).chat_models[0].fallbacks[0].api_key, "sk-fb-secret-5678");

  // Clearing all chat_models is allowed (falls back to main catalog on clients)
  const cleared = await request("POST", { chat_models: [] });
  assert.equal(cleared.statusCode, 200);
  assert.deepEqual(cleared.body.chat_models, []);
});
