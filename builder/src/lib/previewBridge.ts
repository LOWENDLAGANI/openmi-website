import type { ProjectFiles } from "./types";

export const PREVIEW_BRIDGE_SOURCE = "openmi-preview-bridge";

const BRIDGE_SCRIPT = `<script>
(function() {
  var SOURCE = "${PREVIEW_BRIDGE_SOURCE}";

  function createMemoryStorage() {
    var store = Object.create(null);
    return {
      get length() { return Object.keys(store).length; },
      key: function(i) { var keys = Object.keys(store); return i >= 0 && i < keys.length ? keys[i] : null; },
      getItem: function(k) { var key = String(k); return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null; },
      setItem: function(k, v) { store[String(k)] = String(v); },
      removeItem: function(k) { delete store[String(k)]; },
      clear: function() { store = Object.create(null); }
    };
  }

  ["localStorage", "sessionStorage"].forEach(function(prop) {
    try {
      var s = window[prop];
      var probeKey = "__openmi_probe__";
      s.setItem(probeKey, "1");
      s.removeItem(probeKey);
    } catch (_) {
      try {
        Object.defineProperty(window, prop, {
          value: createMemoryStorage(),
          configurable: true,
          enumerable: true
        });
      } catch (__) {}
    }
  });

  var errorWindowStart = Date.now();
  var errorCount = 0;
  var logWindowStart = Date.now();
  var logCount = 0;
  var pendingLogs = [];
  var flushTimer = null;

  function truncateMsg(text) {
    var s = String(text || "");
    return s.length > 2000 ? s.slice(0, 2000) + "..." : s;
  }

  function flushLogs() {
    flushTimer = null;
    if (pendingLogs.length === 0) return;
    var batch = pendingLogs.splice(0, 40);
    try {
      window.parent.postMessage({
        __openmi: SOURCE,
        batch: batch
      }, "*");
    } catch (_) {}
  }

  function post(level, message, stack, source) {
    var now = Date.now();
    if (level === "error") {
      if (now - errorWindowStart > 1000) {
        errorWindowStart = now;
        errorCount = 0;
      }
      if (errorCount >= 20) return;
      errorCount += 1;
      try {
        window.parent.postMessage({
          __openmi: SOURCE,
          level: "error",
          message: truncateMsg(message),
          stack: stack ? String(stack).slice(0, 4000) : "",
          source: source ? String(source) : ""
        }, "*");
      } catch (_) {}
      return;
    }

    if (now - logWindowStart > 1000) {
      logWindowStart = now;
      logCount = 0;
    }
    if (logCount >= 40) return;
    logCount += 1;

    pendingLogs.push({
      level: level,
      message: truncateMsg(message),
      stack: stack ? String(stack).slice(0, 2000) : "",
      source: source ? String(source) : ""
    });
    if (!flushTimer) {
      flushTimer = setTimeout(flushLogs, 120);
    }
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

function isLocalRef(ref: string): boolean {
  const trimmed = ref.trim();
  if (!trimmed) return false;
  return !/^(?:https?:|\/\/|data:|blob:|mailto:|tel:|#)/i.test(trimmed);
}

function cleanLocalPath(ref: string): string {
  return ref
    .trim()
    .split("#")[0]
    .split("?")[0]
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
}

function getAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const m = re.exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
}

const ASSET_MIME_TYPES: Record<string, string> = {
  svg: "image/svg+xml",
  json: "application/json",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  ico: "image/x-icon",
};

function toDataUri(path: string, content: string): string | null {
  const trimmed = String(content ?? "").trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("data:")) return trimmed;

  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const mime = ASSET_MIME_TYPES[ext];
  if (!mime) return null;

  if (ext === "svg" || ext === "json") {
    return `data:${mime};charset=utf-8,${encodeURIComponent(content)}`;
  }

  if (/^[A-Za-z0-9+/=\r\n]+$/.test(trimmed) && trimmed.length > 16) {
    return `data:${mime};base64,${trimmed.replace(/\s+/g, "")}`;
  }

  const bytes = new TextEncoder().encode(content);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return `data:${mime};base64,${btoa(bin)}`;
}

function rewriteCssAssetUrls(css: string, files: ProjectFiles): string {
  return css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (match, _quote: string, ref: string) => {
    if (!isLocalRef(ref)) return match;
    const clean = cleanLocalPath(ref);
    const asset = files[clean];
    if (typeof asset !== "string") return match;
    const uri = toDataUri(clean, asset);
    return uri ? `url("${uri}")` : match;
  });
}

function rewriteSrcset(srcset: string, files: ProjectFiles): string {
  return srcset
    .split(",")
    .map((candidate) => {
      const trimmed = candidate.trim();
      if (!trimmed) return candidate;
      const parts = trimmed.split(/\s+/);
      const ref = parts[0];
      if (!ref || !isLocalRef(ref)) return candidate;
      const clean = cleanLocalPath(ref);
      const asset = files[clean];
      if (typeof asset !== "string") return candidate;
      const uri = toDataUri(clean, asset);
      if (!uri) return candidate;
      parts[0] = uri;
      return parts.join(" ");
    })
    .join(", ");
}

function replaceAttr(tag: string, name: string, nextVal: string): string {
  const re = new RegExp(`(\\b${name}\\s*=\\s*)(?:"[^"]*"|'[^']*'|[^\\s>]+)`, "i");
  return tag.replace(re, `$1"${nextVal}"`);
}

