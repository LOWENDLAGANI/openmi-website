// Vercel Edge Routing Middleware for wildcard subdomains: <slug>.openmi.space
// Routes published user apps from Supabase Storage (`published-sites/<slug>/index.html`),
// enforces takedown flags (`is_flagged`), injects the shadow-DOM viral "Remix" badge,
// increments site view counts, and applies strict security & caching headers.

const DEFAULT_SUPABASE_URL = "https://umjlmqeghfrfpduhkits.supabase.co";
const DEFAULT_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_5VfWWlMRio4X-dCfq8IZnw_oYPbh6db";

const LEGACY_ROOT_DOMAIN = "openmi.space";
const RESERVED_HOSTS = new Set(["www", "api", "app", "admin", "auth", "build", "mail", "status"]);
const STATIC_ASSET_EXT_RE =
  /\.(?:ico|png|jpe?g|gif|webp|avif|svg|css|js|mjs|map|txt|xml|json|woff2?|ttf|eot|pdf|mp4|webm)$/i;
const BOT_UA_RE =
  /bot|crawler|spider|slurp|bingpreview|facebookexternalhit|twitterbot|linkedinbot|whatsapp|telegrambot|discordbot|slackbot|applebot|yandex|duckduckbot|baidu|semrush|ahrefs|mj12bot|dotbot|petalbot|bytespider|gptbot|claudebot|anthropic|headlesschrome|phantomjs|puppeteer|playwright|lighthouse|pingdom|uptimerobot|statuscake|datadog|newrelic|curl|wget|python-requests|go-http-client|httpie|postman|insomnia|axios|node-fetch|undici/i;

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

function getEnv(name: string): string {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return (env?.[name] ?? "").trim();
}

/**
 * Dedicated registrable domain for user-published apps (e.g. "openmi.app").
 * Isolates user-site cookies from www.openmi.space once DNS is attached and
 * USER_SITES_DOMAIN is set in Vercel / Supabase environment variables.
 */
export function getUserSitesDomain(): string {
  const configured = getEnv("USER_SITES_DOMAIN").toLowerCase().replace(/^\.+|\.+$/g, "");
  return configured || LEGACY_ROOT_DOMAIN;
}

function getSupabaseUrl(): string {
  return (getEnv("SUPABASE_URL") || DEFAULT_SUPABASE_URL).replace(/\/+$/, "");
}

function getSupabasePublishableKey(): string {
  return getEnv("SUPABASE_PUBLISHABLE_KEY") || DEFAULT_SUPABASE_PUBLISHABLE_KEY;
}

function escapeHtmlText(str: string): string {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  opts?: { maxAttempts?: number; timeoutMs?: number; retryDelayMs?: number },
): Promise<Response> {
  const maxAttempts = Math.max(1, opts?.maxAttempts ?? 2);
  const timeoutMs = Math.max(200, opts?.timeoutMs ?? 4000);
  const retryDelayMs = Math.max(0, opts?.retryDelayMs ?? 120);

  let lastError: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(url, {
        ...init,
        signal: controller.signal,
      });
      const shouldRetryStatus = resp.status >= 500 || resp.status === 429 || resp.status === 408;
      if (!shouldRetryStatus || attempt === maxAttempts) {
        return resp;
      }
      // Drain body best-effort before retrying
      try {
        await resp.body?.cancel();
      } catch {
        // ignore
      }
    } catch (err) {
      lastError = err;
      if (attempt === maxAttempts) {
        throw err;
      }
    } finally {
      clearTimeout(timer);
    }

    if (retryDelayMs > 0) {
      await sleep(retryDelayMs * attempt);
    }
  }

  throw lastError instanceof Error ? lastError : new Error("Upstream fetch failed");
}

function extractSubdomainForDomain(host: string, rootDomain: string): string | null {
  if (!host.endsWith(`.${rootDomain}`)) return null;
  const sub = host.slice(0, -(rootDomain.length + 1));
  if (!sub || sub.includes(".") || RESERVED_HOSTS.has(sub)) return null;
  if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(sub)) return null;
  return sub;
}

