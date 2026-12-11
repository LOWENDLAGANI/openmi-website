import crypto from "node:crypto";
import {
  checkAdminLoginLockout,
  clearAdminLoginFailures,
  getRequestIp,
  recordAdminLoginFailure,
} from "./_upstash.js";

const DEFAULT_SUPABASE_URL = "https://umjlmqeghfrfpduhkits.supabase.co";
const SESSION_COOKIE_NAME = "openmi_admin_session";
const SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 hours
const HEADER_AUTH_FAIL_DELAY_MS = 350;

export function getAdminPassphrase() {
  return (process.env.ADMIN_PASSPHRASE || "").trim();
}

function getSessionSigningSecret() {
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (serviceRoleKey) {
    return crypto
      .createHmac("sha256", serviceRoleKey)
      .update("openmi-admin-session-v1", "utf8")
      .digest("hex");
  }
  return getAdminPassphrase();
}

function sha256Buf(str) {
  return crypto.createHash("sha256").update(String(str), "utf8").digest();
}

export function verifyPassphrase(candidate, expected) {
  if (!candidate || !expected) return false;
  return crypto.timingSafeEqual(sha256Buf(candidate), sha256Buf(expected));
}

/**
 * Verifies an operator passphrase against the single ADMIN_PASSPHRASE secret
 * stored in Supabase (via the `mobile-admin` Edge Function). Falls back to
 * `process.env.ADMIN_PASSPHRASE` only if the Edge Function is unreachable or
 * SUPABASE_SERVICE_ROLE_KEY is not configured.
 */
export async function verifyAdminPassphrase(candidate = "") {
  const url = (process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, "");
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();

  if (serviceRoleKey) {
    try {
      const resp = await fetch(`${url}/functions/v1/mobile-admin`, {
        method: "POST",
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "verify_passphrase",
          passphrase: String(candidate || ""),
        }),
      });
      if (resp.ok) {
        const data = await resp.json().catch(() => null);
        if (data && typeof data.configured === "boolean") {
          return {
            configured: data.configured,
            valid: Boolean(data.valid),
            source: "supabase",
          };
        }
      }
    } catch {
      // Fall through to optional local env fallback below.
    }
  }

  const localPass = getAdminPassphrase();
  return {
    configured: Boolean(localPass),
    valid: Boolean(localPass && candidate && verifyPassphrase(candidate, localPass)),
    source: "env",
  };
}

function signTokenPayload(payload, secret) {
  return crypto.createHmac("sha256", secret).update(payload, "utf8").digest("base64url");
}

function parseCookies(req) {
  const header = req.headers?.cookie || "";
  const out = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = v;
  }
  return out;
}

function isSecureRequest(req) {
  const proto = String(req.headers?.["x-forwarded-proto"] || "").toLowerCase();
  return proto === "https" || process.env.VERCEL === "1" || process.env.NODE_ENV === "production";
}

export function buildSessionCookie(reqOrUnused, maybeReq) {
  const req = maybeReq || reqOrUnused;
  const secret = getSessionSigningSecret();
  const expiresMs = Date.now() + SESSION_TTL_SECONDS * 1000;
  const nonce = crypto.randomBytes(16).toString("base64url");
  const payload = `v1.${expiresMs}.${nonce}`;
  const sig = signTokenPayload(payload, secret);
  const parts = [
    `${SESSION_COOKIE_NAME}=${payload}.${sig}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (isSecureRequest(req)) parts.push("Secure");
  return parts.join("; ");
}

export function buildClearSessionCookie(req) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    "Max-Age=0",
  ];
  if (isSecureRequest(req)) parts.push("Secure");
  return parts.join("; ");
}

export function isAdminAuthenticated(req) {
  const secret = getSessionSigningSecret();
  if (!secret) return false;

  // Check signed HttpOnly session cookie (header passphrase auth is handled
  // exclusively inside requireAdminAuth with Upstash brute-force lockout).
  const cookies = parseCookies(req);
  const raw = cookies[SESSION_COOKIE_NAME];
  if (raw) {
    const parts = raw.split(".");
    if (parts.length === 4 && parts[0] === "v1") {
      const expiresMs = Number(parts[1]);
      if (Number.isFinite(expiresMs) && expiresMs > Date.now()) {
        const payload = `${parts[0]}.${parts[1]}.${parts[2]}`;
        const expectedSig = signTokenPayload(payload, secret);
        const actualSig = parts[3];
        if (
          expectedSig.length === actualSig.length &&
          crypto.timingSafeEqual(Buffer.from(actualSig, "utf8"), Buffer.from(expectedSig, "utf8"))
        ) {
          return true;
        }
      }
    }
  }

  return false;
}

function extractHeaderPassphrase(req) {
  const headerPass = String(req.headers?.["x-admin-passphrase"] || "").trim();
  if (headerPass) return headerPass;
  const auth = String(req.headers?.authorization || "").trim();
  if (auth.startsWith("Bearer ")) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  return "";
}

export async function requireAdminAuth(req, res) {
  if (isAdminAuthenticated(req)) {
    return true;
  }

  // Optional header auth for automated scripts — enforces the same Upstash IP
  // lockout and failure delay as POST /api/auth so brute-forcing is blocked.
  const candidate = extractHeaderPassphrase(req);
  if (candidate) {
    const clientIp = getRequestIp(req);
    const lockout = await checkAdminLoginLockout(clientIp);
    if (lockout.locked) {
      res.setHeader("Retry-After", String(lockout.retryAfterSecs));
      sendJson(res, 429, {
        error: `Too many failed attempts. Locked for ${Math.ceil(lockout.retryAfterSecs / 60)} min.`,
        code: "rate_limited",
      });
      return false;
    }

    const check = await verifyAdminPassphrase(candidate);
    if (!check.configured) {
      sendJson(res, 503, {
        error: "ADMIN_PASSPHRASE is not configured in Supabase Secrets.",
        code: "passphrase_not_configured",
      });
      return false;
    }

    if (check.valid) {
      await clearAdminLoginFailures(clientIp);
      return true;
    }

    await recordAdminLoginFailure(clientIp);
    await new Promise((resolve) => setTimeout(resolve, HEADER_AUTH_FAIL_DELAY_MS));
  }

  sendJson(res, 401, {
    error: "Admin passphrase required.",
    code: "unauthorized",
  });
  return false;
}

export function getSupabaseConfig() {
  const url = (process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, "");
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!serviceRoleKey) {
    throw new Error(
      "Missing SUPABASE_SERVICE_ROLE_KEY environment variable in Vercel Project Settings.",
    );
  }
  return { url, serviceRoleKey };
}

export async function supabaseFetch(path, options = {}) {
  const { url, serviceRoleKey } = getSupabaseConfig();
  const headers = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json",
    ...(options.headers || {}),
  };

  const resp = await fetch(`${url}${path}`, {
    ...options,
    headers,
  });

  const text = await resp.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!resp.ok) {
    const msg =
      (data && typeof data === "object" && (data.message || data.msg || data.error)) ||
      (typeof data === "string" && data) ||
      `Supabase HTTP ${resp.status}`;
    const err = new Error(msg);
    err.status = resp.status;
    throw err;
  }

  return data;
}

export function maskApiKey(key) {
  const trimmed = String(key || "").trim();
  if (!trimmed) return "";
  if (trimmed.length <= 10) return "••••••••";
  return `${trimmed.slice(0, 6)}••••••••${trimmed.slice(-4)}`;
}

export function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

export async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") return req.body ? JSON.parse(req.body) : {};
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 1024 * 1024) {
      const err = new Error("Request body too large");
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}
