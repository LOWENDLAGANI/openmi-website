import assert from "node:assert/strict";
import { test } from "node:test";
import auth from "../api/auth.js";
import waitlist from "../api/_waitlist.js";
import { _resetLocalUpstashStateForTests } from "../api/_upstash.js";

async function request(handler, method, headers = {}, body) {
  headers = { "x-forwarded-for": "203.0.113.20", ...headers };
  const response = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(data) { this.body = JSON.parse(data); },
  };
  await handler({ method, headers, body }, response);
  return response;
}

test("admin authentication with optional MFA", async (t) => {
  _resetLocalUpstashStateForTests();
  const passphrase = "test-only-passphrase";
  const env = {
    ADMIN_PASSPHRASE: passphrase,
    ADMIN_SESSION_SECRET: "test-only-session-secret",
    SUPABASE_SERVICE_ROLE_KEY: "test-only-service-key",
    SUPABASE_URL: "https://supabase.example",
    UPSTASH_REDIS_REST_URL: "https://redis.example",
    UPSTASH_REDIS_REST_TOKEN: "test-only-redis-token",
  };
  const previous = new Map(
    [...Object.keys(env), "ADMIN_TOTP_SECRET"].map((key) => [key, process.env[key]]),
  );
  t.after(() => {
    _resetLocalUpstashStateForTests();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, env);
  delete process.env.ADMIN_TOTP_SECRET;

  let revoked = false;
  const fetchMock = t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://supabase.example/functions/v1/mobile-admin") {
      return Response.json({
        configured: true,
        valid: JSON.parse(options.body).passphrase === passphrase,
      });
    }
    if (url === "https://redis.example") {
      const cmd = JSON.parse(options.body || "[]");
      if (cmd[0] === "EVAL") return Response.json({ result: 0 });
      if (cmd[0] === "DEL") return Response.json({ result: "OK" });
      if (cmd[0] === "MGET") {
        return Response.json({ result: [revoked ? "1" : null, null] });
      }
      const key = cmd[1];
      return Response.json({ result: revoked && String(key).startsWith("openmi:admin:revoked:") ? "1" : null });
    }
    assert.match(url, /^https:\/\/supabase\.example\/rest\/v1\/windows_waitlist\?/);
    return Response.json([{ id: "fixture" }]);
  });
  // RFC 6238 SHA-1 fixture at 59 seconds, truncated to the app's six digits.
  t.mock.method(Date, "now", () => 59_000);
  const login = (body) => request(auth, "POST", {}, body);
  const cookie = (res) => res.headers["Set-Cookie"].split(";")[0];
  const read = (headers) => request(waitlist, "GET", headers);
  const passHeaders = [
    { "x-admin-passphrase": passphrase },
    { authorization: `Bearer ${passphrase}` },
  ];

  for (const headers of passHeaders) assert.equal((await read(headers)).statusCode, 200);
  const legacyCookie = cookie(await login({ passphrase }));
  assert.equal((await read({ cookie: legacyCookie })).statusCode, 200);

  process.env.ADMIN_TOTP_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  const callsBeforeDenials = fetchMock.mock.callCount();
  for (const headers of [...passHeaders, { cookie: legacyCookie }]) {
    assert.equal((await read(headers)).statusCode, 401);
  }
  assert.equal(fetchMock.mock.callCount(), callsBeforeDenials);

  const missingTotp = await login({ passphrase });
  assert.equal(missingTotp.body.code, "totp_invalid");
  assert.equal(missingTotp.headers["Set-Cookie"], undefined);

  const totp = "287082";
  const session = cookie(await login({ passphrase, totp }));
  assert.deepEqual((await read({ cookie: session })).body, { entries: [{ id: "fixture" }] });
  revoked = true;
  assert.equal((await read({ cookie: session })).statusCode, 401);

  delete process.env.ADMIN_SESSION_SECRET;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const missingKey = await login({ passphrase, totp });
  assert.equal(missingKey.statusCode, 503);
  assert.equal(missingKey.headers["Set-Cookie"], undefined);
});

