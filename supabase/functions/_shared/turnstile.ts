// Shared Cloudflare Turnstile verifier for Openmi Builder Edge Functions.

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export interface TurnstileResult {
  ok: boolean;
  message?: string;
  errorCodes?: string[];
}

export function getTurnstileSiteKey(): string | null {
  const siteKey = (Deno.env.get("TURNSTILE_SITE_KEY") ?? "").trim();
  return siteKey || null;
}

export async function isCaptchaEnabled(): Promise<boolean> {
  const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
  const serviceRoleKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("[turnstile] Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY — failing closed (captcha enabled).");
    return true;
  }
  try {
    const resp = await fetch(`${supabaseUrl}/rest/v1/app_settings?id=eq.1&select=captcha_enabled`, {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
      },
    });
    if (!resp.ok) {
      console.error("[turnstile] app_settings lookup failed with HTTP", resp.status, "— failing closed.");
      return true;
    }
    const rows = (await resp.json().catch(() => null)) as Array<{ captcha_enabled?: unknown }> | null;
    if (!Array.isArray(rows) || rows.length === 0) {
      console.error("[turnstile] app_settings row missing — failing closed.");
      return true;
    }
    return rows[0]?.captcha_enabled !== false;
  } catch (err) {
    console.error("[turnstile] app_settings lookup threw — failing closed:", err);
    return true;
  }
}

export async function isTurnstileRequired(): Promise<boolean> {
  if ((Deno.env.get("TURNSTILE_BYPASS_DEV") ?? "").trim().toLowerCase() === "true") {
    console.warn("[turnstile] TURNSTILE_BYPASS_DEV=true is active — skipping captcha check.");
    return false;
  }
  return await isCaptchaEnabled();
}

export async function verifyTurnstileToken(
  token: string | null | undefined,
  req: Request,
): Promise<TurnstileResult> {
  if (!(await isTurnstileRequired())) {
    return { ok: true };
  }
  const secret = (Deno.env.get("TURNSTILE_SECRET_KEY") ?? "").trim();
  if (!secret) {
    console.error("[turnstile] TURNSTILE_SECRET_KEY is not configured while captcha is enabled — failing closed.");
    return {
      ok: false,
      errorCodes: ["missing-input-secret"],
      message: "Cloudflare Turnstile verification is not configured on the server. Please contact support.",
    };
  }
  const cleanToken = typeof token === "string" ? token.trim() : "";
  if (!cleanToken) {
    return { ok: false, message: "Please complete the Cloudflare verification check." };
  }

  const remoteIp =
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "";

  const body = new URLSearchParams({ secret, response: cleanToken });
  if (remoteIp) body.set("remoteip", remoteIp);

  try {
    const resp = await fetch(SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    const data = (await resp.json().catch(() => ({}))) as {
      success?: boolean;
      "error-codes"?: unknown;
      hostname?: string;
    };
    const errorCodes = Array.isArray(data["error-codes"]) ? data["error-codes"].map(String) : [];

    if (data.success) return { ok: true };

    console.warn("[turnstile] siteverify rejected:", {
      status: resp.status,
      errorCodes,
      hostname: data.hostname,
    });

    if (errorCodes.includes("invalid-input-secret") || errorCodes.includes("missing-input-secret")) {
      return {
        ok: false,
        errorCodes,
        message: "Server Cloudflare Turnstile secret key is misconfigured. Please contact support.",
      };
    }
    if (errorCodes.includes("timeout-or-duplicate")) {
      return {
        ok: false,
        errorCodes,
        message: "Cloudflare verification token expired. Please complete the check again.",
      };
    }
    if (errorCodes.includes("invalid-input-response")) {
      return {
        ok: false,
        errorCodes,
        message: "Cloudflare verification was rejected (invalid token or site key/secret mismatch). Please retry.",
      };
    }
    if (errorCodes.length > 0) {
      return {
        ok: false,
        errorCodes,
        message: `Cloudflare verification failed (${errorCodes.join(", ")}). Please retry.`,
      };
    }
    return { ok: false, errorCodes, message: "Cloudflare verification failed. Please retry." };
  } catch {
    return { ok: false, message: "Could not verify Cloudflare challenge. Please retry." };
  }
}