/**
 * Compiles virtual project files into a single self-contained HTML string.
 * When `includeBridge` is true, injects the storage shim + runtime error/console capture script
 * for Openmi's self-healing live preview loop.
 */
export function buildPreviewHtml(files: ProjectFiles, includeBridge = true): string {
  let html = files["index.html"] ?? "";
  if (!html.trim()) {
    return "";
  }

  // Inline local <link rel="stylesheet" href="..."> and icon links regardless of attribute order
  html = html.replace(/<link\b([^>]*?)\/?>/gi, (match, attrs: string) => {
    const rel = getAttr(attrs, "rel") ?? "";
    const href = getAttr(attrs, "href");
    if (!href || !isLocalRef(href)) return match;
    const clean = cleanLocalPath(href);
    const content = files[clean];
    if (typeof content !== "string") return match;

    if (/\bstylesheet\b/i.test(rel)) {
      return `<style data-openmi-file="${clean}">\n${rewriteCssAssetUrls(content, files)}\n</style>`;
    }
    if (/\bicon\b/i.test(rel)) {
      const uri = toDataUri(clean, content);
      if (uri) {
        return replaceAttr(match, "href", uri);
      }
    }
    return match;
  });

  // Inline local <script ... src="..."></script> regardless of attribute order
  html = html.replace(/<script\b([^>]*)>\s*<\/script>/gi, (match, attrs: string) => {
    const src = getAttr(attrs, "src");
    if (!src || !isLocalRef(src)) return match;
    const clean = cleanLocalPath(src);
    const js = files[clean];
    if (typeof js !== "string") return match;

    const isModule = /\btype\s*=\s*["']module["']/i.test(attrs);
    const typeAttr = isModule ? ' type="module"' : "";
    const safeJs = js.replace(/<\/script>/gi, "<\\/script>");
    return `<script${typeAttr} data-openmi-file="${clean}">\n${safeJs}\n</script>`;
  });

  // Inline local asset references in <img src|srcset> and <source src|srcset>
  html = html.replace(/<(img|source)\b([^>]*?)>/gi, (match, _tag: string, attrs: string) => {
    let next = match;
    const src = getAttr(attrs, "src");
    if (src && isLocalRef(src)) {
      const clean = cleanLocalPath(src);
      const asset = files[clean];
      if (typeof asset === "string") {
        const uri = toDataUri(clean, asset);
        if (uri) next = replaceAttr(next, "src", uri);
      }
    }
    const srcset = getAttr(attrs, "srcset");
    if (srcset) {
      const updated = rewriteSrcset(srcset, files);
      if (updated !== srcset) {
        next = replaceAttr(next, "srcset", updated);
      }
    }
    return next;
  });

  // Rewrite CSS url(...) inside inline <style> tags
  html = html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, open: string, css: string, close: string) => {
    return `${open}${rewriteCssAssetUrls(css, files)}${close}`;
  });

  if (!includeBridge) return html;

  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (m) => `${m}\n${BRIDGE_SCRIPT}`);
  }
  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(/<html\b[^>]*>/i, (m) => `${m}\n<head>${BRIDGE_SCRIPT}</head>`);
  }
  if (/^\uFEFF?\s*<!doctype\b[^>]*>/i.test(html)) {
    return html.replace(/^\uFEFF?\s*<!doctype\b[^>]*>/i, (m) => `${m}\n${BRIDGE_SCRIPT}`);
  }
  return `${BRIDGE_SCRIPT}\n${html}`;
}
