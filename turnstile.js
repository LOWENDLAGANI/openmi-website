// Shared Cloudflare Turnstile widget helper for Openmi web pages.
// Replace TURNSTILE_SITE_KEY below with your Cloudflare Turnstile Site Key
// from https://dash.cloudflare.com/?to=/:account/turnstile

export const TURNSTILE_SITE_KEY = window.OPENMI_TURNSTILE_SITE_KEY || "0x4AAAAAAGYHL3ohFluM7wM3";
const CAPTCHA_CONFIG_ENDPOINT = "https://umjlmqeghfrfpduhkits.supabase.co/functions/v1/cli-auth/config";

const widgetIds = new Map();
const tokens = new Map();
const mountingPromises = new Map();
let scriptPromise = null;
let remoteCaptchaEnabled = true;
let configPromise = null;

export function fetchCaptchaEnabled() {
  if (!TURNSTILE_SITE_KEY) {
    remoteCaptchaEnabled = false;
    return Promise.resolve(false);
  }
  if (configPromise) return configPromise;
  configPromise = fetch(CAPTCHA_CONFIG_ENDPOINT, { cache: "no-store" })
    .then((resp) => (resp.ok ? resp.json() : null))
    .then((data) => {
      remoteCaptchaEnabled = data?.captcha_enabled !== false;
      return remoteCaptchaEnabled;
    })
    .catch(() => {
      remoteCaptchaEnabled = true;
      return true;
    });
  return configPromise;
}

// Prefetch immediately so the toggle state is ready before forms are submitted.
fetchCaptchaEnabled();

function loadTurnstileScript() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    const onFail = (msg) => {
      scriptPromise = null;
      reject(new Error(msg));
    };
    const existing = document.querySelector('script[src*="challenges.cloudflare.com/turnstile"]');
    if (existing) {
      if (window.turnstile) {
        resolve(window.turnstile);
        return;
      }
      existing.addEventListener("load", () => {
        if (window.turnstile) resolve(window.turnstile);
        else onFail("Turnstile API unavailable after script load");
      }, { once: true });
      existing.addEventListener("error", () => onFail("Turnstile script failed to load"), { once: true });
      return;
    }
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.defer = true;
    s.onload = () => {
      if (window.turnstile) resolve(window.turnstile);
      else onFail("Turnstile API unavailable after script load");
    };
    s.onerror = () => {
      s.remove();
      onFail("Turnstile script failed to load");
    };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

function showLoadFallback(el) {
  if (!el || el.querySelector(".turnstile-fallback-msg")) return;
  const note = document.createElement("p");
  note.className = "turnstile-fallback-msg";
  note.style.cssText = "margin:4px 0;font-size:12.5px;color:#b42318;line-height:1.4;";
  note.textContent =
    "Verification widget could not load. Please disable ad blockers for openmi.space or refresh the page.";
  el.appendChild(note);
}

export async function mountTurnstile(containerId, opts = {}) {
  const el = document.getElementById(containerId);
  if (!el) return;
  if (!TURNSTILE_SITE_KEY) {
    el.style.display = "none";
    return;
  }
  const enabled = await fetchCaptchaEnabled();
  if (!enabled) {
    el.style.display = "none";
    tokens.delete(containerId);
    return;
  }
  el.style.display = "";

  if (mountingPromises.has(containerId)) {
    return mountingPromises.get(containerId);
  }

  const task = (async () => {
    try {
      const ts = await loadTurnstileScript();
      if (!ts) {
        showLoadFallback(el);
        return;
      }
      // If the container was emptied externally, clear stale widget ID before re-rendering.
      if (widgetIds.has(containerId) && el.childElementCount === 0) {
        widgetIds.delete(containerId);
      }
      if (widgetIds.has(containerId)) {
        const existingId = widgetIds.get(containerId);
        const hasLiveToken = Boolean(getTurnstileToken(containerId));
        if (opts.forceReset || !hasLiveToken) {
          tokens.delete(containerId);
          try {
            ts.reset(existingId);
          } catch (_) {
            // Re-render if the existing widget handle is stale.
            widgetIds.delete(containerId);
            el.textContent = "";
          }
        }
        if (widgetIds.has(containerId)) return;
      }
      el.textContent = "";
      const id = ts.render(el, {
        sitekey: TURNSTILE_SITE_KEY,
        theme: opts.theme || "light",
        callback: (token) => tokens.set(containerId, token),
        "expired-callback": () => tokens.delete(containerId),
        "timeout-callback": () => tokens.delete(containerId),
        "error-callback": () => tokens.delete(containerId),
      });
      widgetIds.set(containerId, id);
    } catch (_) {
      showLoadFallback(el);
    } finally {
      mountingPromises.delete(containerId);
    }
  })();

  mountingPromises.set(containerId, task);
  return task;
}

export function getTurnstileToken(containerId) {
  if (!TURNSTILE_SITE_KEY || !remoteCaptchaEnabled) return "";
  const id = widgetIds.get(containerId);
  if (window.turnstile && id !== undefined) {
    try {
      const live = window.turnstile.getResponse(id);
      if (live) return live;
    } catch (_) {
      // ignore stale widget id
    }
  }
  return tokens.get(containerId) || "";
}

export function resetTurnstile(containerId) {
  tokens.delete(containerId);
  const id = widgetIds.get(containerId);
  if (window.turnstile && id !== undefined) {
    try {
      window.turnstile.reset(id);
    } catch (_) {
      // ignore
    }
  }
}

export function isTurnstileEnabled() {
  return Boolean(TURNSTILE_SITE_KEY) && remoteCaptchaEnabled;
}
