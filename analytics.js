// Lightweight privacy-friendly multi-platform analytics for Openmi Website.
// Tracks: page_view, download_click, signup_start, signup_done,
//         first_message_sent, model_used, feature_used, checkout_click, payment_done.
// Sends to Openmi's Supabase `track` Edge Function (with optional Bearer auth for
// signed-in Free vs Paid attribution) and forwards to Plausible / Umami / PostHog if configured.
(function () {
  if (window.openmiTrack) return;

  const TRACK_ENDPOINT = "https://umjlmqeghfrfpduhkits.supabase.co/functions/v1/track";
  const SESSION_KEY = "openmi_anon_sid";
  const VISITOR_KEY = "openmi_anon_vid";
  const UTM_KEY = "openmi_utm_v1";
  const OPTOUT_KEY = "openmi_telemetry_optout";
  const SUPABASE_AUTH_KEY = "sb-umjlmqeghfrfpduhkits-auth-token";

  function isOptedOut() {
    try {
      return localStorage.getItem(OPTOUT_KEY) === "1";
    } catch {
      return false;
    }
  }

  function randomHex(byteLength) {
    const bytes = new Uint8Array(byteLength);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function getSessionId() {
    try {
      let sid = sessionStorage.getItem(SESSION_KEY);
      if (!sid) {
        sid = randomHex(8);
        sessionStorage.setItem(SESSION_KEY, sid);
      }
      return sid;
    } catch {
      return "";
    }
  }

  function getVisitorId() {
    try {
      let vid = localStorage.getItem(VISITOR_KEY);
      if (!vid) {
        vid = randomHex(12);
        localStorage.setItem(VISITOR_KEY, vid);
      }
      return vid;
    } catch {
      return "";
    }
  }

  function getAuthToken() {
    try {
      const raw = localStorage.getItem(SUPABASE_AUTH_KEY);
      if (!raw) return "";
      const parsed = JSON.parse(raw);
      const token =
        (parsed && typeof parsed.access_token === "string" && parsed.access_token) ||
        (parsed && parsed.currentSession && typeof parsed.currentSession.access_token === "string" && parsed.currentSession.access_token) ||
        "";
      if (!token || token.split(".").length !== 3) return "";
      const exp = Number(parsed?.expires_at || parsed?.currentSession?.expires_at || 0);
      if (exp && exp * 1000 < Date.now() - 30_000) return "";
      return token;
    } catch {
      return "";
    }
  }

  function detectClientEnv() {
    const ua = navigator.userAgent || "";
    const lower = ua.toLowerCase();

    let os = "unknown";
    if (/android/.test(lower)) os = "android";
    else if (/iphone|ipad|ipod|ios/.test(lower)) os = "ios";
    else if (/cros/.test(lower)) os = "chromeos";
    else if (/windows|win32|win64/.test(lower)) os = "windows";
    else if (/mac os x|macintosh/.test(lower)) os = "macos";
    else if (/linux|x11/.test(lower)) os = "linux";

    let device_type = "desktop";
    if (/ipad|tablet/.test(lower) || (/android/.test(lower) && !/mobile/.test(lower))) {
      device_type = "tablet";
    } else if (/mobi|iphone|ipod|android/.test(lower)) {
      device_type = "mobile";
    }

    let browser = "other";
    if (/edg\//.test(lower)) browser = "edge";
    else if (/opr\/|opera/.test(lower)) browser = "opera";
    else if (/firefox|fxios/.test(lower)) browser = "firefox";
    else if (/wv\)|webview/.test(lower)) browser = "webview";
    else if (/chrome|crios/.test(lower)) browser = "chrome";
    else if (/safari/.test(lower)) browser = "safari";

    let region = "";
    try {
      region = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    } catch {}

    return { os, device_type, browser, region };
  }

  function getCountryHint() {
    try {
      const geo = sessionStorage.getItem("openmi_geo_country_v1") || "";
      if (/^[A-Za-z]{2}$/.test(geo)) return geo.toUpperCase();
      const manual = localStorage.getItem("openmi_country_v1") || "";
      if (/^[A-Za-z]{2}$/.test(manual)) return manual.toUpperCase();
    } catch {}
    return "";
  }

  function getUtmParams() {
    let saved = {};
    try {
      const raw = sessionStorage.getItem(UTM_KEY);
      if (raw) saved = JSON.parse(raw) || {};
    } catch {}

    try {
      const params = new URLSearchParams(window.location.search || "");
      const src = (params.get("utm_source") || "").trim().toLowerCase().slice(0, 80);
      const med = (params.get("utm_medium") || "").trim().toLowerCase().slice(0, 80);
      const camp = (params.get("utm_campaign") || "").trim().toLowerCase().slice(0, 80);
      if (src || med || camp) {
        saved = {
          utm_source: src || saved.utm_source || "",
          utm_medium: med || saved.utm_medium || "",
          utm_campaign: camp || saved.utm_campaign || "",
        };
        sessionStorage.setItem(UTM_KEY, JSON.stringify(saved));
      }
    } catch {}

    return saved;
  }

  const clientEnv = detectClientEnv();
  const pageEnteredAt = Date.now();
  let lastHeartbeatAt = Date.now();
  let sessionEndSent = false;
  let webMessagesSent = 0;

  function track(event, props) {
    if (isOptedOut()) return;
    const name = String(event || "").trim().toLowerCase();
    if (!name) return;

    const cleanProps = props && typeof props === "object" ? props : {};
    const utm = getUtmParams();
    const country = getCountryHint();

    if (name === "model_used" || name === "first_message_sent") {
      webMessagesSent += 1;
    }

    const payload = {
      event: name,
      path: window.location.pathname || "/",
      referrer: document.referrer || "",
      session_id: getSessionId(),
      visitor_id: getVisitorId(),
      platform: "web",
      os: clientEnv.os,
      device_type: clientEnv.device_type,
      browser: clientEnv.browser,
      region: clientEnv.region,
      ...(country ? { country } : {}),
      ...(utm.utm_source ? { utm_source: utm.utm_source } : {}),
      ...(utm.utm_medium ? { utm_medium: utm.utm_medium } : {}),
      ...(utm.utm_campaign ? { utm_campaign: utm.utm_campaign } : {}),
      ...(cleanProps.model_id ? { model_id: String(cleanProps.model_id) } : {}),
      ...(cleanProps.model_tier ? { model_tier: String(cleanProps.model_tier) } : {}),
      ...(cleanProps.model_source ? { model_source: String(cleanProps.model_source) } : {}),
      ...(cleanProps.byok_provider ? { byok_provider: String(cleanProps.byok_provider) } : {}),
      ...(cleanProps.feature ? { feature: String(cleanProps.feature) } : {}),
      ...(cleanProps.outcome ? { outcome: String(cleanProps.outcome) } : {}),
      ...(Number.isFinite(Number(cleanProps.duration_ms)) ? { duration_ms: Math.round(Number(cleanProps.duration_ms)) } : {}),
      ...(Number.isFinite(Number(cleanProps.tokens_total)) ? { tokens_total: Math.round(Number(cleanProps.tokens_total)) } : {}),
      ...(Number.isFinite(Number(cleanProps.steps_count)) ? { steps_count: Math.round(Number(cleanProps.steps_count)) } : {}),
      ...(typeof cleanProps.is_streaming === "boolean" ? { is_streaming: cleanProps.is_streaming } : {}),
      ...(cleanProps.current_view ? { current_view: String(cleanProps.current_view) } : {}),
      props: cleanProps,
    };

    // Forward to Plausible / Umami / PostHog if present (skip high-frequency heartbeats)
    if (name !== "heartbeat" && name !== "session_end") {
      try {
        if (typeof window.plausible === "function") {
          window.plausible(name, { props: payload.props });
        }
        if (window.umami && typeof window.umami.track === "function") {
          window.umami.track(name, payload.props);
        }
        if (window.posthog && typeof window.posthog.capture === "function") {
          window.posthog.capture(name, payload.props);
        }
      } catch {}
    }

    // Fire-and-forget to first-party Supabase analytics
    try {
      const body = JSON.stringify(payload);
      const token = getAuthToken();
      if (token && typeof fetch === "function") {
        fetch(TRACK_ENDPOINT, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body,
          keepalive: true,
        }).catch(() => {});
      } else if (navigator.sendBeacon) {
        const blob = new Blob([body], { type: "application/json" });
        navigator.sendBeacon(TRACK_ENDPOINT, blob);
      } else if (typeof fetch === "function") {
        fetch(TRACK_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          keepalive: true,
        }).catch(() => {});
      }
    } catch {}
  }

  window.openmiTrack = track;
  window.openmiTrackFeature = function (feature, extra) {
    track("feature_used", Object.assign({ feature: String(feature || "").trim().toLowerCase() }, extra || {}));
  };
  window.openmiTrackModel = function (modelId, modelTier, extra) {
    const tier = String(modelTier || "unknown").trim().toLowerCase();
    const inferredSource =
      tier === "byok" ? "byok" : tier === "free_api" ? "free_api" : tier === "local" ? "local" : "cloud";
    track(
      "model_used",
      Object.assign(
        {
          model_id: String(modelId || "").trim(),
          model_tier: tier,
          model_source: inferredSource,
        },
        extra || {},
      ),
    );
  };
  window.openmiTrackTurn = function (opts) {
    if (!opts || typeof opts !== "object") return;
    track("turn_completed", opts);
  };
  window.openmiTrackByok = function (outcome, provider, source, extra) {
    track(
      "byok_configured",
      Object.assign(
        {
          outcome: String(outcome || "updated").trim().toLowerCase(),
          byok_provider: String(provider || "custom").trim().toLowerCase(),
          model_source: String(source || "byok").trim().toLowerCase(),
        },
        extra || {},
      ),
    );
  };
  window.openmiTrackPresence = function (extra) {
    lastHeartbeatAt = Date.now();
    track(
      "heartbeat",
      Object.assign(
        {
          current_view: window.location.pathname || "/",
          model_source: "idle",
          is_streaming: false,
        },
        extra || {},
      ),
    );
  };

  // Automatic page_view (also seeds active_presence on the server)
  track("page_view", { title: document.title || "", current_view: window.location.pathname || "/" });

  // Lightweight 75s visibility-gated presence heartbeat for live "Currently Active" count
  const HEARTBEAT_INTERVAL_MS = 75_000;
  setInterval(() => {
    if (document.visibilityState !== "visible") return;
    window.openmiTrackPresence();
  }, HEARTBEAT_INTERVAL_MS);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - lastHeartbeatAt >= 45_000) {
      window.openmiTrackPresence();
    }
  });

  window.addEventListener("pagehide", () => {
    if (sessionEndSent) return;
    sessionEndSent = true;
    const durationMs = Date.now() - pageEnteredAt;
    if (durationMs < 2000) return;
    track("session_end", {
      duration_ms: durationMs,
      steps_count: webMessagesSent,
      current_view: window.location.pathname || "/",
    });
  });

  // Automatic download_click tracking on release links and install copy buttons
  document.addEventListener("click", (e) => {
    const link = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (link) {
      const href = link.getAttribute("href") || "";
      if (/\.(apk|exe|msi|dmg|appimage|deb|zip)(\?|$)/i.test(href) || /releases\/latest/i.test(href)) {
        const target_platform = /\.apk|Openmi-Android/i.test(href)
          ? "android"
          : /\.(exe|msi|dmg|appimage)|Openmi-Desktop|rune/i.test(href)
          ? "desktop"
          : "cli";
        track("download_click", { target_platform, platform: target_platform, href });
      }
    }
    const copyBtn = e.target && e.target.closest ? e.target.closest("[data-copy]") : null;
    if (copyBtn) {
      const cmd = copyBtn.getAttribute("data-copy") || "";
      if (/npm install|install\.sh|install\.ps1|cargo install|pkg install/i.test(cmd)) {
        const target_platform = /pkg install/i.test(cmd) ? "termux" : "cli";
        track("download_click", { target_platform, platform: target_platform, method: "copy_command" });
      }
    }
  });
})();
