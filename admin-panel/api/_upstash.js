// Lightweight Upstash Redis REST helper for Admin Panel Vercel API routes.
// Uses UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN when configured.

const REDIS_TIMEOUT_MS = 2500;
const ADMIN_MAX_FAILURES = 5;
const ADMIN_LOCKOUT_SECS = 900; // 15 minutes

function getUpstashConfig() {
  const url = String(process.env.UPSTASH_REDIS_REST_URL || "").trim().replace(/\/+$/, "");
  const token = String(process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  if (!url && !token) return null;
  return { url, token };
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

export async function checkAdminLoginLockout(ip) {
  if (!ip || ip === "unknown" || !getUpstashConfig()) return { locked: false, retryAfterSecs: 0 };
  const ttl = await redisCommand(["TTL", `openmi:admin:lock:${ip}`]);
  if (typeof ttl === "number" && ttl > 0) {
    return { locked: true, retryAfterSecs: ttl };
  }
  return { locked: false, retryAfterSecs: 0 };
}

export async function recordAdminLoginFailure(ip) {
  if (!ip || ip === "unknown" || !getUpstashConfig()) return;
  const failKey = `openmi:admin:fail:${ip}`;
  const count = await redisCommand(["INCR", failKey]);
  if (count === 1) {
    await redisCommand(["EXPIRE", failKey, ADMIN_LOCKOUT_SECS]);
  }
  if (typeof count === "number" && count >= ADMIN_MAX_FAILURES) {
    await redisCommand(["SET", `openmi:admin:lock:${ip}`, "1", "EX", ADMIN_LOCKOUT_SECS]);
    await redisCommand(["DEL", failKey]);
  }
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
