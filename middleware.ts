// Vercel Edge Routing Middleware for wildcard subdomains: <slug>.openmi.space
// Routes published user apps from Supabase Storage (`published-sites/<slug>/index.html`),
// enforces takedown flags (`is_flagged`), injects the shadow-DOM viral "Remix" badge,
// increments site view counts, and applies strict security & caching headers.

const SUPABASE_URL =
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
    ?.SUPABASE_URL ?? "https://umjlmqeghfrfpduhkits.supabase.co";
const SUPABASE_PUBLISHABLE_KEY =
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
    ?.SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_5VfWWlMRio4X-dCfq8IZnw_oYPbh6db";

const ROOT_DOMAIN = "openmi.space";
const RESERVED_HOSTS = new Set(["www", "api", "app", "admin", "auth", "build", "mail", "status"]);

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

function escapeHtmlText(str: string): string {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function extractWildcardSlug(hostHeader: string, url: URL): string | null {
  const host = hostHeader.toLowerCase().split(":")[0].trim();

  // Production wildcard host: <slug>.openmi.space
  if (host.endsWith(`.${ROOT_DOMAIN}`)) {
    const sub = host.slice(0, -(ROOT_DOMAIN.length + 1));
    if (!sub || sub.includes(".") || RESERVED_HOSTS.has(sub)) return null;
    if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(sub)) return null;
    return sub;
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
    return html.replace(/<\/body>/i, `${snippet}\n</body>`);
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

interface RoutingSiteRecord {
  slug: string;
  storage_path: string;
  is_published: boolean;
  is_flagged: boolean;
  remix_enabled: boolean;
}

async function fetchRoutingSite(slug: string): Promise<RoutingSiteRecord | null> {
  const rpcResp = await fetch(`${SUPABASE_URL}/rest/v1/rpc/get_published_site_for_routing`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ target_slug: slug }),
  });

  if (rpcResp.ok) {
    const rows = (await rpcResp.json().catch(() => null)) as RoutingSiteRecord[] | null;
    return Array.isArray(rows) ? (rows[0] ?? null) : null;
  }

  // Graceful fallback if the routing RPC migration has not yet been applied
  if (rpcResp.status === 404) {
    const fallbackResp = await fetch(
      `${SUPABASE_URL}/rest/v1/published_sites?slug=eq.${encodeURIComponent(slug)}&select=slug,storage_path,is_published,is_flagged,remix_enabled&limit=1`,
      {
        headers: {
          apikey: SUPABASE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
        },
      },
    );
    if (!fallbackResp.ok) return null;
    const rows = (await fallbackResp.json().catch(() => null)) as RoutingSiteRecord[] | null;
    return Array.isArray(rows) ? (rows[0] ?? null) : null;
  }

  return null;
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

  try {
    // 1. Check routing metadata (including flagged takedowns) without exposing source files
    const site = await fetchRoutingSite(slug);
    if (!site) {
      return renderNotFoundPage(slug);
    }
    if (site.is_flagged) {
      return renderNotFoundPage(
        slug,
        "This published site was removed for violating Openmi safety policies.",
        451,
      );
    }
    if (!site.is_published) {
      return renderNotFoundPage(slug);
    }

    // 2. Fetch pre-bundled HTML from public Storage bucket
    const storageUrl = `${SUPABASE_URL}/storage/v1/object/public/published-sites/${site.storage_path}`;
    const bundleResp = await fetch(storageUrl);
    if (!bundleResp.ok) {
      return renderNotFoundPage(slug);
    }

    const rawHtml = await bundleResp.text();
    const finalHtml = injectRemixBadge(rawHtml, site.slug, site.remix_enabled !== false);

    // 3. Fire-and-forget view count increment for GET requests
    if (request.method === "GET") {
      const viewPromise = fetch(`${SUPABASE_URL}/rest/v1/rpc/increment_site_views`, {
        method: "POST",
        headers: {
          apikey: SUPABASE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ target_slug: site.slug }),
      }).catch(() => null);
      context?.waitUntil?.(viewPromise);
    }

    return new Response(finalHtml, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "SAMEORIGIN",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
        "Content-Security-Policy":
          "default-src 'self' https: data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://esm.sh https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net https://unpkg.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' https: data: blob:; connect-src 'self' https://*.supabase.co wss://*.supabase.co https:;",
      },
    });
  } catch {
    return renderNotFoundPage(slug);
  }
}
