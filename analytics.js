// Lightweight privacy-friendly funnel analytics for Openmi.
// Tracks: page_view, download_click, signup_start, signup_done,
//         first_message_sent, checkout_click, payment_done.
// Sends to Openmi's Supabase `track` edge function and forwards to
// Plausible / Umami / PostHog if configured on the page.
(function () {
  if (window.openmiTrack) return;

  const TRACK_ENDPOINT = "https://umjlmqeghfrfpduhkits.supabase.co/functions/v1/track";
  const SESSION_KEY = "openmi_anon_sid";

  function getSessionId() {
    try {
      let sid = sessionStorage.getItem(SESSION_KEY);
      if (!sid) {
        const bytes = new Uint8Array(8);
        if (window.crypto && window.crypto.getRandomValues) {
          window.crypto.getRandomValues(bytes);
        } else {
          for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
        }
        sid = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
        sessionStorage.setItem(SESSION_KEY, sid);
      }
      return sid;
    } catch {
      return "";
    }
  }

  function track(event, props) {
    const name = String(event || "").trim().toLowerCase();
    if (!name) return;
    const payload = {
      event: name,
      path: window.location.pathname || "/",
      referrer: document.referrer || "",
      session_id: getSessionId(),
      props: props && typeof props === "object" ? props : {},
    };

    // Forward to Plausible / Umami / PostHog if present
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

    // Fire-and-forget to first-party Supabase analytics
    try {
      const body = JSON.stringify(payload);
      if (navigator.sendBeacon) {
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

  // Automatic page_view
  track("page_view", { title: document.title || "" });

  // Automatic download_click tracking on release links and install copy buttons
  document.addEventListener("click", (e) => {
    const link = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (link) {
      const href = link.getAttribute("href") || "";
      if (/\.(apk|exe|zip)(\?|$)/i.test(href) || /releases\/latest/i.test(href)) {
        const platform = /\.apk/i.test(href)
          ? "android"
          : /Openmi-Desktop|\.exe|\.zip/i.test(href)
            ? "desktop"
            : "cli";
        track("download_click", { platform, href });
      }
    }
    const copyBtn = e.target && e.target.closest ? e.target.closest("[data-copy]") : null;
    if (copyBtn) {
      const cmd = copyBtn.getAttribute("data-copy") || "";
      if (/npm install|install\.sh|install\.ps1|cargo install/i.test(cmd)) {
        track("download_click", { platform: "cli", method: "copy_command" });
      }
    }
  });
})();
