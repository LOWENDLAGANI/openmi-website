(function () {
  const TRACK_ENDPOINT = "https://umjlmqeghfrfpduhkits.supabase.co/functions/v1/track";
  const MAX_SESSION_REPORTS = 3;
  const TOAST_DURATION_MS = 3000;
  const STORAGE_KEY = "om_reported_errors";
  const ERROR_SELECTORS = [
    '[role="alert"]',
    ".status-msg.is-error",
    ".is-error",
    ".alert-error",
    ".models-state.is-error",
    "[id$='-error']",
    "#error-message",
  ].join(",");

  const ALWAYS_REPORT_BUG_PATTERNS = [
    /\bcontent\s+must\s+be\s+a\s+string\b/i,
    /\bis\s+not\s+in\s+the\s+configured\s+model\s+catalog\b/i,
    /\bupstream\s+provider\s+returned\s+an?\s+empty\s+response\b/i,
  ];

  const NON_BUG_ERROR_PATTERNS = [
    /\b(quota\s*(exhausted|exceeded|depleted|reached|limit|used|denied)|out of quota|no quota|insufficient\s*(quota|credits?|balance|coins?|tokens?|funds?)|not enough\s*(credits?|coins?|quota|balance)|daily\s*(token\s*)?limit|monthly\s*limit|usage\s*limit|token\s*limit|starter[_\s-]?quota|claim[_\s-]?starter|free\s*tier|paid[_\s-]?only|ultra[_\s-]?only|upgrade\s*(required|to\s+|your\s+plan)|plan\s*(required|limit)|pass\s*expired|subscription\s*expired|payment\s*required|http\s*402)\b/i,
    /\b(rate[_\s-]?limit(?:ed|ing)?|too many requests|slow[_\s-]?down|queue[_\s-]?timeout|queue wait timed out|concurrency[_\s-]?limit|high traffic|try again in\s+\d|cooldown|http\s*429)\b/i,
    /\b(not[_\s-]?signed[_\s-]?in|please sign in|sign in to|log in to|login\s*(required|denied|expired)|session\s*(has\s*)?expired|invalid\s*(login|credentials?|email|password|otp|code|token|voucher|discount)|wrong\s*password|incorrect\s*password|email not confirmed|already\s*(registered|exists)|account\s*(already|banned|suspended|disabled|locked)|user\s*banned|banned|suspended|unauthorized|forbidden|access\s*denied|admin access denied|passphrase|oauth[_\s-]?state[_\s-]?expired|data\s*consent|consent\s*required|accept[_\s-]?data[_\s-]?consent|version[_\s-]?outdated|update\s*required|minimum required version|outdated\s*(version|client|app|cli)|device\s*code\s*expired|authorization\s*denied|http\s*(401|403|426))\b/i,
    /\b(aborted|aborterror|user\s*cancell?ed|cancell?ed\s*by\s*user|request\s*(was\s*)?aborted|rejected\s*by\s*user|permission\s*denied\s*by\s*user|nothing to undo|no assistant messages|leave shell mode|unknown command|doesn't support images|does not support images|enter a valid|enter a url|please enter|is required|required field|must be at least|voucher\s*expired|discount\s*expired|file\s*too\s*large|image\s*too\s*large|payload\s*too\s*large|http\s*413|no internet|offline|you are offline)\b/i,
    // Auth cooldowns, input validation, duplicate account linking, and /verify code errors.
    /\b(for security purposes,\s*you can only request this after|unable to validate email address(?::\s*invalid format)?|identity is already linked to another user|code is invalid,?\s*already used,?\s*or expired|base url must be a valid https url)\b/i,
    // Browser animation noise and generic client-side fetch/network aborts.
    /\b(skipped\s+view\s*transition\s+due\s+to\s+document\s+being\s+hidden|failed\s+to\s+fetch|networkerror\s+when\s+attempting\s+to\s+fetch\s+resource)\b/i,
    // Third-party BYOK mistakes, upstream model unavailability, and Free API pool cooldowns.
    /\b(?:byok|custom)\s+provider\b[\s\S]*?(?:(?:http\s*|status(?:\s+code)?\s*|\()(?:404|503)\b|\b(?:404\s+page\s+not\s+found|not\s+found|does\s+not\s+exist|is\s+not\s+recognized|model_unavailable|no\s+compatible\s+model\s+available|temporarily\s+unavailable)\b)/i,
    /\b(?:404\s+page\s+not\s+found|model_unavailable|the\s+model\s+is\s+temporarily\s+unavailable|no\s+compatible\s+model\s+available|no\s+available\s+auto\s+model\s+responded|all\s+free\s+api\s+providers\s+are\s+on\s+a\s+(?:\d+-?minute\s+)?timeout)\b|\b(?:the\s+)?model\s+["'`]?[^\s"'`,:;]+["'`]?\s+(?:does\s+not\s+exist|is\s+not\s+recognized)\b/i,
  ];

  const NON_BUG_EXACT_MESSAGE_PATTERNS = [
    /^(?:typeerror:\s*)?load\s+failed\.?$/i,
    /^(?:timeout|timed\s+out)\.?$/i,
  ];

  const reported = new Set();
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "[]");
    if (Array.isArray(saved)) saved.forEach((k) => { if (typeof k === "string") reported.add(k); });
  } catch {
    // Ignore storage access errors.
  }
  let toastTimer = null;

  function persistReported() {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(reported)));
    } catch {
      // Ignore storage access errors.
    }
  }

  function isReportableBugError(message, context) {
    const cleanMsg = String(message || "").trim();
    if (cleanMsg.length < 3) return false;
    const combined = `${String(context || "")} ${cleanMsg}`;
    if (ALWAYS_REPORT_BUG_PATTERNS.some((pattern) => pattern.test(combined))) return true;
    if (NON_BUG_EXACT_MESSAGE_PATTERNS.some((pattern) => pattern.test(cleanMsg))) return false;
    return !NON_BUG_ERROR_PATTERNS.some((pattern) => pattern.test(combined));
  }

  function reportText(element) {
    return String(element.textContent || "").trim().slice(0, 500);
  }

  function visible(element) {
    if (!element.isConnected || element.hidden) return false;
    if (element.id === "om-report-toast") return false;
    const style = window.getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
  }

  function showSubtleToast(text) {
    let toast = document.getElementById("om-report-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "om-report-toast";
      toast.className = "om-report-toast";
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");
      toast.addEventListener("click", () => {
        toast.classList.remove("is-visible");
      });
      document.body.appendChild(toast);
    }
    toast.textContent = text;
    toast.classList.add("is-visible");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove("is-visible");
    }, TOAST_DURATION_MS);
  }

  async function autoReport(message, context) {
    const safeMessage = String(message || "").trim().slice(0, 500);
    const safeContext = String(context || "page error").trim().slice(0, 96);
    if (!isReportableBugError(safeMessage, safeContext)) return;
    if (reported.size >= MAX_SESSION_REPORTS) return;

    const key = safeMessage.toLowerCase();
    if (reported.has(key)) return;

    reported.add(key);
    persistReported();

    try {
      const response = await fetch(TRACK_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "error_report",
          path: window.location.pathname || "/",
          props: {
            platform: "website",
            message: safeMessage,
            context: safeContext,
            app_version: "website",
          },
        }),
        keepalive: true,
      });
      if (!response.ok) return;
      const result = await response.json().catch(() => ({}));
      if (result && result.ok && !result.ignored) {
        showSubtleToast("Error reported automatically");
      }
    } catch {
      // Silent best-effort reporting.
    }
  }

  function scanErrors() {
    document.querySelectorAll(ERROR_SELECTORS).forEach((element) => {
      if (element.classList.contains("status-msg") && !element.classList.contains("is-error")) return;
      if (!visible(element)) return;
      const message = reportText(element);
      if (!message) return;
      void autoReport(message, element.id || element.className || "page error");
    });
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
    if (event.message) void autoReport(event.message, "JavaScript runtime");
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const msg = reason instanceof Error ? reason.message : String(reason || "Unhandled promise rejection");
    void autoReport(msg, "Unhandled promise rejection");
  });
})();
