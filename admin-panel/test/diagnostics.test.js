import assert from "node:assert/strict";
import dns from "node:dns";
import { EventEmitter } from "node:events";
import https from "node:https";
import { Readable } from "node:stream";
import test from "node:test";
import diagnostics from "../api/diagnostics.js";

const redisUrl = "https://redis.example.com";
const llmUrl = "https://llm.example.com/v1";
const saved = { llm_base_url: llmUrl, llm_api_key: "fixture-llm-key" };

function fixture(t, { addresses = [{ address: "8.8.8.8", family: 4 }], status = 200 } = {}) {
  Object.assign(process.env, {
    SUPABASE_URL: "https://supabase.example.com",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service-key",
    UPSTASH_REDIS_REST_URL: redisUrl,
    UPSTASH_REDIS_REST_TOKEN: "fixture-redis-token",
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url) === redisUrl) {
      const cmd = Array.isArray(options?.body) ? options.body : JSON.parse(options?.body || "[]");
      if (cmd[0] === "EVAL") return Response.json({ result: 0 });
      if (cmd[0] === "DEL") return Response.json({ result: "OK" });
      return Response.json({ result: null });
    }
    if (url === "https://supabase.example.com/functions/v1/mobile-admin") {
      return Response.json({ configured: true, valid: true });
    }
    return Response.json([saved]);
  });
  const resolve = t.mock.method(dns, "lookup", (_host, opts, callback) => {
    assert.equal(opts.all, true);
    queueMicrotask(() => callback(null, addresses));
  });
  const connections = [];
  const request = t.mock.method(https, "request", (url, options, onResponse) => {
    assert.equal(options.agent, false);
    assert.equal(options.rejectUnauthorized, true);
    const req = new EventEmitter();
    req.end = (body) => options.lookup(url.hostname, { all: true }, (err, candidates) => {
      if (err) return req.emit("error", err);
      connections.push({ url, method: options.method || "GET", headers: options.headers, body, candidates });
      const res = Readable.from([Buffer.from(JSON.stringify(
        url.hostname === "redis.example.com" ? { result: "PONG" } : { data: [{ id: "example-model" }] },
      ))]);
      res.statusCode = status;
      res.headers = { location: "https://redirect.example.com/" };
      onResponse(res);
      if (status === 302) assert.equal(res.destroyed, true);
    });
    return req;
  });
  return { resolve, connections, request };
}

async function run(body, authenticated = true, method = "POST") {
  const res = { setHeader() {}, end(raw) { this.body = JSON.parse(raw); } };
  await diagnostics({
    method,
    headers: authenticated
      ? { "x-admin-passphrase": "fixture-admin", "x-forwarded-for": "203.0.113.10" }
      : {},
    body,
  }, res);
  if (!authenticated) {
    assert.equal(res.statusCode, 401);
    return;
  }
  assert.equal(res.statusCode, 200);
  return ["redis", "llm_provider"].map((id) => res.body.checks.find((check) => check.id === id));
}

test("normal GET probes use the original HTTPS hosts and only approved DNS answers", async (t) => {
  const { resolve, connections } = fixture(t, {
    addresses: [{ address: "8.8.8.8", family: 4 }, { address: "2606:4700::1111", family: 6 }],
  });
  assert.deepEqual((await run({}, true, "GET")).map((check) => check.status), ["pass", "pass"]);
  assert.equal(resolve.mock.callCount(), 2);
  const redis = connections.find(({ method }) => method === "POST");
  assert.equal(redis.url.origin, redisUrl);
  assert.equal(redis.body, '["PING"]');
  assert.equal(redis.headers.Authorization, "Bearer fixture-redis-token");
  const llm = connections.find(({ method }) => method === "GET");
  assert.equal(llm.url.href, llmUrl + "/models");
  assert.equal(llm.candidates.length, 2);
  assert.equal(llm.headers.Authorization, "Bearer fixture-llm-key");
});

test("unauthenticated requests and URL overrides without their own credentials send no probe", async (t) => {
  const { request } = fixture(t);
  const overrides = { redis_url: "https://other.example.com", llm_base_url: "https://other.example.com" };
  await run(overrides, false);
  assert.deepEqual((await run(overrides)).map((check) => check.status), ["fail", "fail"]);
  assert.equal(request.mock.callCount(), 0);
});

test("both probes reject internal names and non-public IP literals before the HTTPS request", async (t) => {
  const { request } = fixture(t);
  for (const host of ["service.internal.", "localhost.", "127.0.0.1", "[::ffff:10.0.0.1]", "[fe90::1]"]) {
    const url = "https://" + host;
    const checks = await run({ redis_url: url, llm_base_url: url, redis_token: "test", llm_api_key: "test" });
    assert.ok(checks.every(({ detail }) => detail.includes("public host")), host);
  }
  assert.equal(request.mock.callCount(), 0);
});

test("both probes reject a DNS response containing a mix of public and private addresses", async (t) => {
  const { connections } = fixture(t, {
    addresses: [{ address: "8.8.8.8", family: 4 }, { address: "192.168.0.1", family: 4 }],
  });
  const checks = await run({});
  assert.ok(checks.every(({ detail }) => detail.includes("only to public IP addresses")));
  assert.equal(connections.length, 0);
});

test("both probes stop at redirect responses", async (t) => {
  const { request } = fixture(t, { status: 302 });
  const checks = await run({});
  assert.ok(checks.every(({ detail }) => detail.includes("redirects are not allowed")));
  assert.equal(request.mock.callCount(), 2);
});
