// Hybrid in-memory + optional Upstash Redis REST fixed-window rate limiter for Openmi Website Edge Functions.
// Always enforces a per-isolate in-memory limit as a zero-cost L1 guard and automatic fallback.
// When Upstash Redis is configured and healthy, syncs distributed counts in a single atomic EVAL.
// Always fails open (falling back to the local in-memory limiter) if Upstash is unconfigured,
// unreachable, timed out, or over quota, and trips a short circuit breaker to avoid added latency.
// Set RATE_LIMIT_BYPASS_DEV=true to disable rate limiting in local development.

const REDIS_TIMEOUT_MS = 2000;
const REDIS_CIRCUIT_COOLDOWN_MS = 60_000;
const LOCAL_MAX_KEYS = 5000;

interface LocalBucket {
  count: number;
  expiresAtMs: number;
}

const localBuckets = new Map<string, LocalBucket>();
let redisCircuitOpenUntilMs = 0;

const ATOMIC_INCR_EXPIRE_LUA = `
local c = redis.call("INCR", KEYS[1])
if c == 1 then
  redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1]))
end
return c
`;

function isRateLimitDevBypassEnabled(): boolean {
  return (Deno.env.get("RATE_LIMIT_BYPASS_DEV") ?? "").trim().toLowerCase() === "true";
}

function getUpstashConfig(): { url: string; token: string } | null {
  const url = (Deno.env.get("UPSTASH_REDIS_REST_URL") ?? "").trim().replace(/\/+$/, "");
  const token = (Deno.env.get("UPSTASH_REDIS_REST_TOKEN") ?? "").trim();
  if (!url || !token) return null;
  return { url, token };
}

function pruneLocalBuckets(nowMs: number): void {
  if (localBuckets.size < LOCAL_MAX_KEYS) return;
  for (const [k, entry] of localBuckets) {
    if (entry.expiresAtMs <= nowMs) localBuckets.delete(k);
  }
  while (localBuckets.size >= LOCAL_MAX_KEYS) {
    const oldestKey = localBuckets.keys().next().value;
    if (oldestKey === undefined) break;
    localBuckets.delete(oldestKey);
  }
}

function incrementLocalBucket(key: string, windowSec: number, nowMs: number): number {
  pruneLocalBuckets(nowMs);
  const existing = localBuckets.get(key);
  if (existing && existing.expiresAtMs > nowMs) {
    existing.count += 1;
    return existing.count;
  }
  localBuckets.set(key, {
    count: 1,
    expiresAtMs: nowMs + (windowSec + 5) * 1000,
  });
  return 1;
}

export function getClientIp(req: Request): string {
  const real = req.headers.get("x-real-ip")?.trim();
  if (real) return real;
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const hops = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }
  return "unknown";
}

async function redisCommand<T = unknown>(command: (string | number)[]): Promise<T | null> {
  const cfg = getUpstashConfig();
  if (!cfg) return null;
  const nowMs = Date.now();
  if (nowMs < redisCircuitOpenUntilMs) return null;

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
      console.warn("[rate_limit] Upstash Redis returned HTTP", resp.status, "— falling back to local limiter");
      redisCircuitOpenUntilMs = Date.now() + REDIS_CIRCUIT_COOLDOWN_MS;
      return null;
    }
    const json = (await resp.json()) as { result?: T; error?: string };
    if (json.error) {
      console.warn("[rate_limit] Upstash Redis command error:", json.error, "— falling back to local limiter");
      redisCircuitOpenUntilMs = Date.now() + REDIS_CIRCUIT_COOLDOWN_MS;
      return null;
    }
    return (json.result ?? null) as T | null;
  } catch (err) {
    console.warn("[rate_limit] Upstash Redis request failed:", err, "— falling back to local limiter");
    redisCircuitOpenUntilMs = Date.now() + REDIS_CIRCUIT_COOLDOWN_MS;
    return null;
  }
}

export interface RateLimitOptions {
  /** Use only the per-isolate in-memory limiter (skips Upstash Redis completely). */
  localOnly?: boolean;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
  unavailable?: boolean;
  degraded?: boolean;
}

export async function checkRateLimit(
  namespace: string,
  identifier: string,
  limit: number,
  windowSec: number,
  options?: RateLimitOptions,
): Promise<RateLimitResult> {
  if (isRateLimitDevBypassEnabled()) {
    console.warn("[rate_limit] RATE_LIMIT_BYPASS_DEV=true is active — skipping rate limit for", namespace);
    return { allowed: true, remaining: limit, retryAfterSec: 0 };
  }

  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const bucket = Math.floor(nowSec / windowSec);
  const key = `openmi:rl:${namespace}:${identifier}:${bucket}`;
  const retryAfterWindow = Math.max(1, (bucket + 1) * windowSec - nowSec);

  // Always enforce the zero-cost per-isolate limit first. If an abuser already
  // exceeds the limit on this isolate, reject immediately without spending a Redis command.
  const localCount = incrementLocalBucket(key, windowSec, nowMs);
  if (localCount > limit) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec: retryAfterWindow,
    };
  }

  if (options?.localOnly) {
    return {
      allowed: true,
      remaining: Math.max(0, limit - localCount),
      retryAfterSec: 0,
    };
  }

  const count = await redisCommand<number>([
    "EVAL",
    ATOMIC_INCR_EXPIRE_LUA,
    1,
    key,
    windowSec + 5,
  ]);

  if (typeof count !== "number" || !Number.isFinite(count)) {
    // Fail open using the local in-memory limiter when Upstash is unconfigured or unavailable.
    return {
      allowed: true,
      remaining: Math.max(0, limit - localCount),
      retryAfterSec: 0,
      degraded: true,
    };
  }

  const effectiveCount = Math.max(count, localCount);
  const allowed = effectiveCount <= limit;
  return {
    allowed,
    remaining: Math.max(0, limit - effectiveCount),
    retryAfterSec: allowed ? 0 : retryAfterWindow,
  };
}
