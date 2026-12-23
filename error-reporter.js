(function () {
  const TRACK_ENDPOINT = "https://umjlmqeghfrfpduhkits.supabase.co/functions/v1/track";
  const ERROR_SELECTORS = [
    '[role="alert"]',
    ".status-msg.is-error",
    ".is-error",
    ".alert-error",
    ".models-state.is-error",
    "[id$='-error']",
    "#error-message",
  ].join(",");

  function reportText(element) {
    const copy = element.cloneNode(true);
    copy.querySelectorAll(".om-error-report").forEach((button) => button.remove());
    return String(copy.textContent || "").trim().slice(0, 500);
  }

  function visible(element) {
    if (!element.isConnected || element.hidden) return false;
    const style = window.getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
  }

  async function sendReport(button, message, context) {
    button.disabled = true;
    button.textContent = "Sending…";
    try {
      const response = await fetch(TRACK_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "error_report",
          path: window.location.pathname || "/",
          props: {
            platform: "website",
            message,
            context: String(context || "page error").slice(0, 96),
            app_version: "website",
          },
        }),
        keepalive: true,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      button.textContent = "Sent";
      button.title = result.notified
        ? "Report sent to Openmi."
        : "Report saved, but operator email notification was not delivered.";
      button.classList.add("is-sent");
    } catch {
      button.disabled = false;
      button.textContent = "Retry";
      button.title = "Could not send the report. Tap to try again.";
    }
  }

  function addReportButton(element, context = "page error") {
    if (element.classList.contains("status-msg") && !element.classList.contains("is-error")) return;
    if (!visible(element) || element.querySelector(".om-error-report")) return;
    const message = reportText(element);
    if (!message) return;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "om-error-report";
    button.textContent = "Report";
    button.setAttribute("aria-label", "Send this error report to Openmi");
    button.title = "Send this error text and page name to Openmi. No chat prompts or stack traces are included.";
    button.addEventListener("click", () => sendReport(button, message, context));
    element.appendChild(button);
  }

  function scanErrors() {
    document.querySelectorAll(ERROR_SELECTORS).forEach((element) => {
      addReportButton(element, element.id || element.className || "page error");
    });
  }

  function showRuntimeError(message, context) {
    let surface = document.getElementById("om-runtime-error");
    if (!surface) {
      surface = document.createElement("div");
      surface.id = "om-runtime-error";
      surface.className = "om-runtime-error";
      surface.setAttribute("role", "alert");
      document.body.appendChild(surface);
    }
    const text = document.createElement("span");
    text.textContent = String(message || "Unexpected application error").slice(0, 1400);
    surface.replaceChildren(text);
    addReportButton(surface, context);
  }

  const style = document.createElement("link");
  style.rel = "stylesheet";
  style.href = "/error-reporter.css";
  document.head.appendChild(style);

  scanErrors();
  new MutationObserver(scanErrors).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "hidden", "style"],
  });

  window.addEventListener("error", (event) => {
    if (event.message) showRuntimeError(event.message, "JavaScript runtime");
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    showRuntimeError(reason instanceof Error ? reason.message : String(reason || "Unhandled promise rejection"), "Unhandled promise rejection");
  });
})();
