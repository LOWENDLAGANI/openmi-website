// Lightweight Upstash Redis REST sliding-window rate limiter for Openmi Builder Edge Functions.
// Fails open if Upstash secrets are not configured or unreachable.

const REDIS_TIMEOUT_MS = 2500;

function getUpstashConfig(): { url: string; token: string } | null {
  const url = (Deno.env.get("UPSTASH_REDIS_REST_URL") ?? "").trim().replace(/\/+$/, "");
  const token = (Deno.env.get("UPSTASH_REDIS_REST_TOKEN") ?? "").trim();
  if (!url || !token) return null;
  return { url, token };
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
    if (!resp.ok) return null;
    const json = (await resp.json()) as { result?: T; error?: string };
    if (json.error) return null;
    return (json.result ?? null) as T | null;
  } catch {
    return null;
  }
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

export async function checkRateLimit(
  namespace: string,
  identifier: string,
  limit: number,
  windowSec: number,
): Promise<RateLimitResult> {
  const nowSec = Math.floor(Date.now() / 1000);
  const bucket = Math.floor(nowSec / windowSec);
  const key = `openmi:builder:rl:${namespace}:${identifier}:${bucket}`;
  const count = await redisCommand<number>(["INCR", key]);
  if (count === null) {
    return { allowed: true, remaining: limit, retryAfterSec: 0 };
  }
  if (count === 1) {
    await redisCommand(["EXPIRE", key, windowSec + 5]);
  }
  const allowed = count <= limit;
  const retryAfterSec = allowed ? 0 : Math.max(1, (bucket + 1) * windowSec - nowSec);
  return {
    allowed,
    remaining: Math.max(0, limit - count),
    retryAfterSec,
  };
}