export function extractWildcardSlug(hostHeader: string, url: URL): string | null {
  const host = hostHeader.toLowerCase().split(":")[0].trim();
  const userSitesDomain = getUserSitesDomain();

  // Production wildcard host: <slug>.<USER_SITES_DOMAIN> (e.g. openmi.app)
  const primarySub = extractSubdomainForDomain(host, userSitesDomain);
  if (primarySub) return primarySub;

  // Legacy wildcard host: <slug>.openmi.space
  if (userSitesDomain !== LEGACY_ROOT_DOMAIN) {
    const legacySub = extractSubdomainForDomain(host, LEGACY_ROOT_DOMAIN);
    if (legacySub) return legacySub;
  }

  // Optional local/preview testing hook: ?__openmi_slug=my-app on localhost or *.vercel.app
  if (host === "localhost" || host === "127.0.0.1" || host.endsWith(".vercel.app")) {
    const previewSlug = (url.searchParams.get("__openmi_slug") ?? "").trim().toLowerCase();
    if (previewSlug && /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(previewSlug)) {
      return previewSlug;
    }
  }

  return null;
}

function buildRemixBadgeSnippet(slug: string, remixEnabled: boolean): string {
  const remixUrl = `https://www.openmi.space/build?remix=${encodeURIComponent(slug)}`;
  const homeUrl = "https://www.openmi.space/build";
  const ctaHtml = remixEnabled
    ? `<a class="btn remix" href="${remixUrl}" target="_blank" rel="noopener noreferrer">Remix</a>`
    : "";

  // Uses closed Shadow DOM so user app CSS cannot distort or spoof the Openmi badge.
  return `
<div id="openmi-remix-host" style="position:fixed;right:14px;bottom:14px;z-index:2147483647;"></div>
<script>(function(){try{var h=document.getElementById("openmi-remix-host");if(!h||!h.attachShadow)return;var s=h.attachShadow({mode:"closed"});s.innerHTML='<style>:host{all:initial}.pill{display:inline-flex;align-items:center;gap:8px;padding:6px 10px 6px 12px;border-radius:999px;background:rgba(20,20,23,.92);color:#faf9f5;font:500 12px/1 Inter,-apple-system,BlinkMacSystemFont,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.22);border:1px solid rgba(255,255,255,.12);backdrop-filter:blur(10px)}.dot{width:8px;height:8px;border-radius:50%;background:#C6FF4D;display:inline-block}.brand{color:#faf9f5;text-decoration:none;display:inline-flex;align-items:center;gap:6px}.brand:hover{opacity:.9}.btn{display:inline-flex;align-items:center;padding:4px 10px;border-radius:999px;background:#FFB5D8;color:#141417;font-weight:600;text-decoration:none;transition:transform .12s ease}.btn:hover{transform:translateY(-1px);background:#ff9ec9}</style><div class="pill"><a class="brand" href="${homeUrl}" target="_blank" rel="noopener noreferrer"><span class="dot"></span><span>Built with Openmi</span></a>${ctaHtml}</div>';}catch(_){}})();</script>`;
}

export function injectRemixBadge(html: string, slug: string, remixEnabled: boolean): string {
  const snippet = buildRemixBadgeSnippet(slug, remixEnabled);
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, () => `${snippet}\n</body>`);
  }
  return `${html}\n${snippet}`;
}

