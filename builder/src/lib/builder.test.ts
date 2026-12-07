import { afterEach, describe, expect, it, vi } from "vitest";
import { lintSqlMigration, MAX_SQL_BYTES, validateSlug } from "./sqlLinter";
import { buildPreviewHtml, PREVIEW_BRIDGE_SOURCE } from "./previewBridge";
import { extractApiError } from "./builderApi";
import { DEFAULT_TURNSTILE_SITE_KEY, resolveTurnstileSiteKey } from "./turnstile";
import {
  clearBuilderLocalCache,
  LEGACY_LOCAL_MESSAGES_PREFIX,
  LEGACY_LOCAL_PROJECTS_KEY,
  LOCAL_MESSAGES_KEY_PREFIX,
  LOCAL_PROJECTS_KEY_PREFIX,
  readLocalMessages,
  readLocalProjects,
  writeLocalMessages,
  writeLocalProjects,
} from "./localCache";
import type { BuilderProject } from "./types";
import { checkBundledHtmlSize, MAX_BUNDLE_BYTES } from "../../../supabase/functions/_shared/security";
import middleware, {
  extractWildcardSlug,
  injectRemixBadge,
  isLikelyBotOrPrefetch,
} from "../../../middleware";

describe("Openmi Builder slug validation", () => {
  it("accepts valid subdomain slugs", () => {
    expect(validateSlug("my-cool-app")).toEqual({ ok: true, slug: "my-cool-app" });
    expect(validateSlug("  App_123 ")).toEqual({ ok: true, slug: "app-123" });
  });

  it("blocks reserved Openmi subdomains", () => {
    for (const reserved of ["www", "admin", "api", "auth", "pay", "supabase", "openmi"]) {
      const res = validateSlug(reserved);
      expect(res.ok).toBe(false);
    }
  });

  it("rejects too-short slugs", () => {
    expect(validateSlug("ab").ok).toBe(false);
  });
});

describe("SQL & RLS migration safety linter", () => {
  it("passes safe DDL with RLS, policy, auth.users FK, and ON UPDATE CASCADE", () => {
    const sql = `
      CREATE TABLE IF NOT EXISTS public.notes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE ON UPDATE CASCADE,
        body text NOT NULL
      );
      ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "notes_owner_select" ON public.notes
        FOR SELECT TO authenticated
        USING (auth.uid() = user_id);
      CREATE POLICY "notes_owner_update" ON public.notes
        FOR UPDATE TO authenticated
        USING (auth.uid() = user_id)
        WITH CHECK (auth.uid() = user_id);
    `;
    const res = lintSqlMigration(sql);
    expect(res.ok).toBe(true);
    expect(res.blockedReasons).toEqual([]);
    expect(res.warnings).toEqual([]);
    expect(res.tablesCreated).toEqual(["notes"]);
  });

  it("blocks when a new table lacks RLS or policy", () => {
    const res = lintSqlMigration("CREATE TABLE public.todos (id int primary key);");
    expect(res.ok).toBe(false);
    expect(res.blockedReasons.length).toBe(2);
  });

  it("warns on overly permissive write policies", () => {
    const sql = `
      CREATE TABLE public.items (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "items_open" ON public.items FOR ALL USING (true) WITH CHECK (true);
    `;
    const res = lintSqlMigration(sql);
    expect(res.ok).toBe(true);
    expect(res.warnings.length).toBe(1);
  });

  it("blocks destructive, privilege, and comment-obfuscated SQL", () => {
    const blockedCases = [
      "DROP SCHEMA public CASCADE;",
      "DROP DATABASE postgres;",
      "ALTER ROLE postgres SUPERUSER;",
      "CREATE USER backdoor WITH PASSWORD 'pw';",
      "TRUNCATE public.notes;",
      "DROP TABLE public.notes;",
      "DELETE FROM public.notes;",
      "UPDATE public.notes SET body = 'x';",
      "GRANT ALL ON public.notes TO anon;",
      "REVOKE SELECT ON public.notes FROM authenticated;",
      "CREATE FUNCTION public.x() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1; $$;",
      "ALTER TABLE public.notes DISABLE ROW LEVEL SECURITY;",
      "DROP POLICY notes_owner ON public.notes;",
      "DROP/*bypass*/TABLE public.notes;",
      "-- leading comment\nDELETE FROM public.notes;",
      "INSERT INTO auth.users (id) VALUES (gen_random_uuid());",
    ];

    for (const sql of blockedCases) {
      expect(lintSqlMigration(sql).ok, `Expected blocked: ${sql}`).toBe(false);
    }

    const oversized = `SELECT '${"a".repeat(MAX_SQL_BYTES + 10)}';`;
    expect(lintSqlMigration(oversized).ok).toBe(false);
  });
});

