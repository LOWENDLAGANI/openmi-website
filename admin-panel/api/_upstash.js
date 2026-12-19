// Lightweight Upstash Redis REST helper for Admin Panel Vercel API routes.
// Uses UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN when configured.

const REDIS_TIMEOUT_MS = 2500;
const ADMIN_MAX_FAILURES = 5;
const ADMIN_LOCKOUT_SECS = 900; // 15 minutes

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
  if (!cfg?.url || !cfg.token) {
    console.warn("[admin:_upstash] UPSTASH_REDIS_REST_URL/TOKEN not configured; lockout and session revocation degraded.");
    return undefined;
  }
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
      console.error("[admin:_upstash] Upstash HTTP", resp.status);
      return undefined;
    }
    const json = await resp.json();
    if (json && Object.hasOwn(json, "error")) {
      console.error("[admin:_upstash] Upstash error:", json.error);
      return undefined;
    }
    return json?.result;
  } catch (err) {
    console.error("[admin:_upstash] Upstash request failed:", err);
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
  // Fail closed when Upstash is not configured so production logins never
  // accept attempts without a working brute-force lockout. For local dev,
  // configure UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN.
  if (!getUpstashConfig()) return { status: "unavailable" };
  if (!ip || ip === "unknown") return { status: "unavailable" };
  const result = await redisCommand([
    "EVAL", RESERVE_ADMIN_LOGIN_ATTEMPT, 2,
    `openmi:admin:lock:${ip}`, `openmi:admin:fail:${ip}`,
    ADMIN_MAX_FAILURES, ADMIN_LOCKOUT_SECS,
  ]);
  if (result === 0) return { status: "allowed" };
  if (Number.isSafeInteger(result) && result > 0) {
    return { status: "locked", retryAfterSecs: result };
  }
  return { status: "unavailable" };
}

export async function clearAdminLoginFailures(ip) {
  if (!ip || ip === "unknown" || !getUpstashConfig()) return;
  await redisCommand(["DEL", `openmi:admin:fail:${ip}`, `openmi:admin:lock:${ip}`]);
}

export async function revokeAdminSessionNonce(nonce, ttlSecs = 12 * 60 * 60) {
  if (!nonce || !getUpstashConfig()) return false;
  const boundedTtl = Math.max(60, Math.min(24 * 60 * 60, Math.ceil(ttlSecs)));
  const res = await redisCommand(["SET", `openmi:admin:revoked:${nonce}`, "1", "EX", boundedTtl]);
  return res === "OK";
}

export async function revokeAllAdminSessions() {
  if (!getUpstashConfig()) return false;
  const nowMs = String(Date.now());
  const res = await redisCommand(["SET", "openmi:admin:revoked_before", nowMs]);
  return res === "OK";
}

// null means revocation could not be checked; false requires a successful
// lookup (unless both Redis settings are intentionally absent).
export async function isAdminSessionRevoked(nonce, issuedAtMs) {
  if (!getUpstashConfig()) return false;
  const revoked = await redisCommand(["GET", `openmi:admin:revoked:${nonce}`]);
  if (revoked === "1") return true;
  if (revoked !== null) return null;

  const raw = await redisCommand(["GET", "openmi:admin:revoked_before"]);
  if (raw === null) return false;
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return null;
  const revokedBefore = Number(raw);
  if (!Number.isSafeInteger(revokedBefore) || revokedBefore <= 0) return null;
  return issuedAtMs <= revokedBefore;
}

export async function clearUserCooldown(userId) {
  if (!userId || !getUpstashConfig()) return;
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
  if (!getUpstashConfig()) return null;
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

