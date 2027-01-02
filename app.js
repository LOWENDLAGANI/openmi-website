import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { fetchCaptchaEnabled, mountTurnstile, getTurnstileToken, resetTurnstile } from "/turnstile.js?v=20261223a";

const SUPABASE_URL = "https://umjlmqeghfrfpduhkits.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_5VfWWlMRio4X-dCfq8IZnw_oYPbh6db";
const APPROVE_ENDPOINT = `${SUPABASE_URL}/functions/v1/cli-auth/approve`;
const QUICK_LOGIN_EXCHANGE_ENDPOINT = `${SUPABASE_URL}/functions/v1/quick-login/exchange`;
const TRACK_ENDPOINT = `${SUPABASE_URL}/functions/v1/track`;
const CODE_STORAGE_KEY = "openmi_pending_device_code";
const REF_STORAGE_KEY = "openmi_pending_ref_code";
const SIGNUP_PLATFORM_STORAGE_KEY = "openmi_pending_signup_platform";
const DEVICE_ID_STORAGE_KEY = "openmi_client_device_id";
const NEW_USER_WINDOW_MS = 15 * 60 * 1000;

const initialRef = (new URLSearchParams(window.location.search).get("ref") || "").trim().toUpperCase();
if (initialRef) {
  try {
    localStorage.setItem(REF_STORAGE_KEY, initialRef);
  } catch (_) {}
}

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

const $ = (id) => document.getElementById(id);

let isSignUpMode = false;
let currentSession = null;
let isDesktopClient = false;

function getCurrentSignupPlatform() {
  if (isCliFlow) return isDesktopClient ? "desktop" : "cli";
  return "website";
}

function savePendingSignupPlatform(platform) {
  try {
    localStorage.setItem(
      SIGNUP_PLATFORM_STORAGE_KEY,
      JSON.stringify({ platform, ts: Date.now() }),
    );
  } catch (_) {}
}

function consumePendingSignupPlatform() {
  try {
    const raw = localStorage.getItem(SIGNUP_PLATFORM_STORAGE_KEY);
    if (!raw) return "";
    localStorage.removeItem(SIGNUP_PLATFORM_STORAGE_KEY);
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.platform === "string" &&
      Number.isFinite(parsed.ts) &&
      Date.now() - parsed.ts <= NEW_USER_WINDOW_MS
    ) {
      return parsed.platform;
    }
  } catch (_) {}
  return "";
}

async function stampSignupPlatformIfNew(session, fallbackPlatform = "") {
  const user = session?.user;
  if (!user) return;
  const existing = String(user.user_metadata?.signup_platform || "").trim();
  const pending = consumePendingSignupPlatform();
  if (existing) return;
  const createdMs = Date.parse(user.created_at || "");
  if (!Number.isFinite(createdMs) || Date.now() - createdMs > NEW_USER_WINDOW_MS) return;
  const platform = pending || fallbackPlatform || getCurrentSignupPlatform();
  if (!platform) return;
  try {
    await supabase.auth.updateUser({ data: { signup_platform: platform } });
  } catch (_) {
    // Best-effort tracking; never block auth flow.
  }
}

function showStatus(msg, kind = "") {
  const el = $("status-msg");
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.textContent = msg;
  el.className = `status-msg${kind ? ` is-${kind}` : ""}`;
}

let isCliFlow = false;
const CLI_DEVICE_CODE_RE = /^[A-Z0-9]{4}-?[A-Z0-9]{4}$/;

function isCliDeviceCode(val) {
  return CLI_DEVICE_CODE_RE.test(String(val || "").trim().toUpperCase());
}