describe("Preview bundler & self-healing bridge", () => {
  it("inlines CSS and JS and injects the storage shim and throttled error bridge", () => {
    const html = buildPreviewHtml(
      {
        "index.html": `<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body><script src="app.js"></script></body></html>`,
        "styles.css": "body { color: red; }",
        "app.js": "console.log('hi');",
      },
      true,
    );
    expect(html).toContain("body { color: red; }");
    expect(html).toContain("console.log('hi');");
    expect(html).toContain(PREVIEW_BRIDGE_SOURCE);
    expect(html).toContain("createMemoryStorage");
    expect(html).toContain("flushLogs");
  });

  it("inlines files starting with h, t, p and reversed HTML attributes", () => {
    const html = buildPreviewHtml(
      {
        "index.html": `<!doctype html><html><head><link href="theme.css" rel="stylesheet"></head><body><script src="helpers.js" defer></script><script type="module" src="player.js"></script></body></html>`,
        "theme.css": ".hero { color: pink; }",
        "helpers.js": "window.helperReady = true;",
        "player.js": "export const ready = true;",
      },
      false,
    );
    expect(html).toContain(".hero { color: pink; }");
    expect(html).toContain("window.helperReady = true;");
    expect(html).toContain("export const ready = true;");
  });

  it("inlines local SVG and PNG assets in img, srcset, link icon, and CSS url()", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"></svg>`;
    const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const html = buildPreviewHtml(
      {
        "index.html": `<!doctype html><html><head><link rel="icon" href="logo.svg"><link rel="stylesheet" href="theme.css"></head><body><img alt="logo.svg" src="./logo.svg" srcset="logo.svg 1x, thumb.png 2x"></body></html>`,
        "theme.css": `body { background-image: url("thumb.png"); }`,
        "logo.svg": svg,
        "thumb.png": pngBase64,
      },
      false,
    );
    expect(html).toContain('alt="logo.svg"');
    expect(html).toContain("data:image/svg+xml;charset=utf-8,");
    expect(html).toContain(`data:image/png;base64,${pngBase64}`);
    expect(html).not.toContain(`src="./logo.svg"`);
  });

  it("returns empty string when project files are empty (no placeholder HTML)", () => {
    expect(buildPreviewHtml({}, true)).toBe("");
    expect(buildPreviewHtml({ "index.html": "   " }, true)).toBe("");
  });

  it("preserves <!doctype> at index 0 when <head> is omitted and never injects inside <header>", () => {
    const htmlNoHead = buildPreviewHtml(
      { "index.html": "<!doctype html><html><body><h1>Hi</h1></body></html>" },
      true,
    );
    expect(htmlNoHead.startsWith("<!doctype html>")).toBe(true);
    expect(htmlNoHead.indexOf(PREVIEW_BRIDGE_SOURCE)).toBeLessThan(htmlNoHead.indexOf("<body>"));

    const htmlHeaderNoHtml = buildPreviewHtml(
      { "index.html": "<!DOCTYPE html><body><header>Top</header><script>a()</script></body>" },
      true,
    );
    expect(htmlHeaderNoHtml.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(htmlHeaderNoHtml).toContain("<header>Top</header>");
    expect(htmlHeaderNoHtml.indexOf(PREVIEW_BRIDGE_SOURCE)).toBeLessThan(
      htmlHeaderNoHtml.indexOf("<header>"),
    );

    const htmlBareDoctype = buildPreviewHtml(
      { "index.html": "<!doctype html>\n<h1>Bare</h1>" },
      true,
    );
    expect(htmlBareDoctype.startsWith("<!doctype html>")).toBe(true);
    expect(htmlBareDoctype).toContain(PREVIEW_BRIDGE_SOURCE);

    const htmlFragment = buildPreviewHtml({ "index.html": "<div>Fragment</div>" }, true);
    expect(htmlFragment).toContain(PREVIEW_BRIDGE_SOURCE);
    expect(htmlFragment).toContain("<div>Fragment</div>");
  });
});

describe("extractApiError", () => {
  it("extracts readable strings from nested error envelopes without [object Object]", () => {
    expect(extractApiError("Plain failure", "fallback")).toBe("Plain failure");
    expect(extractApiError({ message: "Top-level error" }, "fallback")).toBe("Top-level error");
    expect(
      extractApiError(
        { error: { message: "Invalid API key", suggested_fix: "Reconnect Supabase" } },
        "fallback",
      ),
    ).toBe("Invalid API key (Reconnect Supabase)");
    expect(extractApiError({ detail: "Missing header" }, "fallback")).toBe("Missing header");
    expect(extractApiError({ code: 502, reason: "bad_gateway" }, "fallback")).toContain("bad_gateway");
    expect(extractApiError({}, "fallback")).toBe("fallback");
    expect(extractApiError(null, "fallback")).toBe("fallback");
  });
});

