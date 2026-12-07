import type { ProjectFiles } from "./types";

export const PREVIEW_BRIDGE_SOURCE = "openmi-preview-bridge";

const BRIDGE_SCRIPT = `<script>
(function() {
  var SOURCE = "${PREVIEW_BRIDGE_SOURCE}";
  function post(level, message, stack, source) {
    try {
      window.parent.postMessage({
        __openmi: SOURCE,
        level: level,
        message: String(message || ""),
        stack: stack ? String(stack) : "",
        source: source ? String(source) : ""
      }, "*");
    } catch (_) {}
  }

  window.addEventListener("error", function(ev) {
    var err = ev.error;
    var loc = ev.filename ? (ev.filename + ":" + ev.lineno + ":" + ev.colno) : "";
    post("error", ev.message || (err && err.message) || "Runtime error", err && err.stack ? err.stack : loc, loc);
  });

  window.addEventListener("unhandledrejection", function(ev) {
    var reason = ev.reason;
    var msg = reason && reason.message ? reason.message : String(reason || "Unhandled promise rejection");
    var stack = reason && reason.stack ? reason.stack : "";
    post("error", msg, stack, "unhandledrejection");
  });

  var origError = console.error;
  var origWarn = console.warn;
  var origLog = console.log;

  function fmtArgs(args) {
    return Array.prototype.slice.call(args).map(function(a) {
      if (a instanceof Error) return a.message + (a.stack ? "\\n" + a.stack : "");
      if (typeof a === "object" && a !== null) {
        try { return JSON.stringify(a); } catch (_) { return String(a); }
      }
      return String(a);
    }).join(" ");
  }

  console.error = function() {
    post("error", fmtArgs(arguments), "", "console.error");
    return origError.apply(console, arguments);
  };
  console.warn = function() {
    post("warn", fmtArgs(arguments), "", "console.warn");
    return origWarn.apply(console, arguments);
  };
  console.log = function() {
    post("log", fmtArgs(arguments), "", "console.log");
    return origLog.apply(console, arguments);
  };
})();
</script>`;

/**
 * Compiles virtual project files into a single self-contained HTML string.
 * When `includeBridge` is true, injects the runtime error/console capture script
 * for Openmi's self-healing live preview loop.
 */
export function buildPreviewHtml(files: ProjectFiles, includeBridge = true): string {
  let html = files["index.html"] ?? "";
  if (!html.trim()) {
    html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Openmi Preview</title></head>
<body style="font-family:Inter,sans-serif;padding:32px;color:#333;">Waiting for index.html…</body>
</html>`;
  }

  // Inline local CSS <link rel="stylesheet" href="...">
  html = html.replace(
    /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["'](?:\.\/)?([^"'http][^"']*)["'][^>]*\/?>/gi,
    (match, relPath: string) => {
      const clean = relPath.trim().replace(/^\/+/, "");
      const css = files[clean];
      if (typeof css === "string") {
        return `<style data-openmi-file="${clean}">\n${css}\n</style>`;
      }
      return match;
    },
  );

  // Inline local JS <script ... src="..."></script>
  html = html.replace(
    /<script\b([^>]*)src=["'](?:\.\/)?([^"'http][^"']*)["']([^>]*)>\s*<\/script>/gi,
    (match, before: string, relPath: string, after: string) => {
      const clean = relPath.trim().replace(/^\/+/, "");
      const js = files[clean];
      if (typeof js === "string") {
        const isModule = /type=["']module["']/i.test(before + after);
        const typeAttr = isModule ? ' type="module"' : "";
        const safeJs = js.replace(/<\/script>/gi, "<\\/script>");
        return `<script${typeAttr} data-openmi-file="${clean}">\n${safeJs}\n</script>`;
      }
      return match;
    },
  );

  if (!includeBridge) return html;

  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (m) => `${m}\n${BRIDGE_SCRIPT}`);
  }
  return `${BRIDGE_SCRIPT}\n${html}`;
}