function initDeviceCode() {
  const params = new URLSearchParams(window.location.search);
  // Prefer explicit `device_code` (used across OAuth redirects so it never collides with
  // Supabase PKCE's `?code=<uuid>`). Accept legacy `?code=XXXX-XXXX` only when it matches
  // the 8-char CLI device-code format — never treat a Supabase OAuth PKCE UUID as a device code.
  const explicitDeviceCode = (params.get("device_code") || "").trim().toUpperCase();
  const rawCode = (params.get("code") || "").trim().toUpperCase();
  const fromUrl = isCliDeviceCode(explicitDeviceCode)
    ? explicitDeviceCode
    : isCliDeviceCode(rawCode)
      ? rawCode
      : "";
  const isVerifyPath = window.location.pathname.startsWith("/verify");
  if (fromUrl) {
    sessionStorage.setItem(CODE_STORAGE_KEY, fromUrl);
    $("device-code").value = fromUrl;
    isCliFlow = true;
  } else if (isVerifyPath) {
    const saved = (sessionStorage.getItem(CODE_STORAGE_KEY) || "").trim().toUpperCase();
    if (isCliDeviceCode(saved)) {
      $("device-code").value = saved;
      isCliFlow = true;
    } else {
      sessionStorage.removeItem(CODE_STORAGE_KEY);
      $("device-code").value = "";
      isCliFlow = false;
    }
  } else {
    // Normal /login web sign-in: clear any stale CLI code so the user goes to Dashboard.
    sessionStorage.removeItem(CODE_STORAGE_KEY);
    $("device-code").value = "";
    isCliFlow = false;
  }

  isDesktopClient =
    new URLSearchParams(window.location.search).get("client")?.trim().toLowerCase() === "desktop";
  const codeBox = $("code-box");
  if (codeBox) codeBox.classList.toggle("hidden", !isCliFlow);
  const titleEl = $("card-title");
  if (titleEl) {
    titleEl.textContent = isCliFlow
      ? isDesktopClient
        ? "Authorize Openmi Desktop"
        : "Authorize Openmi"
      : "Sign in to Openmi";
  }
}

$("device-code").addEventListener("input", (e) => {
  const val = e.target.value.trim().toUpperCase();
  if (val) sessionStorage.setItem(CODE_STORAGE_KEY, val);
});

const NEXT_STORAGE_KEY = "openmi_post_login_next";

function getSafeNextPath() {
  const params = new URLSearchParams(window.location.search);
  const fromUrl = (params.get("next") || "").trim();
  if (fromUrl && fromUrl.startsWith("/") && !fromUrl.startsWith("//")) {
    sessionStorage.setItem(NEXT_STORAGE_KEY, fromUrl);
    return fromUrl;
  }
  const saved = (sessionStorage.getItem(NEXT_STORAGE_KEY) || "").trim();
  if (saved && saved.startsWith("/") && !saved.startsWith("//")) {
    return saved;
  }
  return "";
}