const testEnv = (
  globalThis as unknown as { process: { env: Record<string, string | undefined> } }
).process.env;

describe("Wildcard Edge Middleware routing, resilience & view filtering", () => {
  const originalFetch = globalThis.fetch;
  const originalServiceKey = testEnv.SUPABASE_SERVICE_ROLE_KEY;
  const originalEdgeSecret = testEnv.OPENMI_EDGE_VIEW_SECRET;
  const originalUpstashUrl = testEnv.UPSTASH_REDIS_REST_URL;
  const originalUpstashToken = testEnv.UPSTASH_REDIS_REST_TOKEN;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalServiceKey === undefined) delete testEnv.SUPABASE_SERVICE_ROLE_KEY;
    else testEnv.SUPABASE_SERVICE_ROLE_KEY = originalServiceKey;
    if (originalEdgeSecret === undefined) delete testEnv.OPENMI_EDGE_VIEW_SECRET;
    else testEnv.OPENMI_EDGE_VIEW_SECRET = originalEdgeSecret;
    if (originalUpstashUrl === undefined) delete testEnv.UPSTASH_REDIS_REST_URL;
    else testEnv.UPSTASH_REDIS_REST_URL = originalUpstashUrl;
    if (originalUpstashToken === undefined) delete testEnv.UPSTASH_REDIS_REST_TOKEN;
    else testEnv.UPSTASH_REDIS_REST_TOKEN = originalUpstashToken;
    vi.restoreAllMocks();
  });

  it("extracts valid wildcard slug from *.openmi.space", () => {
    const url = new URL("https://my-app.openmi.space/");
    expect(extractWildcardSlug("my-app.openmi.space", url)).toBe("my-app");
  });

  it("ignores www.openmi.space and root openmi.space", () => {
    expect(extractWildcardSlug("www.openmi.space", new URL("https://www.openmi.space/"))).toBeNull();
    expect(extractWildcardSlug("openmi.space", new URL("https://openmi.space/"))).toBeNull();
  });

  it("supports ?__openmi_slug= on localhost for local testing", () => {
    const url = new URL("http://localhost:3000/?__openmi_slug=demo-site");
    expect(extractWildcardSlug("localhost:3000", url)).toBe("demo-site");
  });

  it("injects shadow-DOM Remix badge before </body>", () => {
    const out = injectRemixBadge("<html><body><h1>Hello</h1></body></html>", "demo-site", true);
    expect(out).toContain("openmi-remix-host");
    expect(out).toContain("https://www.openmi.space/build?remix=demo-site");
  });

  it("retries transient RPC 500s and serves the published app on recovery", async () => {
    let rpcCalls = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/rpc/get_published_site_for_routing")) {
        rpcCalls += 1;
        if (rpcCalls === 1) {
          return new Response("upstream error", { status: 500 });
        }
        return new Response(
          JSON.stringify([
            {
              slug: "demo-site",
              storage_path: "demo-site/index.html",
              is_published: true,
              is_flagged: false,
              remix_enabled: true,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/storage/v1/object/public/published-sites/demo-site/index.html")) {
        return new Response("<!doctype html><html><body><h1>Live App</h1></body></html>", {
          status: 200,
        });
      }
      return new Response("unexpected", { status: 404 });
    }) as typeof fetch;

    const req = new Request("https://demo-site.openmi.space/", {
      headers: { host: "demo-site.openmi.space", "user-agent": "Mozilla/5.0" },
    });
    const resp = await middleware(req);
    expect(resp?.status).toBe(200);
    expect(rpcCalls).toBe(2);
    const body = await resp?.text();
    expect(body).toContain("Live App");
    expect(body).toContain("openmi-remix-host");
  });

  it("returns 503 no-store (never 404) when routing RPC fails persistently", async () => {
    globalThis.fetch = vi.fn(async () => new Response("db down", { status: 500 })) as typeof fetch;

    const req = new Request("https://demo-site.openmi.space/", {
      headers: { host: "demo-site.openmi.space", "user-agent": "Mozilla/5.0" },
    });
    const resp = await middleware(req);
    expect(resp?.status).toBe(503);
    expect(resp?.headers.get("Cache-Control")).toBe("no-store");
  });

  it("returns 404 when routing RPC returns empty array", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } }),
    ) as typeof fetch;

    const req = new Request("https://missing-app.openmi.space/", {
      headers: { host: "missing-app.openmi.space", "user-agent": "Mozilla/5.0" },
    });
    const resp = await middleware(req);
    expect(resp?.status).toBe(404);
  });

  it("returns 451 for flagged sites with redacted storage_path without fetching storage", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/rpc/get_published_site_for_routing")) {
        return new Response(
          JSON.stringify([
            {
              slug: "bad-app",
              storage_path: null,
              is_published: false,
              is_flagged: true,
              remix_enabled: false,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Should not have fetched ${url}`);
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const req = new Request("https://bad-app.openmi.space/", {
      headers: { host: "bad-app.openmi.space", "user-agent": "Mozilla/5.0" },
    });
    const resp = await middleware(req);
    expect(resp?.status).toBe(451);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns 503 on storage 500 failure and 404 on storage 404", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/rpc/get_published_site_for_routing")) {
        return new Response(
          JSON.stringify([
            {
              slug: "demo-site",
              storage_path: "demo-site/index.html",
              is_published: true,
              is_flagged: false,
              remix_enabled: true,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("storage down", { status: 500 });
    }) as typeof fetch;

    const req503 = new Request("https://demo-site.openmi.space/", {
      headers: { host: "demo-site.openmi.space", "user-agent": "Mozilla/5.0" },
    });
    const resp503 = await middleware(req503);
    expect(resp503?.status).toBe(503);
    expect(resp503?.headers.get("Cache-Control")).toBe("no-store");

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/rpc/get_published_site_for_routing")) {
        return new Response(
          JSON.stringify([
            {
              slug: "demo-site",
              storage_path: "demo-site/index.html",
              is_published: true,
              is_flagged: false,
              remix_enabled: true,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("missing object", { status: 404 });
    }) as typeof fetch;

    const req404 = new Request("https://demo-site.openmi.space/", {
      headers: { host: "demo-site.openmi.space", "user-agent": "Mozilla/5.0" },
    });
    const resp404 = await middleware(req404);
    expect(resp404?.status).toBe(404);
  });

  it("authenticates view tracking, skips when unconfigured, and filters bots/prefetch/assets", async () => {
    delete testEnv.SUPABASE_SERVICE_ROLE_KEY;
    delete testEnv.OPENMI_EDGE_VIEW_SECRET;
    delete testEnv.UPSTASH_REDIS_REST_URL;
    delete testEnv.UPSTASH_REDIS_REST_TOKEN;

    const viewCalls: Array<{ url: string; authHeader: string | null }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/rpc/get_published_site_for_routing")) {
        return new Response(
          JSON.stringify([
            {
              slug: "demo-site",
              storage_path: "demo-site/index.html",
              is_published: true,
              is_flagged: false,
              remix_enabled: true,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/storage/v1/object/public/published-sites/")) {
        return new Response("<html><body>OK</body></html>", { status: 200 });
      }
      if (url.includes("/rpc/increment_site_views")) {
        const headers = new Headers(init?.headers);
        viewCalls.push({ url, authHeader: headers.get("Authorization") });
        return new Response("", { status: 204 });
      }
      return new Response("", { status: 404 });
    }) as typeof fetch;

    const waitPromises: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => waitPromises.push(p) };

    // 1. Without credentials configured, increment_site_views is never called
    await middleware(
      new Request("https://demo-site.openmi.space/", {
        headers: { host: "demo-site.openmi.space", "user-agent": "Mozilla/5.0" },
      }),
      ctx,
    );
    await Promise.all(waitPromises);
    expect(viewCalls.length).toBe(0);

    // 2. With SUPABASE_SERVICE_ROLE_KEY set, normal browser GET calls increment_site_views with service role
    testEnv.SUPABASE_SERVICE_ROLE_KEY = "test_service_role_secret";
    await middleware(
      new Request("https://demo-site.openmi.space/", {
        headers: { host: "demo-site.openmi.space", "user-agent": "Mozilla/5.0 Chrome/120.0" },
      }),
      ctx,
    );
    await Promise.all(waitPromises);
    expect(viewCalls.length).toBe(1);
    expect(viewCalls[0].authHeader).toBe("Bearer test_service_role_secret");

    // 3. Bots, CLI tools, prefetch requests, and static assets are filtered out
    const botRequests = [
      new Request("https://demo-site.openmi.space/", {
        headers: { host: "demo-site.openmi.space", "user-agent": "Googlebot/2.1" },
      }),
      new Request("https://demo-site.openmi.space/", {
        headers: { host: "demo-site.openmi.space", "user-agent": "curl/8.5.0" },
      }),
      new Request("https://demo-site.openmi.space/", {
        headers: {
          host: "demo-site.openmi.space",
          "user-agent": "Mozilla/5.0",
          "sec-purpose": "prefetch",
        },
      }),
      new Request("https://demo-site.openmi.space/icon.png", {
        headers: { host: "demo-site.openmi.space", "user-agent": "Mozilla/5.0" },
      }),
    ];

    for (const botReq of botRequests) {
      expect(isLikelyBotOrPrefetch(botReq, new URL(botReq.url))).toBe(true);
      await middleware(botReq, ctx);
    }
    await Promise.all(waitPromises);
    expect(viewCalls.length).toBe(1);
  });
});

function createInMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe("User-scoped localCache isolation", () => {
  it("isolates projects per user_id across v2 and legacy v1 caches and clears on sign-out", () => {
    const storage = createInMemoryStorage();
    const projA: BuilderProject = {
      id: "proj-a",
      user_id: "user-a",
      title: "User A Secret App",
      description: "",
      files: { "index.html": "<h1>A</h1>" },
      active_version_number: 1,
      is_fullstack: false,
      created_at: "2026-12-07T00:00:00Z",
      updated_at: "2026-12-07T00:00:00Z",
    };
    const projB: BuilderProject = {
      ...projA,
      id: "proj-b",
      user_id: "user-b",
      title: "User B App",
    };

    // Simulate legacy v1 cache containing mixed user projects + v2 scoped projects
    storage.setItem(LEGACY_LOCAL_PROJECTS_KEY, JSON.stringify([projA]));
    storage.setItem(`${LEGACY_LOCAL_MESSAGES_PREFIX}proj-a`, JSON.stringify([{ id: "m1", role: "user", content: "hi", timestamp: "2026-12-07T00:00:00Z" }]));
    writeLocalProjects("user-a", [projA], storage);
    writeLocalMessages("user-a", "proj-a", [{ id: "m2", role: "user", content: "scoped", timestamp: "2026-12-07T00:00:00Z" }], storage);
    storage.setItem("openmi_builder_theme", "oled");

    // User B cannot see User A's v1 or v2 projects
    expect(readLocalProjects("user-b", storage)).toEqual([]);
    // User A sees User A's project
    expect(readLocalProjects("user-a", storage).map((p) => p.id)).toEqual(["proj-a"]);
    expect(readLocalMessages("user-a", "proj-a", storage)[0]?.content).toBe("scoped");

    // Writing mixed projects only persists projects owned by user-b
    writeLocalProjects("user-b", [projA, projB], storage);
    expect(readLocalProjects("user-b", storage).map((p) => p.id)).toEqual(["proj-b"]);

    // Sign-out purge removes all v1 and v2 project/message keys while preserving theme preference
    clearBuilderLocalCache(storage);
    expect(storage.getItem(LEGACY_LOCAL_PROJECTS_KEY)).toBeNull();
    expect(storage.getItem(`${LEGACY_LOCAL_MESSAGES_PREFIX}proj-a`)).toBeNull();
    expect(storage.getItem(`${LOCAL_PROJECTS_KEY_PREFIX}user-a`)).toBeNull();
    expect(storage.getItem(`${LOCAL_PROJECTS_KEY_PREFIX}user-b`)).toBeNull();
    expect(storage.getItem(`${LOCAL_MESSAGES_KEY_PREFIX}user-a_proj-a`)).toBeNull();
    expect(storage.getItem("openmi_builder_theme")).toBe("oled");
  });
});

describe("Turnstile key resolution & compiled bundle size check", () => {
  it("resolves server-provided site key before default fallback", () => {
    expect(resolveTurnstileSiteKey("0xSERVER_KEY")).toBe("0xSERVER_KEY");
    expect(resolveTurnstileSiteKey("   ")).toBe(DEFAULT_TURNSTILE_SITE_KEY);
    expect(resolveTurnstileSiteKey(null)).toBe(DEFAULT_TURNSTILE_SITE_KEY);
  });

  it("rejects compiled HTML bundles exceeding 2 MB even if source files were smaller", () => {
    const okBundle = "<html><body>" + "x".repeat(1024) + "</body></html>";
    expect(checkBundledHtmlSize(okBundle).ok).toBe(true);

    const oversizedBundle = "<html><body>" + "x".repeat(MAX_BUNDLE_BYTES + 100) + "</body></html>";
    const res = checkBundledHtmlSize(oversizedBundle);
    expect(res.ok).toBe(false);
    expect(res.bytes).toBeGreaterThan(MAX_BUNDLE_BYTES);
    expect(res.error).toContain("exceeds");
  });
});