function renderNotFoundPage(slug: string, reason?: string, statusCode = 404): Response {
  const safeSlug = escapeHtmlText(slug);
  const safeReason = reason ? escapeHtmlText(reason) : "";
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeSlug}.openmi.space — ${safeReason ? "Site Unavailable" : "Not Found"}</title>
  <style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#FAF9F5;color:#141417;font-family:Inter,-apple-system,sans-serif;padding:24px}
    .card{max-width:440px;background:#fff;border:1px solid #e5e5e7;border-radius:20px;padding:32px;text-align:center;box-shadow:0 12px 32px rgba(20,20,23,.06)}
    .pill{display:inline-block;padding:4px 10px;border-radius:999px;background:#fff0f7;color:#9d174d;font-size:12px;font-weight:600;margin-bottom:14px}
    h1{margin:0 0 10px;font-size:22px;letter-spacing:-.02em}
    p{margin:0 0 22px;color:#4a4a52;font-size:14px;line-height:1.55}
    a{display:inline-block;padding:10px 18px;border-radius:999px;background:#141417;color:#fff;text-decoration:none;font-size:14px;font-weight:500}
    a:hover{background:#2c2c34}
  </style>
</head>
<body>
  <div class="card">
    <span class="pill">${safeSlug}.openmi.space</span>
    <h1>${safeReason ? "Site Unavailable" : "This subdomain is available"}</h1>
    <p>${safeReason || "No live Openmi app is published at this address yet. Prompt and publish your own in seconds."}</p>
    <a href="https://www.openmi.space/build">Build on Openmi</a>
  </div>
</body>
</html>`;
  return new Response(html, {
    status: statusCode,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, s-maxage=30",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function renderTemporaryErrorPage(slug: string): Response {
  const safeSlug = escapeHtmlText(slug);
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeSlug}.openmi.space — Temporarily Unavailable</title>
  <style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#FAF9F5;color:#141417;font-family:Inter,-apple-system,sans-serif;padding:24px}
    .card{max-width:440px;background:#fff;border:1px solid #e5e5e7;border-radius:20px;padding:32px;text-align:center;box-shadow:0 12px 32px rgba(20,20,23,.06)}
    .pill{display:inline-block;padding:4px 10px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:12px;font-weight:600;margin-bottom:14px}
    h1{margin:0 0 10px;font-size:22px;letter-spacing:-.02em}
    p{margin:0 0 22px;color:#4a4a52;font-size:14px;line-height:1.55}
    button{display:inline-block;padding:10px 18px;border:none;border-radius:999px;background:#141417;color:#fff;font-size:14px;font-weight:500;cursor:pointer}
    button:hover{background:#2c2c34}
  </style>
</head>
<body>
  <div class="card">
    <span class="pill">${safeSlug}.openmi.space</span>
    <h1>Temporarily unavailable</h1>
    <p>We hit a brief upstream hiccup while loading this Openmi app. Please refresh the page in a few seconds.</p>
    <button type="button" onclick="location.reload()">Refresh page</button>
  </div>
</body>
</html>`;
  return new Response(html, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Retry-After": "5",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export interface RoutingSiteRecord {
  slug: string;
  storage_path: string | null;
  is_published: boolean;
  is_flagged: boolean;
  remix_enabled: boolean;
}

export type RoutingLookupResult =
  | { kind: "found"; site: RoutingSiteRecord }
  | { kind: "not_found" }
  | { kind: "error"; status?: number; message: string };

export async function fetchRoutingSite(slug: string, retryDelayMs = 120): Promise<RoutingLookupResult> {
  const supabaseUrl = getSupabaseUrl();
  const publishableKey = getSupabasePublishableKey();
  const rpcUrl = `${supabaseUrl}/rest/v1/rpc/get_published_site_for_routing`;

  try {
    let rpcResp = await fetchWithRetry(
      rpcUrl,
      {
        method: "POST",
        headers: {
          apikey: publishableKey,
          Authorization: `Bearer ${publishableKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ target_slug: slug }),
      },
      { maxAttempts: 2, timeoutMs: 4000, retryDelayMs },
    );

    if (!rpcResp.ok) {
      return {
        kind: "error",
        status: rpcResp.status,
        message: `Routing RPC failed (HTTP ${rpcResp.status})`,
      };
    }

    let rows = (await rpcResp.json().catch(() => null)) as RoutingSiteRecord[] | null;
    if (!Array.isArray(rows)) {
      if (retryDelayMs > 0) await sleep(retryDelayMs);
      rpcResp = await fetchWithRetry(
        rpcUrl,
        {
          method: "POST",
          headers: {
            apikey: publishableKey,
            Authorization: `Bearer ${publishableKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ target_slug: slug }),
        },
        { maxAttempts: 1, timeoutMs: 4000, retryDelayMs },
      );
      if (!rpcResp.ok) {
        return {
          kind: "error",
          status: rpcResp.status,
          message: `Routing RPC failed (HTTP ${rpcResp.status})`,
        };
      }
      rows = (await rpcResp.json().catch(() => null)) as RoutingSiteRecord[] | null;
      if (!Array.isArray(rows)) {
        return {
          kind: "error",
          status: rpcResp.status,
          message: "Malformed routing RPC response",
        };
      }
    }

    if (rows.length === 0) {
      return { kind: "not_found" };
    }

    return { kind: "found", site: rows[0] };
  } catch (err) {
    return {
      kind: "error",
      message: err instanceof Error ? err.message : "Routing lookup failed",
    };
  }
}

export function isLikelyBotOrPrefetch(request: Request, url: URL): boolean {
  const purposeHeaders = [
    request.headers.get("purpose"),
    request.headers.get("sec-purpose"),
    request.headers.get("x-purpose"),
    request.headers.get("x-moz"),
  ];
  for (const h of purposeHeaders) {
    if (h && /prefetch|preview|prerender/i.test(h)) {
      return true;
    }
  }

  const secFetchDest = (request.headers.get("sec-fetch-dest") ?? "").trim().toLowerCase();
  if (secFetchDest && secFetchDest !== "document") {
    return true;
  }

  if (STATIC_ASSET_EXT_RE.test(url.pathname)) {
    return true;
  }

  const ua = (request.headers.get("user-agent") ?? "").trim();
  if (!ua) {
    return true;
  }
  if (BOT_UA_RE.test(ua)) {
    return true;
  }

  return false;
}

function getEdgeClientIp(request: Request): string {
  const vercelXff = request.headers.get("x-vercel-forwarded-for");
  if (vercelXff) {
    const hops = vercelXff.split(",").map((s) => s.trim()).filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const xff = request.headers.get("x-forwarded-for");
  if (xff) {
    const hops = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }
  return "unknown";
}

async function shouldCountViewFromIp(slug: string, clientIp: string): Promise<boolean> {
  const upstashUrl = getEnv("UPSTASH_REDIS_REST_URL").replace(/\/+$/, "");
  const upstashToken = getEnv("UPSTASH_REDIS_REST_TOKEN");
  if (!upstashUrl || !upstashToken) {
    return true;
  }

  try {
    const resp = await fetch(upstashUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${upstashToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(["SET", `openmi:view:${slug}:${clientIp}`, "1", "EX", 60, "NX"]),
    });
    if (!resp.ok) return true;
    const json = (await resp.json().catch(() => null)) as { result?: unknown; error?: string } | null;
    if (!json || json.error) return true;
    return json.result !== null;
  } catch {
    return true;
  }
}

async function recordSiteView(slug: string, request: Request): Promise<void> {
  const serviceRoleKey = getEnv("SUPABASE_SERVICE_ROLE_KEY");
  const edgeViewSecret = getEnv("OPENMI_EDGE_VIEW_SECRET");
  if (!serviceRoleKey && !edgeViewSecret) {
    return;
  }

  const clientIp = getEdgeClientIp(request);
  const shouldCount = await shouldCountViewFromIp(slug, clientIp);
  if (!shouldCount) {
    return;
  }

  const supabaseUrl = getSupabaseUrl();

  if (serviceRoleKey) {
    await fetch(`${supabaseUrl}/rest/v1/rpc/increment_site_views`, {
      method: "POST",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ target_slug: slug }),
    }).catch(() => null);
    return;
  }

  await fetch(`${supabaseUrl}/functions/v1/builder-publish?action=track-view`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-openmi-view-secret": edgeViewSecret,
    },
    body: JSON.stringify({ slug }),
  }).catch(() => null);
}

const ASSET_MIME_BY_EXT: Record<string, string> = {
  js: "application/javascript; charset=utf-8",
  mjs: "application/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml; charset=utf-8",
};

export interface PublishedStorageResolution {
  candidates: string[];
  isStaticAsset: boolean;
  contentType: string;
}

export function resolvePublishedStorageCandidates(
  storagePath: string,
  pathname: string,
): PublishedStorageResolution {
  const normalizedStorage = String(storagePath ?? "").trim().replace(/^\/+/, "");
  const parts = normalizedStorage.split("/").filter(Boolean);
  const slugPrefix = parts.length > 1 ? parts.slice(0, -1).join("/") : (parts[0] ?? "");

  let decodedPath = pathname || "/";
  try {
    decodedPath = decodeURIComponent(decodedPath);
  } catch {
    // keep raw pathname if malformed percent-encoding
  }

  if (
    !slugPrefix ||
    decodedPath.includes("\0") ||
    decodedPath.includes("\\") ||
    decodedPath.split("/").some((seg) => seg === "..")
  ) {
    return { candidates: [], isStaticAsset: false, contentType: "text/html; charset=utf-8" };
  }

  const cleanPath = decodedPath.replace(/^\/+/, "").replace(/\/{2,}/g, "/");
  if (!cleanPath || cleanPath.toLowerCase() === "index.html") {
    return {
      candidates: [normalizedStorage],
      isStaticAsset: false,
      contentType: "text/html; charset=utf-8",
    };
  }

  const extMatch = /\.([a-z0-9]+)$/i.exec(cleanPath);
  const ext = extMatch ? extMatch[1].toLowerCase() : "";

  if (ext === "html" || ext === "htm") {
    return {
      candidates: Array.from(new Set([`${slugPrefix}/${cleanPath}`, normalizedStorage])),
      isStaticAsset: false,
      contentType: "text/html; charset=utf-8",
    };
  }

  if (ext && ASSET_MIME_BY_EXT[ext]) {
    return {
      candidates: [`${slugPrefix}/${cleanPath}`],
      isStaticAsset: true,
      contentType: ASSET_MIME_BY_EXT[ext],
    };
  }

  if (STATIC_ASSET_EXT_RE.test(`/${cleanPath}`)) {
    return {
      candidates: [`${slugPrefix}/${cleanPath}`],
      isStaticAsset: true,
      contentType: "application/octet-stream",
    };
  }

  if (decodedPath.endsWith("/")) {
    const trimmed = cleanPath.replace(/\/+$/, "");
    return {
      candidates: Array.from(new Set([`${slugPrefix}/${trimmed}/index.html`, normalizedStorage])),
      isStaticAsset: false,
      contentType: "text/html; charset=utf-8",
    };
  }

  return {
    candidates: Array.from(
      new Set([
        `${slugPrefix}/${cleanPath}.html`,
        `${slugPrefix}/${cleanPath}/index.html`,
        normalizedStorage,
      ]),
    ),
    isStaticAsset: false,
    contentType: "text/html; charset=utf-8",
  };
}

export default async function middleware(
  request: Request,
  context?: { waitUntil?: (p: Promise<unknown>) => void },
): Promise<Response | undefined> {
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  const slug = extractWildcardSlug(host, url);

  // Not a wildcard user subdomain — let Vercel serve normal openmi-website routes
  if (!slug) {
    return undefined;
  }

  // If a dedicated user-sites domain (e.g. openmi.app) is configured, redirect legacy
  // <slug>.openmi.space traffic so user apps never execute on the www.openmi.space eTLD+1.
  const userSitesDomain = getUserSitesDomain();
  const cleanHost = host.toLowerCase().split(":")[0].trim();
  if (userSitesDomain !== LEGACY_ROOT_DOMAIN && cleanHost.endsWith(`.${LEGACY_ROOT_DOMAIN}`)) {
    const target = new URL(url.pathname + url.search, `https://${slug}.${userSitesDomain}`);
    return new Response(null, {
      status: 308,
      headers: {
        Location: target.toString(),
        "Cache-Control": "public, max-age=300",
      },
    });
  }

  try {
    // 1. Check routing metadata (including flagged takedowns) without exposing source files
    const lookup = await fetchRoutingSite(slug);
    if (lookup.kind === "error") {
      return renderTemporaryErrorPage(slug);
    }
    if (lookup.kind === "not_found") {
      return renderNotFoundPage(slug);
    }

    const site = lookup.site;
    if (site.is_flagged) {
      return renderNotFoundPage(
        slug,
        "This published site was removed for violating Openmi safety policies.",
        451,
      );
    }
    if (!site.is_published || !site.storage_path) {
      return renderNotFoundPage(slug);
    }

    // 2. Resolve storage path candidate(s) for multi-page HTML & static JS/JSON/CSS assets
    const resolved = resolvePublishedStorageCandidates(site.storage_path, url.pathname);
    if (resolved.candidates.length === 0) {
      return resolved.isStaticAsset
        ? new Response("Not Found", { status: 404 })
        : renderNotFoundPage(slug);
    }

    let matchedResp: Response | null = null;
    for (const candidatePath of resolved.candidates) {
      const storageUrl = `${getSupabaseUrl()}/storage/v1/object/public/published-sites/${candidatePath}`;
      const resp = await fetchWithRetry(storageUrl, {}, { maxAttempts: 2, timeoutMs: 4000, retryDelayMs: 120 });
      if (resp.ok) {
        matchedResp = resp;
        break;
      }
      try {
        await resp.body?.cancel();
      } catch {
        // ignore
      }
      if (resp.status !== 404 && resp.status !== 400) {
        return renderTemporaryErrorPage(slug);
      }
    }

    if (!matchedResp) {
      return resolved.isStaticAsset
        ? new Response("Not Found", {
            status: 404,
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "X-Content-Type-Options": "nosniff",
            },
          })
        : renderNotFoundPage(slug);
    }

    if (resolved.isStaticAsset) {
      const assetBody = await matchedResp.arrayBuffer();
      return new Response(assetBody, {
        status: 200,
        headers: {
          "Content-Type": resolved.contentType,
          "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
        },
      });
    }

    const rawHtml = await matchedResp.text();
    const finalHtml = injectRemixBadge(rawHtml, site.slug, site.remix_enabled !== false);

    // 3. Fire-and-forget view count increment for non-bot document GET requests
    if (request.method === "GET" && !isLikelyBotOrPrefetch(request, url)) {
      const viewPromise = recordSiteView(site.slug, request).catch(() => null);
      if (context?.waitUntil) {
        context.waitUntil(viewPromise);
      } else {
        void viewPromise;
      }
    }

    return new Response(finalHtml, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "SAMEORIGIN",
        "Origin-Agent-Cluster": "?1",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
        "Content-Security-Policy":
          "default-src 'self' https: data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://esm.sh https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net https://unpkg.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' https: data: blob:; connect-src 'self' https://*.supabase.co wss://*.supabase.co https:;",
      },
    });
  } catch {
    return renderTemporaryErrorPage(slug);
  }
}
