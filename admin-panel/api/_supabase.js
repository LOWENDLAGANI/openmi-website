import crypto from "node:crypto";
import {
  clearAdminLoginFailures,
  getRequestIp,
  isAdminSessionRevoked,
  reserveAdminLoginAttempt,
  revokeAdminSessionNonce,
} from "./_upstash.js";

const DEFAULT_SUPABASE_URL = "https://umjlmqeghfrfpduhkits.supabase.co";
const SESSION_COOKIE_NAME = "openmi_admin_session";
const SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 hours
const HEADER_AUTH_FAIL_DELAY_MS = 350;
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function getAdminPassphrase() {
  return (process.env.ADMIN_PASSPHRASE || "").trim();
}

export function isAdminTotpEnabled() {
  return Boolean((process.env.ADMIN_TOTP_SECRET || "").trim());
}

function decodeBase32(input) {
  const clean = String(input || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (let i = 0; i < clean.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function generateTotpAtCounter(secretBuf, counter) {
  const counterBuf = Buffer.alloc(8);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  counterBuf.writeUInt32BE(high, 0);
  counterBuf.writeUInt32BE(low, 4);
  const hmac = crypto.createHmac("sha1", secretBuf).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)) %
    1_000_000;
  return String(code).padStart(6, "0");
}

export function verifyAdminTotp(candidateCode) {
  const rawSecret = (process.env.ADMIN_TOTP_SECRET || "").trim();
  if (!rawSecret) return true;
  const cleanCode = String(candidateCode || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(cleanCode)) return false;
  const secretBuf = decodeBase32(rawSecret);
  if (secretBuf.length === 0) return false;
  const step = Math.floor(Date.now() / 1000 / 30);
  for (let drift = -1; drift <= 1; drift += 1) {
    const expected = generateTotpAtCounter(secretBuf, step + drift);
    if (crypto.timingSafeEqual(Buffer.from(cleanCode, "utf8"), Buffer.from(expected, "utf8"))) {
      return true;
    }
  }
  return false;
}

function getSessionSigningSecret() {
  const dedicated = (process.env.ADMIN_SESSION_SECRET || "").trim();
  if (dedicated) {
    return dedicated;
  }
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (serviceRoleKey) {
    console.warn(
      "[admin:_supabase] ADMIN_SESSION_SECRET is not set; falling back to key derived from SUPABASE_SERVICE_ROLE_KEY. Set a dedicated ADMIN_SESSION_SECRET in Vercel.",
    );
    return crypto
      .createHmac("sha256", serviceRoleKey)
      .update("openmi-admin-session-v1", "utf8")
      .digest("hex");
  }
  // The first factor must never be able to sign an MFA session.
  return isAdminTotpEnabled() ? "" : getAdminPassphrase();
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
  if (!secret) {
    const err = new Error("Admin session signing key is not configured.");
    err.status = 503;
    throw err;
  }
  const issuedAtMs = Date.now();
  const expiresMs = issuedAtMs + SESSION_TTL_SECONDS * 1000;
  const nonce = crypto.randomBytes(16).toString("base64url");
  // The login handler issues v3 only after checking both factors.
  const version = isAdminTotpEnabled() ? "v3" : "v2";
  const payload = `${version}.${issuedAtMs}.${expiresMs}.${nonce}`;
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

export function parseVerifiedSessionCookie(req) {
  const secret = getSessionSigningSecret();
  if (!secret) return null;

  const cookies = parseCookies(req);
  const raw = cookies[SESSION_COOKIE_NAME];
  if (!raw) return null;

  const parts = raw.split(".");
  const version = parts[0];
  if (isAdminTotpEnabled() && version !== "v3") return null;
  if (parts.length === 5 && (version === "v2" || version === "v3")) {
    const issuedAtMs = Number(parts[1]);
    const expiresMs = Number(parts[2]);
    const nonce = parts[3];
    const actualSig = parts[4];
    if (!Number.isFinite(issuedAtMs) || !Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
      return null;
    }
    const payload = `${parts[0]}.${parts[1]}.${parts[2]}.${parts[3]}`;
    const expectedSig = signTokenPayload(payload, secret);
    if (
      expectedSig.length === actualSig.length &&
      crypto.timingSafeEqual(Buffer.from(actualSig, "utf8"), Buffer.from(expectedSig, "utf8"))
    ) {
      return { version, issuedAtMs, expiresMs, nonce };
    }
    return null;
  }

  // Backwards-compatible v1 session token
  if (parts.length === 4 && parts[0] === "v1") {
    const expiresMs = Number(parts[1]);
    const nonce = parts[2];
    const actualSig = parts[3];
    if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
      return null;
    }
    const payload = `${parts[0]}.${parts[1]}.${parts[2]}`;
    const expectedSig = signTokenPayload(payload, secret);
    if (
      expectedSig.length === actualSig.length &&
      crypto.timingSafeEqual(Buffer.from(actualSig, "utf8"), Buffer.from(expectedSig, "utf8"))
    ) {
      return {
        version: "v1",
        issuedAtMs: expiresMs - SESSION_TTL_SECONDS * 1000,
        expiresMs,
        nonce,
      };
    }
  }

  return null;
}

export function isAdminAuthenticated(req) {
  return Boolean(parseVerifiedSessionCookie(req));
}

export async function verifyAdminSession(req) {
  const session = parseVerifiedSessionCookie(req);
  if (!session) return false;
  const revoked = await isAdminSessionRevoked(session.nonce, session.issuedAtMs);
  return revoked === null ? null : !revoked;
}

export async function revokeCurrentAdminSession(req) {
  const session = parseVerifiedSessionCookie(req);
  if (!session) return true; // No valid cookie to revoke.
  const remainingSecs = Math.max(60, Math.ceil((session.expiresMs - Date.now()) / 1000));
  return await revokeAdminSessionNonce(session.nonce, remainingSecs);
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

export async function allowAdminLoginAttempt(clientIp, res) {
  const attempt = await reserveAdminLoginAttempt(clientIp);
  if (attempt.status === "allowed") return true;
  if (attempt.status === "locked") {
    res.setHeader("Retry-After", String(attempt.retryAfterSecs));
    sendJson(res, 429, {
      error: `Too many failed attempts. Locked for ${Math.ceil(attempt.retryAfterSecs / 60)} min.`,
      code: "rate_limited",
    });
  } else {
    sendJson(res, 503, {
      error: "Admin login is temporarily unavailable.",
      code: "login_lockout_unavailable",
    });
  }
  return false;
}

export async function requireAdminAuth(req, res) {
  const authenticated = await verifyAdminSession(req);
  if (authenticated === true) {
    return true;
  }

  if (isAdminTotpEnabled()) {
    sendJson(res, 401, {
      error: "Admin session required. Sign in with your authenticator code.",
      code: "unauthorized",
    });
    return false;
  }

  // Optional header auth for automated scripts — enforces the same Upstash IP
  // lockout and failure delay as POST /api/auth so brute-forcing is blocked.
  const candidate = extractHeaderPassphrase(req);
  if (candidate) {
    const clientIp = getRequestIp(req);
    if (!(await allowAdminLoginAttempt(clientIp, res))) return false;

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

    await new Promise((resolve) => setTimeout(resolve, HEADER_AUTH_FAIL_DELAY_MS));
  }

  if (authenticated === null && !candidate) {
    sendSessionRevocationUnavailable(res);
    return false;
  }

  sendJson(res, 401, {
    error: "Admin passphrase required.",
    code: "unauthorized",
  });
  return false;
}

export function sendSessionRevocationUnavailable(res) {
  return sendJson(res, 503, {
    error: "Admin session revocation could not be verified.",
    code: "session_revocation_unavailable",
  });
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