async function computeWebDeviceId() {
  try {
    const passed = sessionStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (passed && passed.length >= 8) return passed;
  } catch (_) {}

  let webglRenderer = "";
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    if (gl) {
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      if (ext) {
        webglRenderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || "");
      }
    }
  } catch (_) {}

  const signals = [
    navigator.platform || "",
    navigator.hardwareConcurrency || "",
    navigator.deviceMemory || "",
    screen.width || "",
    screen.height || "",
    screen.colorDepth || "",
    Intl.DateTimeFormat().resolvedOptions().timeZone || "",
    webglRenderer,
  ].join("|");

  try {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`openmi-web-v1:${signals}`));
    const hex = Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return `web:${hex}`;
  } catch (_) {
    try {
      let fallback = localStorage.getItem(DEVICE_ID_STORAGE_KEY) || "";
      if (!fallback) {
        fallback = `web:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
        localStorage.setItem(DEVICE_ID_STORAGE_KEY, fallback);
      }
      return fallback;
    } catch (_) {
      return "";
    }
  }
}

async function sendSignupFingerprint({ userId, accessToken, platform }) {
  if (!userId) return;
  const flagKey = `openmi_fp_sent_${userId}`;
  try {
    if (localStorage.getItem(flagKey) === "1") return;
  } catch (_) {}

  try {
    const deviceId = await computeWebDeviceId();
    const headers = { "Content-Type": "application/json" };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const res = await fetch(TRACK_ENDPOINT, {
      method: "POST",
      headers,
      body: JSON.stringify({
        event: "signup_fingerprint",
        path: window.location.pathname || "/verify",
        platform: platform || "web",
        device_id: deviceId || undefined,
        user_id: userId,
      }),
      keepalive: true,
    });
    if (res.ok) {
      try {
        localStorage.setItem(flagKey, "1");
      } catch (_) {}
    }
  } catch (_) {}
}

async function renderView(session) {
  currentSession = session;
  $("done-view").classList.add("hidden");
  if (session?.user) {
    await stampSignupPlatformIfNew(session);
    sendSignupFingerprint({
      userId: session.user.id,
      accessToken: session.access_token,
      platform: getCurrentSignupPlatform(),
    });
    if (!isCliFlow) {
      const nextPath = getSafeNextPath() || "/dashboard";
      sessionStorage.removeItem(NEXT_STORAGE_KEY);
      window.location.replace(nextPath);
      return;
    }
    $("auth-view").classList.add("hidden");
    $("approve-view").classList.remove("hidden");
    $("signed-in-email").textContent = session.user.email || session.user.id;
    $("card-subtitle").textContent = "Confirm the code shown in your terminal to approve access.";
    mountTurnstile("turnstile-verify");
  } else {
    $("approve-view").classList.add("hidden");
    $("auth-view").classList.remove("hidden");
    $("card-subtitle").textContent = isCliFlow
      ? "Sign in to connect your terminal session."
      : "Sign in to access your Openmi dashboard and billing.";
    mountTurnstile("turnstile-auth");
  }
}

async function startOAuth(provider) {
  showStatus("");
  const code = isCliFlow ? $("device-code").value.trim().toUpperCase() : "";
  if (isCliDeviceCode(code)) sessionStorage.setItem(CODE_STORAGE_KEY, code);
  savePendingSignupPlatform(getCurrentSignupPlatform());

  const nextPath = getSafeNextPath();
  const redirectUrl = isCliDeviceCode(code)
    ? new URL("/verify", window.location.origin)
    : new URL(nextPath || "/dashboard", window.location.origin);
  if (isCliDeviceCode(code)) redirectUrl.searchParams.set("device_code", code);

  window.openmiTrack?.("signup_start", { method: provider, platform: getCurrentSignupPlatform() });
  const { error } = await supabase.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: redirectUrl.toString(),
    },
  });
  if (error) {
    showStatus(`Could not start ${provider} sign-in: ${error.message}`, "error");
  }
}

$("btn-google").addEventListener("click", () => startOAuth("google"));
$("btn-github").addEventListener("click", () => startOAuth("github"));

$("toggle-mode").addEventListener("click", () => {
  isSignUpMode = !isSignUpMode;
  const titleEl = $("card-title");
  if (titleEl && !isCliFlow) {
    titleEl.textContent = isSignUpMode ? "Create your Openmi account" : "Sign in to Openmi";
  }
  $("email-submit").textContent = isSignUpMode ? "Create Account" : "Sign in with Email";
  $("mode-prompt").textContent = isSignUpMode
    ? "Already have an account?"
    : "Don't have an account?";
  $("toggle-mode").textContent = isSignUpMode ? "Sign in" : "Create account";
  $("password-input").autocomplete = isSignUpMode ? "new-password" : "current-password";
  $("btn-forgot-password")?.classList.toggle("hidden", isSignUpMode);
  mountTurnstile("turnstile-auth");
  showStatus("");
});

function setResetMode(active) {
  $("oauth-stack")?.classList.toggle("hidden", active);
  $("oauth-divider")?.classList.toggle("hidden", active);
  $("email-form")?.classList.toggle("hidden", active);
  $("mode-switch-row")?.classList.toggle("hidden", active);
  $("reset-form")?.classList.toggle("hidden", !active);
  const titleEl = $("card-title");
  const subEl = $("card-subtitle");
  if (active) {
    if (titleEl) titleEl.textContent = "Reset your password";
    if (subEl) subEl.textContent = "Enter your email and we'll send you a password reset link.";
    const existingEmail = $("email-input")?.value.trim() || "";
    const resetInput = $("reset-email-input");
    if (resetInput && existingEmail && !resetInput.value) {
      resetInput.value = existingEmail;
    }
    mountTurnstile("turnstile-reset");
    resetInput?.focus();
  } else {
    if (titleEl) {
      titleEl.textContent = isCliFlow
        ? isDesktopClient
          ? "Authorize Openmi Desktop"
          : "Authorize Openmi"
        : isSignUpMode
          ? "Create your Openmi account"
          : "Sign in to Openmi";
    }
    if (subEl) {
      subEl.textContent = isCliFlow
        ? "Sign in to connect your terminal session."
        : "Sign in to access your Openmi dashboard and billing.";
    }
    mountTurnstile("turnstile-auth");
  }
  showStatus("");
}

$("btn-forgot-password")?.addEventListener("click", () => setResetMode(true));
$("btn-back-to-signin")?.addEventListener("click", () => setResetMode(false));

$("reset-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("reset-email-input");
  const btn = $("reset-submit");
  const email = (input?.value || "").trim();
  if (!email) {
    showStatus("Enter your email address.", "error");
    return;
  }
  const captchaRequired = await fetchCaptchaEnabled();
  const captchaToken = captchaRequired ? getTurnstileToken("turnstile-reset") : "";
  if (captchaRequired && !captchaToken) {
    mountTurnstile("turnstile-reset");
    showStatus("Please complete the verification check above, then try again.", "error");
    return;
  }
  btn.disabled = true;
  btn.textContent = "Sending link…";
  showStatus("");
  try {
    const resetOptions = {
      redirectTo: `${window.location.origin}/settings?recovery=1`,
    };
    if (captchaToken) {
      resetOptions.captchaToken = captchaToken;
    }
    const { error } = await supabase.auth.resetPasswordForEmail(email, resetOptions);
    if (error) throw error;
    showStatus("Password reset email sent! Check your inbox (and spam folder) for a link to set a new password.", "ok");
  } catch (err) {
    showStatus(err.message || "Could not send password reset email.", "error");
  } finally {
    resetTurnstile("turnstile-reset");
    btn.disabled = false;
    btn.textContent = "Send Password Reset Link";
  }
});

async function saveBrowserCredential(email, password) {
  try {
    if (!window.PasswordCredential || !navigator.credentials?.store) return;
    const cred = new window.PasswordCredential({ id: email, password, name: email });
    await navigator.credentials.store(cred);
  } catch (_) {
    // Unsupported or user dismissed — ignore.
  }
}

$("email-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("email-submit");
  const email = $("email-input").value.trim();
  const password = $("password-input").value;
  btn.disabled = true;
  showStatus("");

  try {
    const captchaRequired = await fetchCaptchaEnabled();
    const captchaToken = captchaRequired ? getTurnstileToken("turnstile-auth") : "";
    if (captchaRequired && !captchaToken) {
      mountTurnstile("turnstile-auth");
      showStatus(
        isSignUpMode
          ? "Please complete the verification check above, then click Create Account again."
          : "Please complete the verification check above, then click Sign in again.",
        "error",
      );
      return;
    }

    if (isSignUpMode) {
      const signupPlatform = getCurrentSignupPlatform();
      if (window.openmiTrack) window.openmiTrack("signup_start", { method: "email", platform: signupPlatform });
      const signUpOptions = {
        emailRedirectTo: `${window.location.origin}/verify`,
        data: {
          signup_platform: signupPlatform,
        },
      };
      if (captchaToken) {
        signUpOptions.captchaToken = captchaToken;
      }
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: signUpOptions,
      });
      if (error) {
        resetTurnstile("turnstile-auth");
        throw error;
      }
      if (window.openmiTrack) window.openmiTrack("signup_done", { method: "email", platform: signupPlatform });
      sendSignupFingerprint({
        userId: data.user?.id,
        accessToken: data.session?.access_token,
        platform: signupPlatform,
      });
      if (data.session && data.user?.email_confirmed_at) {
        await saveBrowserCredential(email, password);
        renderView(data.session);
      } else {
        resetTurnstile("turnstile-auth");
        showStatus(
          "Account created! Open your inbox (check spam too), click the confirmation link, then claim your 2M free starter tokens on your dashboard.",
          "ok",
        );
      }
    } else {
      const signInPayload = { email, password };
      if (captchaToken) {
        signInPayload.options = { captchaToken };
      }
      const { data, error } = await supabase.auth.signInWithPassword(signInPayload);
      if (error) {
        resetTurnstile("turnstile-auth");
        throw error;
      }
      window.openmiTrack?.("login_done", { method: "email" });
      await saveBrowserCredential(email, password);
      renderView(data.session);
    }
  } catch (err) {
    const raw = err?.message || "Authentication failed.";
    const hint = /invalid login/i.test(raw)
      ? "Double-check your email and password, or click 'Forgot password?' to reset it."
      : /captcha/i.test(raw)
        ? "Please complete the verification check above and try again."
        : /network|fetch/i.test(raw)
          ? "Check your internet connection and try again."
          : "Please try again, or contact support@openmi.space if this keeps happening.";
    showStatus(`${raw} ${hint}`, "error");
  } finally {
    btn.disabled = false;
  }
});

$("btn-signout").addEventListener("click", async () => {
  window.OpenmiAds?.clearAdFree?.();
  await supabase.auth.signOut();
  showStatus("");
  renderView(null);
});

function setAuthTab(mode) {
  const isQuick = mode === "quick";
  const stdTab = $("tab-standard-auth");
  const quickTab = $("tab-quick-code");
  const stdPanel = $("standard-auth-panel");
  const quickPanel = $("quick-code-panel");
  if (!stdTab || !quickTab || !stdPanel || !quickPanel) return;

  stdTab.classList.toggle("is-active", !isQuick);
  stdTab.setAttribute("aria-selected", String(!isQuick));
  quickTab.classList.toggle("is-active", isQuick);
  quickTab.setAttribute("aria-selected", String(isQuick));
  stdPanel.classList.toggle("hidden", isQuick);
  quickPanel.classList.toggle("hidden", !isQuick);
  showStatus("");
  if (isQuick) {
    $("quick-login-input")?.focus();
  } else {
    const resetVisible = !$("reset-form")?.classList.contains("hidden");
    mountTurnstile(resetVisible ? "turnstile-reset" : "turnstile-auth");
  }
}

$("tab-standard-auth")?.addEventListener("click", () => setAuthTab("standard"));
$("tab-quick-code")?.addEventListener("click", () => setAuthTab("quick"));

function formatQuickCodeInput(raw) {
  const clean = String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 8);
  return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

$("quick-login-input")?.addEventListener("input", (e) => {
  const formatted = formatQuickCodeInput(e.target.value);
  if (e.target.value !== formatted) {
    e.target.value = formatted;
  }
});

$("quick-code-panel")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("quick-login-input");
  const btn = $("quick-code-submit");
  const formatted = formatQuickCodeInput(input?.value || "");
  if (input) input.value = formatted;

  const clean = formatted.replace(/-/g, "");
  if (clean.length !== 8) {
    showStatus("Enter the full 8-character code shown on your Dashboard.", "error");
    return;
  }

  btn.disabled = true;
  btn.textContent = "Signing in…";
  showStatus("Verifying code…");

  try {
    const resp = await fetch(QUICK_LOGIN_EXCHANGE_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: SUPABASE_PUBLISHABLE_KEY,
      },
      body: JSON.stringify({ code: formatted }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.token_hash) {
      throw new Error(data.message || data.error || `HTTP ${resp.status}`);
    }

    const { data: verifyData, error: verifyErr } = await supabase.auth.verifyOtp({
      token_hash: data.token_hash,
      type: data.verification_type || "magiclink",
    });
    if (verifyErr) throw verifyErr;

    window.openmiTrack?.("login_done", { method: "quick_code" });
    showStatus("");
    if (input) input.value = "";
    if (verifyData?.session) {
      renderView(verifyData.session);
    } else {
      const { data: sessData } = await supabase.auth.getSession();
      renderView(sessData.session);
    }
  } catch (err) {
    showStatus(err.message || "Could not sign in with that code.", "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "Sign in with Code";
  }
});

async function submitDecision(action) {
  const code = $("device-code").value.trim().toUpperCase();
  if (!code) {
    showStatus("Enter the device code shown in your terminal.", "error");
    return;
  }
  if (!currentSession?.access_token) {
    showStatus("Please sign in first.", "error");
    return;
  }

  const captchaRequired = await fetchCaptchaEnabled();
  const tsToken = captchaRequired ? getTurnstileToken("turnstile-verify") : "";
  if (captchaRequired && !tsToken) {
    mountTurnstile("turnstile-verify");
    showStatus("Please complete the verification check above, then try again.", "error");
    return;
  }

  $("btn-approve").disabled = true;
  $("btn-deny").disabled = true;
  showStatus(action === "approve" ? "Approving device…" : "Denying request…");

  try {
    const resp = await fetch(APPROVE_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${currentSession.access_token}`,
      },
      body: JSON.stringify({
        user_code: code,
        action,
        turnstile_token: tsToken,
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.message || data.error || `HTTP ${resp.status}`);
    }

    sessionStorage.removeItem(CODE_STORAGE_KEY);
    showStatus("");
    $("approve-view").classList.add("hidden");
    $("done-view").classList.remove("hidden");
    const box = $("done-box");
    if (action === "approve") {
      window.openmiTrackFeature?.("cli_device_approve");
      box.classList.remove("is-denied");
      $("done-title").textContent = "Device Approved";
      $("done-desc").textContent = "You're signed in! You can close this tab and return to Openmi.";
      window.OpenmiAds?.mount?.($("verify-done-ad"));
    } else {
      box.classList.add("is-denied");
      $("done-title").textContent = "Request Denied";
      $("done-desc").textContent = "The Openmi login request was denied.";
    }
  } catch (err) {
    resetTurnstile("turnstile-verify");
    showStatus(`Error: ${err.message}`, "error");
    $("btn-approve").disabled = false;
    $("btn-deny").disabled = false;
  }
}

$("btn-approve").addEventListener("click", () => submitDecision("approve"));
$("btn-deny").addEventListener("click", () => submitDecision("deny"));

// Boot
initDeviceCode();
(() => {
  const params = new URLSearchParams(window.location.search);
  const prefillEmail = (params.get("email") || "").trim();
  if (prefillEmail) {
    if ($("email-input")) $("email-input").value = prefillEmail;
    if ($("reset-email-input")) $("reset-email-input").value = prefillEmail;
  }
  const wantsReset =
    window.location.pathname.startsWith("/forgot-password") ||
    (params.get("mode") || "").trim().toLowerCase() === "reset";
  if (wantsReset) {
    setResetMode(true);
  }
})();
supabase.auth.onAuthStateChange((_event, session) => {
  renderView(session);
});
const { data } = await supabase.auth.getSession();
renderView(data.session);
