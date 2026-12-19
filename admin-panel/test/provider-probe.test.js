import assert from "node:assert/strict";
import dns from "node:dns";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";
import test from "node:test";
import { EventEmitter } from "node:events";
import settingsHandler from "../api/settings.js";
import { buildSessionCookie } from "../api/_supabase.js";
import { providerModelsUrl, requestProviderModels } from "../api/_provider-probe.js";

test("provider probes reject internal names and nonpublic IPv4 and IPv6 literals", () => {
  for (const host of [
    "localhost.", "provider.internal.", "provider.local", "127.0.0.1",
    "100.64.0.1", "169.254.1.1", "198.18.0.1", "224.0.0.1",
    "[::ffff:192.168.10.1]", "[fc00::1]", "[fe80::1]", "[2002::1]", "[3fff::1]",
  ]) {
    assert.throws(() => providerModelsUrl(`https://${host}`), { status: 400 });
  }
  assert.equal(providerModelsUrl("https://8.8.8.8/v1").pathname, "/v1/models");
  assert.equal(providerModelsUrl("https://[2606:4700::1]/v1").pathname, "/v1/models");
});

test("the connection rejects mixed DNS answers through Node's real HTTPS lookup hook", async (t) => {
  t.mock.method(dns, "lookup", (_host, options, done) => {
    assert.equal(options.all, true);
    queueMicrotask(() => done(null, [
      { address: "8.8.8.8", family: 4 }, { address: "fd00::1", family: 6 },
    ]));
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  await assert.rejects(
    requestProviderModels(providerModelsUrl("https://provider.example/v1"), "fixture", 500),
    { status: 400 },
  );
});

test("public DNS answers go to the socket unchanged and redirects are returned", async (t) => {
  const records = [{ address: "8.8.8.8", family: 4 }, { address: "2606:4700::1", family: 6 }];
  const resolver = t.mock.method(dns, "lookup", (host, _options, done) => {
    assert.equal(host, "provider.example.");
    done(null, records);
  });
  const transport = t.mock.method(https, "get", (url, options, onResponse) => {
    assert.equal(url.href, "https://provider.example.:8443/v1/models");
    assert.equal(options.agent, false);
    assert.equal(options.rejectUnauthorized, true);
    assert.equal(options.headers.Authorization, "Bearer fixture");
    options.lookup(url.hostname, { all: true }, (err, addresses) => {
      assert.ifError(err);
      assert.deepEqual(addresses, records);
    });
    const res = Object.assign(Readable.from([Buffer.from("Redirect")], { objectMode: false }), {
      statusCode: 302,
      statusMessage: "Found",
      headers: { location: "https://other.example" },
    });
    onResponse(res);
    return new EventEmitter();
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const resp = await requestProviderModels(
    providerModelsUrl("https://provider.example.:8443/v1"), "fixture", 500,
  );
  assert.equal(resp.status, 302);
  assert.equal(await resp.text(), "Redirect");
  assert.equal(transport.mock.callCount(), 1);
  assert.equal(resolver.mock.callCount(), 1);
});

test("the settings probe requires admin auth and keeps the stored key scoped to the saved URL", async (t) => {
  const env = {
    ADMIN_SESSION_SECRET: "fixture-session",
    UPSTASH_REDIS_REST_URL: "",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
    SUPABASE_URL: "https://database.example",
  };
  const original = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  const database = t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, "https://database.example/rest/v1/app_settings?id=eq.1&select=*");
    return Response.json([{ llm_base_url: "https://saved.example/v1", llm_api_key: "fixture-llm" }]);
  });
  const outbound = t.mock.method(https, "get", () => assert.fail("unexpected provider probe"));
  syncBuiltinESMExports();
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  async function probe(headers) {
    const req = {
      method: "POST",
      headers,
      body: { action: "test_llm", llm_base_url: "https://unsaved.example/v1" },
    };
    const res = { setHeader() {}, end(json) { this.body = JSON.parse(json); } };
    await settingsHandler(req, res);
    return res;
  }

  assert.equal((await probe({})).statusCode, 401);
  assert.equal(database.mock.callCount(), 0);
  const cookie = buildSessionCookie({ headers: {} }).split(";")[0];
  const res = await probe({ cookie });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /Provide an API key/);
  assert.equal(database.mock.callCount(), 1);
  assert.equal(outbound.mock.callCount(), 0);
});

test("saving settings rejects non-https, credentialed, or private llm_base_url and fallback base_url", async (t) => {
  const env = {
    ADMIN_SESSION_SECRET: "fixture-session",
    UPSTASH_REDIS_REST_URL: "",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
    SUPABASE_URL: "https://database.example",
  };
  const original = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  const database = t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (opts?.method === "PATCH") {
      assert.fail("should not PATCH invalid URLs");
    }
    return Response.json([{ id: 1, models: [] }]);
  });
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const cookie = buildSessionCookie({ headers: {} }).split(";")[0];
  async function save(body) {
    const req = { method: "PATCH", headers: { cookie }, body };
    const res = { setHeader() {}, end(json) { this.body = JSON.parse(json); } };
    await settingsHandler(req, res);
    return res;
  }

  for (const badUrl of [
    "http://openrouter.ai/api/v1",
    "https://user:pass@openrouter.ai/api/v1",
    "https://127.0.0.1/v1",
    "https://metadata.internal/v1",
  ]) {
    const res = await save({ llm_base_url: badUrl });
    assert.equal(res.statusCode, 400, `expected 400 for llm_base_url=${badUrl}`);
    assert.ok(res.body.error);

    const fbRes = await save({
      models: [
        {
          id: "test/model",
          fallbacks: [{ model: "fallback/model", base_url: badUrl }],
        },
      ],
    });
    assert.equal(fbRes.statusCode, 400, `expected 400 for fallback base_url=${badUrl}`);
    assert.ok(fbRes.body.error);
  }
  assert.ok(database.mock.callCount() >= 1);
});