test("admin login fails open to in-memory lockout and revocation when Upstash is not configured", async (t) => {
  _resetLocalUpstashStateForTests();
  const passphrase = "test-only-passphrase";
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
  t.after(() => {
    _resetLocalUpstashStateForTests();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  process.env.ADMIN_PASSPHRASE = passphrase;
  process.env.ADMIN_SESSION_SECRET = "test-only-session-secret";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only-service-key";
  process.env.SUPABASE_URL = "https://supabase.example";
  delete process.env.ADMIN_TOTP_SECRET;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;

  const fetchMock = t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://supabase.example/functions/v1/mobile-admin") {
      return Response.json({
        configured: true,
        valid: JSON.parse(options.body).passphrase === passphrase,
      });
    }
    if (String(url).startsWith("https://supabase.example/rest/v1/windows_waitlist")) {
      return Response.json([{ id: "fixture" }]);
    }
    assert.fail(`unexpected upstream fetch: ${url}`);
  });

  const statusRes = await request(auth, "GET");
  assert.equal(statusRes.statusCode, 200);
  assert.deepEqual(statusRes.body, {
    configured: true,
    authenticated: false,
    totpRequired: false,
  });
  assert.equal(fetchMock.mock.callCount(), 0);

  // Login succeeds without Upstash and session works.
  const loginRes = await request(auth, "POST", {}, { passphrase });
  assert.equal(loginRes.statusCode, 200);
  const sessionCookie = loginRes.headers["Set-Cookie"].split(";")[0];
  assert.equal((await request(waitlist, "GET", { cookie: sessionCookie })).statusCode, 200);

  // Logout revokes the session locally even without Upstash.
  const logoutRes = await request(auth, "DELETE", { cookie: sessionCookie });
  assert.equal(logoutRes.statusCode, 200);
  assert.equal((await request(waitlist, "GET", { cookie: sessionCookie })).statusCode, 401);

  // Brute-force lockout is still enforced in memory (5 bad attempts -> 6th returns 429).
  const attackerHeaders = { "x-forwarded-for": "198.51.100.77" };
  for (let i = 0; i < 5; i++) {
    const bad = await request(auth, "POST", attackerHeaders, { passphrase: "wrong" });
    assert.equal(bad.statusCode, 401);
  }
  const locked = await request(auth, "POST", attackerHeaders, { passphrase });
  assert.equal(locked.statusCode, 429);
  assert.equal(locked.body.code, "rate_limited");
});

test("admin auth fails open and trips circuit breaker when Upstash errors", async (t) => {
  _resetLocalUpstashStateForTests();
  const passphrase = "test-only-passphrase";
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
  t.after(() => {
    _resetLocalUpstashStateForTests();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  process.env.ADMIN_PASSPHRASE = passphrase;
  process.env.ADMIN_SESSION_SECRET = "test-only-session-secret";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only-service-key";
  process.env.SUPABASE_URL = "https://supabase.example";
  process.env.UPSTASH_REDIS_REST_URL = "https://redis.example";
  process.env.UPSTASH_REDIS_REST_TOKEN = "test-only-redis-token";
  delete process.env.ADMIN_TOTP_SECRET;

  let redisHits = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://redis.example") {
      redisHits += 1;
      return new Response("quota exceeded", { status: 429 });
    }
    if (url === "https://supabase.example/functions/v1/mobile-admin") {
      return Response.json({
        configured: true,
        valid: JSON.parse(options.body).passphrase === passphrase,
      });
    }
    if (String(url).startsWith("https://supabase.example/rest/v1/windows_waitlist")) {
      return Response.json([{ id: "fixture" }]);
    }
    assert.fail(`unexpected fetch: ${url}`);
  });

  // First login hits Redis once, trips circuit breaker, and succeeds via local fallback.
  const loginRes = await request(auth, "POST", {}, { passphrase });
  assert.equal(loginRes.statusCode, 200);
  assert.equal(redisHits, 1);

  // Subsequent authenticated requests do NOT hammer the tripped Redis circuit breaker.
  const sessionCookie = loginRes.headers["Set-Cookie"].split(";")[0];
  assert.equal((await request(waitlist, "GET", { cookie: sessionCookie })).statusCode, 200);
  assert.equal((await request(waitlist, "GET", { cookie: sessionCookie })).statusCode, 200);
  assert.equal(redisHits, 1);
});

