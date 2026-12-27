// Hybrid in-memory + optional Upstash Redis REST helper for Admin Panel Vercel API routes.
// Uses UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN when configured and healthy.
// Always fails open to bounded in-memory lockout and session revocation when Upstash is
// unconfigured, unreachable, timed out, or over quota, with a short circuit breaker to
// avoid repeated latency spikes and unnecessary Redis commands.

const REDIS_TIMEOUT_MS = 2000;
const REDIS_CIRCUIT_COOLDOWN_MS = 60_000;
const ADMIN_MAX_FAILURES = 5;
const ADMIN_LOCKOUT_SECS = 900; // 15 minutes
const LOCAL_MAX_ENTRIES = 2000;

const localLoginState = new Map();
const localRevokedNonces = new Map();
let localRevokedBeforeMs = 0;
let redisCircuitOpenUntilMs = 0;

export function _resetLocalUpstashStateForTests() {
  localLoginState.clear();
  localRevokedNonces.clear();
  localRevokedBeforeMs = 0;
  redisCircuitOpenUntilMs = 0;
}

function getUpstashSettings() {
  const url = String(process.env.UPSTASH_REDIS_REST_URL || "").trim().replace(/\/+$/, "");
  const token = String(process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  if (!url && !token) return null;
  return { url, token };
}

function getUpstashConfig() {
  const cfg = getUpstashSettings();
  return cfg?.url && cfg.token ? cfg : null;
}

function isRedisAvailable() {
  return Boolean(getUpstashConfig()) && Date.now() >= redisCircuitOpenUntilMs;
}

function tripRedisCircuit() {
  redisCircuitOpenUntilMs = Date.now() + REDIS_CIRCUIT_COOLDOWN_MS;
}

function pruneMapByExpiry(map, nowMs, getExpiry) {
  if (map.size < LOCAL_MAX_ENTRIES) return;
  for (const [k, v] of map) {
    if (getExpiry(v) <= nowMs) map.delete(k);
  }
  while (map.size >= LOCAL_MAX_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function getLocalLoginLockRetrySecs(key, nowMs) {
  const entry = localLoginState.get(key);
  if (!entry) return 0;
  if (entry.lockedUntilMs > nowMs) {
    return Math.max(1, Math.ceil((entry.lockedUntilMs - nowMs) / 1000));
  }
  if (entry.expiresAtMs <= nowMs) {
    localLoginState.delete(key);
  }
  return 0;
}

function recordLocalLoginAttempt(key, nowMs) {
  pruneMapByExpiry(localLoginState, nowMs, (e) => Math.max(e.lockedUntilMs, e.expiresAtMs));
  const existing = localLoginState.get(key);
  const count = existing && existing.expiresAtMs > nowMs ? existing.count : 0;
  const nextCount = count + 1;
  if (nextCount >= ADMIN_MAX_FAILURES) {
    localLoginState.set(key, {
      count: 0,
      lockedUntilMs: nowMs + ADMIN_LOCKOUT_SECS * 1000,
      expiresAtMs: nowMs + ADMIN_LOCKOUT_SECS * 1000,
    });
  } else {
    localLoginState.set(key, {
      count: nextCount,
      lockedUntilMs: 0,
      expiresAtMs: nowMs + ADMIN_LOCKOUT_SECS * 1000,
    });
  }
}

export function getRequestIp(req) {
  // Prefer platform-appended headers; never trust client-spoofable cf-connecting-ip
  // or the left-most x-forwarded-for entry.
  const vercelXff = req.headers?.["x-vercel-forwarded-for"];
  if (typeof vercelXff === "string" && vercelXff.trim()) {
    const hops = vercelXff.split(",").map((s) => s.trim()).filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }
  const real = req.headers?.["x-real-ip"];
  if (typeof real === "string" && real.trim()) return real.trim();
  const xff = req.headers?.["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    const hops = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }
  return req.socket?.remoteAddress || "unknown";
}

async function redisCommand(command) {
  const cfg = getUpstashConfig();
  if (!cfg?.url || !cfg.token) return undefined;
  if (Date.now() < redisCircuitOpenUntilMs) return undefined;

  try {
    const resp = await fetch(cfg.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
    });
    if (!resp.ok) {
      console.warn("[admin:_upstash] Upstash HTTP", resp.status, "— falling back to local state");
      tripRedisCircuit();
      return undefined;
    }
    const json = await resp.json();
    if (json && Object.hasOwn(json, "error")) {
      console.warn("[admin:_upstash] Upstash error:", json.error, "— falling back to local state");
      tripRedisCircuit();
      return undefined;
    }
    return json?.result;
  } catch (err) {
    console.warn("[admin:_upstash] Upstash request failed:", err, "— falling back to local state");
    tripRedisCircuit();
    return undefined;
  }
}

// Reserve an attempt before checking credentials. The lock check and write must
// be atomic so concurrent requests cannot all pass the same lock check.
const RESERVE_ADMIN_LOGIN_ATTEMPT = `
local lockTtl = redis.call("TTL", KEYS[1])
if lockTtl >= 0 then
  return math.max(1, lockTtl)
end
if lockTtl ~= -2 then
  return redis.error_reply("Admin login lock has no expiry")
end

local count = tonumber(redis.call("GET", KEYS[2]) or "0")
if count + 1 >= tonumber(ARGV[1]) then
  redis.call("SET", KEYS[1], "1", "EX", ARGV[2])
  redis.call("DEL", KEYS[2])
elseif count == 0 or redis.call("TTL", KEYS[2]) == -1 then
  redis.call("SET", KEYS[2], count + 1, "EX", ARGV[2])
else
  redis.call("INCR", KEYS[2])
end
return 0
`;

export async function reserveAdminLoginAttempt(ip) {
  const key = ip && ip !== "unknown" ? ip : "unknown";
  const nowMs = Date.now();

  // Check local in-memory lockout first so already-locked IPs are blocked
  // immediately without spending an Upstash Redis command.
  const localRetry = getLocalLoginLockRetrySecs(key, nowMs);
  if (localRetry > 0) {
    return { status: "locked", retryAfterSecs: localRetry };
  }

  if (key !== "unknown" && isRedisAvailable()) {
    const result = await redisCommand([
      "EVAL", RESERVE_ADMIN_LOGIN_ATTEMPT, 2,
      `openmi:admin:lock:${key}`, `openmi:admin:fail:${key}`,
      ADMIN_MAX_FAILURES, ADMIN_LOCKOUT_SECS,
    ]);
    if (result === 0) {
      recordLocalLoginAttempt(key, nowMs);
      return { status: "allowed" };
    }
    if (Number.isSafeInteger(result) && result > 0) {
      localLoginState.set(key, {
        count: 0,
        lockedUntilMs: nowMs + result * 1000,
        expiresAtMs: nowMs + result * 1000,
      });
      return { status: "locked", retryAfterSecs: result };
    }
  }

  // Fail open to the in-memory brute-force lockout when Upstash is unconfigured or unavailable.
  recordLocalLoginAttempt(key, nowMs);
  return { status: "allowed" };
}

export async function clearAdminLoginFailures(ip) {
  const key = ip && ip !== "unknown" ? ip : "unknown";
  localLoginState.delete(key);
  if (key === "unknown" || !isRedisAvailable()) return;
  await redisCommand(["DEL", `openmi:admin:fail:${key}`, `openmi:admin:lock:${key}`]);
}

export async function revokeAdminSessionNonce(nonce, ttlSecs = 12 * 60 * 60) {
  if (!nonce) return true;
  const boundedTtl = Math.max(60, Math.min(24 * 60 * 60, Math.ceil(ttlSecs)));
  const nowMs = Date.now();
  pruneMapByExpiry(localRevokedNonces, nowMs, (exp) => exp);
  localRevokedNonces.set(nonce, nowMs + boundedTtl * 1000);

  if (isRedisAvailable()) {
    await redisCommand(["SET", `openmi:admin:revoked:${nonce}`, "1", "EX", boundedTtl]);
  }
  return true;
}

export async function revokeAllAdminSessions() {
  const nowMs = Date.now();
  localRevokedBeforeMs = Math.max(localRevokedBeforeMs, nowMs);
  if (isRedisAvailable()) {
    await redisCommand(["SET", "openmi:admin:revoked_before", String(nowMs)]);
  }
  return true;
}

// Checks local revocation state first, then Upstash in a single MGET call.
// Fails open (returns false) if Upstash is unconfigured or unreachable so
// Redis outages never lock admins out of the panel.
export async function isAdminSessionRevoked(nonce, issuedAtMs) {
  const nowMs = Date.now();
  const localNonceExp = localRevokedNonces.get(nonce);
  if (localNonceExp !== undefined) {
    if (localNonceExp > nowMs) return true;
    localRevokedNonces.delete(nonce);
  }
  if (localRevokedBeforeMs > 0 && issuedAtMs <= localRevokedBeforeMs) {
    return true;
  }

  if (!isRedisAvailable()) return false;

  const res = await redisCommand([
    "MGET",
    `openmi:admin:revoked:${nonce}`,
    "openmi:admin:revoked_before",
  ]);
  if (!Array.isArray(res) || res.length < 2) {
    // Upstash unavailable or unexpected reply — fail open using local state.
    return false;
  }

  const [revoked, rawBefore] = res;
  if (revoked === "1") {
    pruneMapByExpiry(localRevokedNonces, nowMs, (exp) => exp);
    localRevokedNonces.set(nonce, nowMs + 12 * 60 * 60 * 1000);
    return true;
  }

  if (typeof rawBefore === "string" && /^\d+$/.test(rawBefore)) {
    const revokedBefore = Number(rawBefore);
    if (Number.isSafeInteger(revokedBefore) && revokedBefore > 0) {
      localRevokedBeforeMs = Math.max(localRevokedBeforeMs, revokedBefore);
      return issuedAtMs <= revokedBefore;
    }
  }
  return false;
}

export async function clearUserCooldown(userId) {
  if (!userId || !isRedisAvailable()) return;
  await redisCommand([
    "DEL",
    `openmi:rl:cooldown:${userId}`,
    `openmi:rl:strikes:${userId}`,
    `openmi:rl:conc:${userId}`,
  ]);
}

const QUEUE_SNAPSHOT_LUA = `
local poolsKey = KEYS[1]
local nowMs = tonumber(ARGV[1])
redis.call("ZREMRANGEBYSCORE", poolsKey, "-inf", nowMs - 900000)
local pools = redis.call("ZRANGE", poolsKey, 0, 49)
local out = {}
for i = 1, #pools do
  local p = pools[i]
  local activePaidKey = "openmi:q:active:paid:" .. p
  local activeFreeKey = "openmi:q:active:free:" .. p
  local waitUltraKey  = "openmi:q:wait:ultra:" .. p
  local waitPaidKey   = "openmi:q:wait:paid:" .. p
  local waitFreeKey   = "openmi:q:wait:free:" .. p
  local hbKey         = "openmi:q:hb:" .. p
  local aimdKey       = "openmi:q:aimd:" .. p

  redis.call("ZREMRANGEBYSCORE", activePaidKey, "-inf", nowMs)
  redis.call("ZREMRANGEBYSCORE", activeFreeKey, "-inf", nowMs)
  local stale = redis.call("ZRANGEBYSCORE", hbKey, "-inf", nowMs)
  if #stale > 0 then
    for j = 1, #stale do
      local id = stale[j]
      redis.call("ZREM", waitUltraKey, id)
      redis.call("ZREM", waitPaidKey, id)
      redis.call("ZREM", waitFreeKey, id)
    end
    redis.call("ZREMRANGEBYSCORE", hbKey, "-inf", nowMs)
  end

  local ap = redis.call("ZCARD", activePaidKey)
  local af = redis.call("ZCARD", activeFreeKey)
  local wu = redis.call("ZCARD", waitUltraKey)
  local wp = redis.call("ZCARD", waitPaidKey)
  local wf = redis.call("ZCARD", waitFreeKey)
  local aimdCap = tonumber(redis.call("HGET", aimdKey, "cap") or "0")
  table.insert(out, {p, ap, af, wu, wp, wf, aimdCap})
end
return out
`;

export async function getProviderQueueSnapshot() {
  if (!isRedisAvailable()) return null;
  const rows = await redisCommand(["EVAL", QUEUE_SNAPSHOT_LUA, 1, "openmi:q:pools", Date.now()]);
  if (!Array.isArray(rows)) return null;
  return rows
    .filter((r) => Array.isArray(r) && r.length >= 7)
    .map((r) => ({
      pool: String(r[0]),
      active_paid: Number(r[1]) || 0,
      active_free: Number(r[2]) || 0,
      active_total: (Number(r[1]) || 0) + (Number(r[2]) || 0),
      waiting_ultra: Number(r[3]) || 0,
      waiting_paid: Number(r[4]) || 0,
      waiting_free: Number(r[5]) || 0,
      waiting_total: (Number(r[3]) || 0) + (Number(r[4]) || 0) + (Number(r[5]) || 0),
      aimd_cap: Number(r[6]) || 0,
    }));
}

