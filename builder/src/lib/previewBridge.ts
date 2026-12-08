import type { ProjectFiles } from "./types";

export const PREVIEW_BRIDGE_SOURCE = "openmi-preview-bridge";

function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

function buildBridgeScript(entryPath: string, htmlPages: string[], initialHash = ""): string {
  const safeEntry = safeJsonForInlineScript(entryPath);
  const safePages = safeJsonForInlineScript(htmlPages);
  const safeHash = safeJsonForInlineScript(initialHash);

  return `<script>
(function() {
  var SOURCE = "${PREVIEW_BRIDGE_SOURCE}";
  var CURRENT_PAGE = ${safeEntry};
  var HTML_PAGES = ${safePages};
  var INITIAL_HASH = ${safeHash};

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

  function resolvePageHref(rawHref) {
    if (!rawHref) return null;
    var trimmed = String(rawHref).trim();
    if (!trimmed || trimmed.charAt(0) === "#") return null;
    if (/^(?:https?:|mailto:|tel:|javascript:|data:|blob:|\\/\\/)/i.test(trimmed)) return null;

    var hashIdx = trimmed.indexOf("#");
    var hash = hashIdx !== -1 ? trimmed.slice(hashIdx) : "";
    var withoutHash = hashIdx !== -1 ? trimmed.slice(0, hashIdx) : trimmed;
    var queryIdx = withoutHash.indexOf("?");
    var pathPart = (queryIdx !== -1 ? withoutHash.slice(0, queryIdx) : withoutHash).trim();

    if (!pathPart || pathPart === "/") {
      return HTML_PAGES.indexOf("index.html") !== -1 ? { page: "index.html", hash: hash } : null;
    }

    var normalizedParts = [];
    if (pathPart.charAt(0) !== "/") {
      var dirParts = String(CURRENT_PAGE || "index.html").split("/").slice(0, -1);
      for (var i = 0; i < dirParts.length; i++) {
        if (dirParts[i]) normalizedParts.push(dirParts[i]);
      }
    }
    var segs = pathPart.replace(/^\\/+/, "").split("/");
    for (var j = 0; j < segs.length; j++) {
      var seg = segs[j];
      if (!seg || seg === ".") continue;
      if (seg === "..") {
        if (normalizedParts.length > 0) normalizedParts.pop();
        continue;
      }
      normalizedParts.push(seg);
    }
    var rel = normalizedParts.join("/");
    var candidates = [];
    if (!rel) {
      candidates.push("index.html");
    } else if (/\\.html?$/i.test(rel)) {
      candidates.push(rel);
    } else if (pathPart.slice(-1) === "/") {
      candidates.push(rel + "/index.html", rel + ".html");
    } else {
      candidates.push(rel, rel + ".html", rel + "/index.html");
    }

    for (var k = 0; k < candidates.length; k++) {
      if (HTML_PAGES.indexOf(candidates[k]) !== -1) {
        return { page: candidates[k], hash: hash };
      }
    }
    return null;
  }

  document.addEventListener("click", function(ev) {
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    var target = ev.target;
    while (target && target !== document && target.nodeType === 1) {
      if (target.tagName && target.tagName.toLowerCase() === "a") break;
      target = target.parentElement;
    }
    if (!target || !target.tagName || target.tagName.toLowerCase() !== "a") return;
    if (target.hasAttribute("download")) return;
    var tgt = (target.getAttribute("target") || "").trim().toLowerCase();
    if (tgt && tgt !== "_self") return;

    var rawHref = target.getAttribute("href");
    var resolved = resolvePageHref(rawHref);
    if (!resolved) return;

    ev.preventDefault();
    try {
      window.parent.postMessage({
        __openmi: SOURCE,
        type: "navigate",
        page: resolved.page,
        hash: resolved.hash
      }, "*");
    } catch (_) {}
  }, true);

  document.addEventListener("submit", function(ev) {
    if (ev.defaultPrevented) return;
    var form = ev.target;
    if (!form || !form.tagName || form.tagName.toLowerCase() !== "form") return;
    var method = (form.getAttribute("method") || "get").trim().toLowerCase();
    if (method !== "get") return;
    var action = form.getAttribute("action");
    var resolved = resolvePageHref(action);
    if (!resolved) return;

    ev.preventDefault();
    try {
      window.parent.postMessage({
        __openmi: SOURCE,
        type: "navigate",
        page: resolved.page,
        hash: resolved.hash
      }, "*");
    } catch (_) {}
  }, true);

  if (INITIAL_HASH && INITIAL_HASH.length > 1) {
    window.addEventListener("DOMContentLoaded", function() {
      try {
        var id = decodeURIComponent(INITIAL_HASH.slice(1));
        var el = document.getElementById(id) || document.querySelector('[name="' + id.replace(/"/g, '\\"') + '"]');
        if (el && el.scrollIntoView) el.scrollIntoView();
      } catch (_) {}
    });
  }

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
}

export function listHtmlPages(files: ProjectFiles): string[] {
  return Object.keys(files)
    .filter((p) => /\.html?$/i.test(p) && String(files[p] ?? "").trim().length > 0)
    .sort((a, b) => {
      if (a === "index.html") return -1;
      if (b === "index.html") return 1;
      return a.localeCompare(b);
    });
}

function isLocalRef(ref: string): boolean {
  const trimmed = ref.trim();
  if (!trimmed) return false;
  return !/^(?:https?:|\/\/|data:|blob:|mailto:|tel:|javascript:|#)/i.test(trimmed);
}

function normalizePosixFromBase(baseFilePath: string, ref: string): string {
  const cleanRef = ref.trim().split("#")[0].split("?")[0].replace(/\\/g, "/");
  const isRootAbsolute = cleanRef.startsWith("/");
  const baseParts = isRootAbsolute
    ? []
    : baseFilePath.replace(/\\/g, "/").split("/").slice(0, -1).filter(Boolean);

  const combined = [...baseParts];
  for (const seg of cleanRef.replace(/^\/+/, "").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (combined.length > 0) combined.pop();
      continue;
    }
    combined.push(seg);
  }
  return combined.join("/");
}

export function resolveLocalFilePath(
  baseFilePath: string,
  ref: string,
  files: ProjectFiles,
  tryJsExtensions = false,
): string | null {
  if (!isLocalRef(ref)) return null;

  const candidates: string[] = [];
  const relativeResolved = normalizePosixFromBase(baseFilePath, ref);
  if (relativeResolved) candidates.push(relativeResolved);

  const rootFallback = ref
    .trim()
    .split("#")[0]
    .split("?")[0]
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
  if (rootFallback && rootFallback !== relativeResolved) {
    candidates.push(rootFallback);
  }

  for (const cand of candidates) {
    if (typeof files[cand] === "string") return cand;
    if (tryJsExtensions) {
      for (const ext of [".js", ".mjs", "/index.js"]) {
        if (typeof files[`${cand}${ext}`] === "string") {
          return `${cand}${ext}`;
        }
      }
    }
  }

  return null;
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

function encodeUtf8Base64(content: string): string {
  const bytes = new TextEncoder().encode(content);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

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

  return `data:${mime};base64,${encodeUtf8Base64(content)}`;
}

function processCssWithImports(
  css: string,
  baseCssPath: string,
  files: ProjectFiles,
  visited: Set<string>,
): string {
  const withImports = css.replace(
    /@import\s+(?:url\(\s*)?(['"]?)([^)'";\s]+)\1\s*\)?([^;]*);/gi,
    (match, _quote: string, ref: string, mediaClause: string) => {
      if (!isLocalRef(ref)) return match;
      const resolved = resolveLocalFilePath(baseCssPath, ref, files);
      if (!resolved || visited.has(resolved)) return match;
      const importedCss = files[resolved];
      if (typeof importedCss !== "string") return match;

      visited.add(resolved);
      const processed = processCssWithImports(importedCss, resolved, files, visited);
      const media = String(mediaClause ?? "").trim();
      return media ? `@media ${media} {\n${processed}\n}` : processed;
    },
  );

  return withImports.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (match, _quote: string, ref: string) => {
    const resolved = resolveLocalFilePath(baseCssPath, ref, files);
    if (!resolved) return match;
    const asset = files[resolved];
    if (typeof asset !== "string") return match;
    const uri = toDataUri(resolved, asset);
    return uri ? `url("${uri}")` : match;
  });
}

function rewriteModuleImportsToDataUris(
  js: string,
  baseJsPath: string,
  files: ProjectFiles,
  visiting: Set<string>,
  cache: Map<string, string>,
): string {
  const resolveToDataUri = (spec: string): string | null => {
    const targetPath = resolveLocalFilePath(baseJsPath, spec, files, true);
    if (!targetPath) return null;
    if (cache.has(targetPath)) return cache.get(targetPath)!;
    if (visiting.has(targetPath)) {
      // Break circular dependency cleanly without infinite recursion
      const raw = String(files[targetPath] ?? "");
      return `data:text/javascript;base64,${encodeUtf8Base64(raw)}`;
    }
    const targetSource = files[targetPath];
    if (typeof targetSource !== "string") return null;

    visiting.add(targetPath);
    const rewrittenTarget = rewriteModuleImportsToDataUris(targetSource, targetPath, files, visiting, cache);
    visiting.delete(targetPath);

    const dataUri = `data:text/javascript;base64,${encodeUtf8Base64(rewrittenTarget)}`;
    cache.set(targetPath, dataUri);
    return dataUri;
  };

  let out = js.replace(
    /(\b(?:import|export)\b[\w\s{},*$\n\r]*?\bfrom\s*)(['"])([^'"]+)\2/g,
    (match, prefix: string, quote: string, spec: string) => {
      const uri = resolveToDataUri(spec);
      return uri ? `${prefix}${quote}${uri}${quote}` : match;
    },
  );

  out = out.replace(
    /(^|[;\n\r{}])([ \t]*import\s+)(['"])([^'"]+)\3/g,
    (match, boundary: string, prefix: string, quote: string, spec: string) => {
      const uri = resolveToDataUri(spec);
      return uri ? `${boundary}${prefix}${quote}${uri}${quote}` : match;
    },
  );

  out = out.replace(
    /(\bimport\s*\(\s*)(['"])([^'"]+)\2(\s*\))/g,
    (match, prefix: string, quote: string, spec: string, suffix: string) => {
      const uri = resolveToDataUri(spec);
      return uri ? `${prefix}${quote}${uri}${quote}${suffix}` : match;
    },
  );

  return out;
}

function rewriteSrcset(baseFilePath: string, srcset: string, files: ProjectFiles): string {
  return srcset
    .split(",")
    .map((candidate) => {
      const trimmed = candidate.trim();
      if (!trimmed) return candidate;
      const parts = trimmed.split(/\s+/);
      const ref = parts[0];
      if (!ref || !isLocalRef(ref)) return candidate;
      const resolved = resolveLocalFilePath(baseFilePath, ref, files);
      if (!resolved) return candidate;
      const asset = files[resolved];
      if (typeof asset !== "string") return candidate;
      const uri = toDataUri(resolved, asset);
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
 * Compiles virtual project files into a single self-contained HTML string for the specified entry page.
 * Supports multi-page relative paths, local CSS @import, local ES module imports via data URIs,
 * and when `includeBridge` is true, injects the storage shim, multi-page link interceptor, and error/console bridge.
 */
export function buildPreviewHtml(
  files: ProjectFiles,
  includeBridge = true,
  entryPath = "index.html",
  initialHash = "",
): string {
  const htmlPages = listHtmlPages(files);
  const resolvedEntry =
    typeof files[entryPath] === "string" && files[entryPath].trim().length > 0
      ? entryPath
      : "index.html";

  let html = files[resolvedEntry] ?? "";
  if (!html.trim()) {
    return "";
  }

  const cssVisited = new Set<string>();
  const moduleCache = new Map<string, string>();

  // Inline local <link rel="stylesheet" href="..."> and icon links regardless of attribute order
  html = html.replace(/<link\b([^>]*?)\/?>/gi, (match, attrs: string) => {
    const rel = getAttr(attrs, "rel") ?? "";
    const href = getAttr(attrs, "href");
    if (!href || !isLocalRef(href)) return match;
    const resolved = resolveLocalFilePath(resolvedEntry, href, files);
    if (!resolved) return match;
    const content = files[resolved];
    if (typeof content !== "string") return match;

    if (/\bstylesheet\b/i.test(rel)) {
      cssVisited.add(resolved);
      const compiledCss = processCssWithImports(content, resolved, files, cssVisited);
      return `<style data-openmi-file="${resolved}">\n${compiledCss}\n</style>`;
    }
    if (/\bicon\b/i.test(rel)) {
      const uri = toDataUri(resolved, content);
      if (uri) {
        return replaceAttr(match, "href", uri);
      }
    }
    return match;
  });

  // Inline local <script ... src="..."></script> and rewrite local ES module imports inside module scripts
  html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (match, attrs: string, inlineBody: string) => {
    const src = getAttr(attrs, "src");
    const isModule = /\btype\s*=\s*["']module["']/i.test(attrs);

    if (src) {
      if (!isLocalRef(src) || inlineBody.trim().length > 0) return match;
      const resolved = resolveLocalFilePath(resolvedEntry, src, files, isModule);
      if (!resolved) return match;
      const js = files[resolved];
      if (typeof js !== "string") return match;

      const processedJs = isModule
        ? rewriteModuleImportsToDataUris(js, resolved, files, new Set([resolved]), moduleCache)
        : js;
      const typeAttr = isModule ? ' type="module"' : "";
      const safeJs = processedJs.replace(/<\/script>/gi, "<\\/script>");
      return `<script${typeAttr} data-openmi-file="${resolved}">\n${safeJs}\n</script>`;
    }

    if (isModule && inlineBody.trim().length > 0) {
      const processedInline = rewriteModuleImportsToDataUris(
        inlineBody,
        resolvedEntry,
        files,
        new Set([resolvedEntry]),
        moduleCache,
      );
      if (processedInline !== inlineBody) {
        return `<script${attrs}>${processedInline.replace(/<\/script>/gi, "<\\/script>")}</script>`;
      }
    }

    return match;
  });

  // Inline local asset references in <img src|srcset> and <source src|srcset>
  html = html.replace(/<(img|source)\b([^>]*?)>/gi, (match, _tag: string, attrs: string) => {
    let next = match;
    const src = getAttr(attrs, "src");
    if (src && isLocalRef(src)) {
      const resolved = resolveLocalFilePath(resolvedEntry, src, files);
      if (resolved) {
        const asset = files[resolved];
        if (typeof asset === "string") {
          const uri = toDataUri(resolved, asset);
          if (uri) next = replaceAttr(next, "src", uri);
        }
      }
    }
    const srcset = getAttr(attrs, "srcset");
    if (srcset) {
      const updated = rewriteSrcset(resolvedEntry, srcset, files);
      if (updated !== srcset) {
        next = replaceAttr(next, "srcset", updated);
      }
    }
    return next;
  });

  // Rewrite CSS @import and url(...) inside inline <style> tags
  html = html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, open: string, css: string, close: string) => {
    return `${open}${processCssWithImports(css, resolvedEntry, files, cssVisited)}${close}`;
  });

  if (!includeBridge) return html;

  const bridgeScript = buildBridgeScript(resolvedEntry, htmlPages, initialHash);
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (m) => `${m}\n${bridgeScript}`);
  }
  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(/<html\b[^>]*>/i, (m) => `${m}\n<head>${bridgeScript}</head>`);
  }
  if (/^\uFEFF?\s*<!doctype\b[^>]*>/i.test(html)) {
    return html.replace(/^\uFEFF?\s*<!doctype\b[^>]*>/i, (m) => `${m}\n${bridgeScript}`);
  }
  return `${bridgeScript}\n${html}`;
}
