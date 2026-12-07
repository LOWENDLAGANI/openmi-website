// Shared Cloudflare Turnstile verifier for Openmi Builder Edge Functions.

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export interface TurnstileResult {
  ok: boolean;
  message?: string;
}

export async function isCaptchaEnabled(): Promise<boolean> {
  const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
  const serviceRoleKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
  if (!supabaseUrl || !serviceRoleKey) return false;
  try {
    const resp = await fetch(`${supabaseUrl}/rest/v1/app_settings?id=eq.1&select=captcha_enabled`, {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
      },
    });
    if (!resp.ok) return false;
    const rows = (await resp.json().catch(() => null)) as Array<{ captcha_enabled?: unknown }> | null;
    if (!Array.isArray(rows) || rows.length === 0) {
      return false;
    }
    return rows[0]?.captcha_enabled !== false;
  } catch {
    return false;
  }
}

export async function isTurnstileRequired(): Promise<boolean> {
  if ((Deno.env.get("TURNSTILE_BYPASS_DEV") ?? "").trim().toLowerCase() === "true") {
    return false;
  }
  const secret = (Deno.env.get("TURNSTILE_SECRET_KEY") ?? "").trim();
  if (!secret) {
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
    const data = (await resp.json().catch(() => ({}))) as { success?: boolean };
    if (data.success) return { ok: true };
    return { ok: false, message: "Cloudflare verification failed. Please retry." };
  } catch {
    return { ok: false, message: "Could not verify Cloudflare challenge. Please retry." };
  }
}
