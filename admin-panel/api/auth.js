import {
  buildClearSessionCookie,
  buildSessionCookie,
  isAdminTotpEnabled,
  readBody,
  revokeCurrentAdminSession,
  sendJson,
  sendSessionRevocationUnavailable,
  verifyAdminPassphrase,
  verifyAdminSession,
  verifyAdminTotp,
} from "./_supabase.js";
import {
  checkAdminLoginLockout,
  clearAdminLoginFailures,
  getRequestIp,
  recordAdminLoginFailure,
  revokeAllAdminSessions,
} from "./_upstash.js";

const FAIL_DELAY_MS = 350;

async function logout(req, res) {
  const revoked = await revokeCurrentAdminSession(req);
  res.setHeader("Set-Cookie", buildClearSessionCookie(req));
  if (!revoked) {
    return sendJson(res, 503, {
      error: "Signed out in this browser, but the server could not revoke the session.",
      code: "session_revocation_unavailable",
      authenticated: false,
    });
  }
  return sendJson(res, 200, { ok: true, authenticated: false });
}

export default async function handler(req, res) {
  try {
    const totpRequired = isAdminTotpEnabled();

    if (req.method === "GET") {
      const authenticated = await verifyAdminSession(req);
      if (authenticated === null) return sendSessionRevocationUnavailable(res);
      if (authenticated) {
        return sendJson(res, 200, { configured: true, authenticated: true, totpRequired });
      }
      const status = await verifyAdminPassphrase("");
      return sendJson(res, 200, {
        configured: status.configured,
        authenticated: false,
        totpRequired,
      });
    }

    if (req.method === "DELETE") {
      return await logout(req, res);
    }

    if (req.method === "POST") {
      const body = await readBody(req);
      if (body.action === "logout") {
        return await logout(req, res);
      }

      if (body.action === "revoke_all") {
        const authenticated = await verifyAdminSession(req);
        if (authenticated === null) return sendSessionRevocationUnavailable(res);
        if (!authenticated) {
          return sendJson(res, 401, { error: "Admin session required." });
        }
        if (!(await revokeAllAdminSessions())) return sendSessionRevocationUnavailable(res);
        res.setHeader("Set-Cookie", buildClearSessionCookie(req));
        return sendJson(res, 200, { ok: true, authenticated: false, revokedAll: true });
      }

      const clientIp = getRequestIp(req);
      const lockout = await checkAdminLoginLockout(clientIp);
      if (lockout.locked) {
        res.setHeader("Retry-After", String(lockout.retryAfterSecs));
        return sendJson(res, 429, {
          error: `Too many failed attempts. Locked for ${Math.ceil(lockout.retryAfterSecs / 60)} min.`,
        });
      }

      const candidate = String(body.passphrase || "").trim();
      const check = await verifyAdminPassphrase(candidate);
      if (!check.configured) {
        return sendJson(res, 503, {
          error: "ADMIN_PASSPHRASE is not configured in Supabase Secrets.",
          code: "passphrase_not_configured",
        });
      }
      if (!check.valid) {
        await recordAdminLoginFailure(clientIp);
        await new Promise((resolve) => setTimeout(resolve, FAIL_DELAY_MS));
        return sendJson(res, 401, { error: "Invalid passphrase." });
      }

      if (totpRequired && !verifyAdminTotp(body.totp)) {
        await recordAdminLoginFailure(clientIp);
        await new Promise((resolve) => setTimeout(resolve, FAIL_DELAY_MS));
        return sendJson(res, 401, {
          error: "Invalid or missing 6-digit 2FA authenticator code.",
          code: "totp_invalid",
        });
      }

      await clearAdminLoginFailures(clientIp);
      res.setHeader("Set-Cookie", buildSessionCookie(req));
      return sendJson(res, 200, { ok: true, authenticated: true, totpRequired });
    }

    return sendJson(res, 405, { error: "Method not allowed" });
  } catch (err) {
    return sendJson(res, err.status || 500, { error: err.message || "Internal server error" });
  }
}
