import { afterEach, describe, expect, it, vi } from "vitest";
import { lintSqlMigration, MAX_SQL_BYTES, validateSlug } from "./sqlLinter";
import { buildPreviewHtml, listHtmlPages, PREVIEW_BRIDGE_SOURCE } from "./previewBridge";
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
import { isSafeOAuthRedirectUrl } from "../components/DatabaseDrawer";
import {
  checkBundledHtmlSize,
  MAX_BUNDLE_BYTES,
  MAX_FILE_COUNT,
  scanFilesForPublish,
} from "../../../supabase/functions/_shared/security";
import { parseCompletedBlocks } from "../../../supabase/functions/_shared/builder_protocol";
import {
  extractArray,
  normalizeSupabaseProjects,
  parseOAuthCallbackParams,
  pickSupabaseAnonKey,
  validateManualSupabaseCredentials,
} from "../../../supabase/functions/_shared/composio_helpers";
import middleware, {
  extractWildcardSlug,
  injectRemixBadge,
  isLikelyBotOrPrefetch,
  resolvePublishedStorageCandidates,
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

  it("injects shadow-DOM badge before </body>", () => {
    const out = injectRemixBadge("<html><body><h1>Hello</h1></body></html>", "demo-site", true);
    expect(out).toContain("openmi-remix-host");
    expect(out).toContain("https://www.openmi.space/");
    expect(out).not.toContain("/build");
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

describe("Multi-page 50-file limit & builder_protocol", () => {
  it("allows up to 50 files and rejects 51 files in scanFilesForPublish", () => {
    expect(MAX_FILE_COUNT).toBe(50);

    const files50: Record<string, string> = {
      "index.html": "<!doctype html><html><body><h1>Home</h1></body></html>",
    };
    for (let i = 1; i <= 49; i++) {
      files50[`pages/page-${i}.html`] = `<!doctype html><html><body><h1>Page ${i}</h1></body></html>`;
    }
    expect(Object.keys(files50)).toHaveLength(50);
    expect(scanFilesForPublish(files50).ok).toBe(true);

    const files51: Record<string, string> = {
      ...files50,
      "pages/page-50.html": "<!doctype html><html><body><h1>Page 50</h1></body></html>",
    };
    expect(Object.keys(files51)).toHaveLength(51);
    const overLimit = scanFilesForPublish(files51);
    expect(overLimit.ok).toBe(false);
  });

  it("parses 6+ multi-page files, single/double quotes, deduplication, traversal guard, and unclosed truncation", () => {
    const output = [
      '<<<FILE path="index.html">>>\n<html><body>Old Home</body></html>\n<<<END_FILE>>>',
      "<<<FILE path='about.html'>>>\n<html><body>About</body></html>\n<<<END_FILE>>>",
      '<<<FILE path="pricing.html">>>\n<html><body>Pricing</body></html>\n<<<END_FILE>>>',
      '<<<FILE path="css/base.css">>>\nbody { margin: 0; }\n<<<END_FILE>>>',
      "<<<FILE path='js/nav.js'>>>\nexport const nav = () => 'ok';\n<<<END_FILE>>>",
      '<<<FILE path="js/app.js">>>\nimport { nav } from "./nav.js";\nconsole.log(nav());\n<<<END_FILE>>>',
      '<<<FILE path="index.html">>>\n<html><body>Updated Home</body></html>\n<<<END_FILE>>>',
      '<<<FILE path="../secret.js">>>\nconsole.log("bad");\n<<<END_FILE>>>',
      '<<<FILE path="contact.html">>>\n<html><body>Truncated before end',
    ].join("\n\n");

    const parsed = parseCompletedBlocks(output);
    expect(parsed.files).toHaveLength(6);

    const byPath = new Map(parsed.files.map((f) => [f.path, f.content]));
    expect(byPath.get("index.html")).toBe("<html><body>Updated Home</body></html>");
    expect(byPath.get("about.html")).toBe("<html><body>About</body></html>");
    expect(byPath.get("pricing.html")).toBe("<html><body>Pricing</body></html>");
    expect(byPath.get("css/base.css")).toBe("body { margin: 0; }");
    expect(byPath.get("js/nav.js")).toBe("export const nav = () => 'ok';");
    expect(byPath.has("../secret.js")).toBe(false);
    expect(parsed.unclosedFilePaths).toEqual(["contact.html"]);
  });
});

describe("Multi-page previewBridge & local ES module bundling", () => {
  it("lists HTML pages, compiles non-index pages with relative CSS/@import, bundles local ES modules while keeping https://esm.sh, handles circular imports, and injects multi-page bridge", () => {
    const files: Record<string, string> = {
      "index.html": '<!doctype html><html><body><h1>Home</h1><a href="blog/post.html">Post</a></body></html>',
      "about.html": '<!doctype html><html><head><link rel="stylesheet" href="./styles.css"></head><body><h1>About</h1></body></html>',
      "blog/post.html":
        '<!doctype html><html><head><link rel="stylesheet" href="../styles.css"></head><body><h1>Post</h1><script type="module" src="../js/app.js"></script></body></html>',
      "styles.css": '@import "./tokens.css";\nbody { color: var(--fg); }',
      "tokens.css": ":root { --fg: #111111; }",
      "js/app.js":
        'import { h } from "https://esm.sh/preact@10.20.0";\nimport { nav } from "./nav.js";\nimport { a } from "./a.js";\nconsole.log(h, nav, a);',
      "js/nav.js": "export const nav = 'top';",
      "js/a.js": 'import { b } from "./b.js";\nexport const a = () => b;',
      "js/b.js": 'import { a } from "./a.js";\nexport const b = () => a;',
    };

    const pages = listHtmlPages(files);
    expect(pages).toContain("index.html");
    expect(pages).toContain("about.html");
    expect(pages).toContain("blog/post.html");

    const compiled = buildPreviewHtml(files, true, "blog/post.html", "#comments");
    expect(compiled).toContain("<h1>Post</h1>");
    expect(compiled).toContain("--fg: #111111");
    expect(compiled).toContain("color: var(--fg)");
    expect(compiled).toContain("data:text/javascript;base64,");
    expect(compiled).toContain("https://esm.sh/preact@10.20.0");
    expect(compiled).toContain("var HTML_PAGES =");
    expect(compiled).toContain('type: "navigate"');
    expect(compiled).toContain('var INITIAL_HASH = "#comments"');
    expect(compiled).toContain("blog/post.html");
    expect(PREVIEW_BRIDGE_SOURCE.length).toBeGreaterThan(0);

    // Decode the inlined sub-module data URIs without Buffer so tsconfig (DOM lib) stays strict
    const b64Matches = [...compiled.matchAll(/data:text\/javascript;base64,([A-Za-z0-9+/=]+)/g)];
    expect(b64Matches.length).toBeGreaterThanOrEqual(2);
    expect(atob(b64Matches[0][1])).toContain("export const nav = 'top';");
    const decodedA = atob(b64Matches[1][1]);
    expect(decodedA).toContain("export const a");
    expect(decodedA).toContain("data:text/javascript;base64,");
  });
});

describe("Middleware multi-page & static JS module routing", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("resolves multi-page routes, nested directory index fallbacks, and static JS assets without Remix badge", async () => {
    vi.stubEnv("SUPABASE_URL", "https://projref.supabase.co");
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "anon-key");

    const aboutCandidates = resolvePublishedStorageCandidates("demo-site/index.html", "/about");
    expect(aboutCandidates.isStaticAsset).toBe(false);
    expect(aboutCandidates.candidates).toContain("demo-site/about.html");

    const jsCandidates = resolvePublishedStorageCandidates("demo-site/index.html", "/js/nav.js");
    expect(jsCandidates.isStaticAsset).toBe(true);
    expect(jsCandidates.contentType).toContain("javascript");
    expect(jsCandidates.candidates).toEqual(["demo-site/js/nav.js"]);

    let jsExists = true;
    const fetchedUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        fetchedUrls.push(url);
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
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.endsWith("/demo-site/about.html")) {
          return new Response("<!doctype html><html><body><h1>About</h1></body></html>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        }
        if (url.endsWith("/demo-site/docs/guide.html")) {
          return new Response("Not Found", { status: 404 });
        }
        if (url.endsWith("/demo-site/docs/guide/index.html")) {
          return new Response("<!doctype html><html><body><h1>Guide</h1></body></html>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        }
        if (url.endsWith("/demo-site/js/nav.js")) {
          if (jsExists) {
            return new Response("export const nav = 1;\n", {
              status: 200,
              headers: { "content-type": "application/javascript" },
            });
          }
          return new Response("Not Found", { status: 404 });
        }
        return new Response("Not Found", { status: 404 });
      })
    );

    const aboutRes = await middleware(
      new Request("https://demo-site.openmi.space/about", {
        headers: { host: "demo-site.openmi.space", "user-agent": "Mozilla/5.0" },
      }),
    );
    expect(aboutRes).toBeDefined();
    if (!aboutRes) throw new Error("Expected Response for /about");
    expect(aboutRes.status).toBe(200);
    const aboutText = await aboutRes.text();
    expect(aboutText).toContain("<h1>About</h1>");
    expect(aboutText).toContain("openmi-remix-host");
    expect(fetchedUrls.some((u) => u.endsWith("/demo-site/about.html"))).toBe(true);

    const guideRes = await middleware(
      new Request("https://demo-site.openmi.space/docs/guide", {
        headers: { host: "demo-site.openmi.space", "user-agent": "Mozilla/5.0" },
      }),
    );
    expect(guideRes).toBeDefined();
    if (!guideRes) throw new Error("Expected Response for /docs/guide");
    expect(guideRes.status).toBe(200);
    expect(await guideRes.text()).toContain("<h1>Guide</h1>");
    expect(fetchedUrls.some((u) => u.endsWith("/demo-site/docs/guide.html"))).toBe(true);
    expect(fetchedUrls.some((u) => u.endsWith("/demo-site/docs/guide/index.html"))).toBe(true);

    const jsRes = await middleware(
      new Request("https://demo-site.openmi.space/js/nav.js", {
        headers: { host: "demo-site.openmi.space", "user-agent": "Mozilla/5.0" },
      }),
    );
    expect(jsRes).toBeDefined();
    if (!jsRes) throw new Error("Expected Response for /js/nav.js");
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-type")).toBe("application/javascript; charset=utf-8");
    const jsBody = await jsRes.text();
    expect(jsBody).toBe("export const nav = 1;\n");
    expect(jsBody).not.toContain("openmi-remix-host");

    jsExists = false;
    const missingJsRes = await middleware(
      new Request("https://demo-site.openmi.space/js/nav.js", {
        headers: { host: "demo-site.openmi.space", "user-agent": "Mozilla/5.0" },
      }),
    );
    expect(missingJsRes).toBeDefined();
    if (!missingJsRes) throw new Error("Expected Response for missing /js/nav.js");
    expect(missingJsRes.status).toBe(404);
  });
});

function toBase64UrlJson(obj: unknown): string {
  return btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

describe("Composio & Supabase helpers", () => {
  it("extracts arrays from nested shapes, JSON strings, arbitrary keys, and cyclic objects", () => {
    expect(extractArray([{ id: "p1" }])).toEqual([{ id: "p1" }]);
    expect(extractArray({ results: [{ id: "p2" }] })).toEqual([{ id: "p2" }]);
    expect(extractArray({ data: { response: [{ id: "p3" }] } })).toEqual([{ id: "p3" }]);
    expect(
      extractArray({ payload: { body: JSON.stringify({ projects: [{ id: "p4" }] }) } })
    ).toEqual([{ id: "p4" }]);
    expect(extractArray({ customWrapper: { innerItems: [{ ref: "p5" }] } })).toEqual([{ ref: "p5" }]);

    const cyclic: Record<string, unknown> = { ok: true };
    cyclic.self = cyclic;
    expect(extractArray(cyclic)).toEqual([]);
  });

  it("normalizes Supabase projects, picks anon/publishable keys, parses broken OAuth callback state, and validates manual credentials", () => {
    const normalized = normalizeSupabaseProjects([
      { id: "abcdefghijklmnop", name: "Alpha", region: "us-east-1", status: "ACTIVE_HEALTHY" },
      { ref: "abcdefghijklmnop", name: "Duplicate", region: "us-east-1" },
      { ref: "qrstuvwxyz123456", name: "Beta", region: "eu-west-1" },
      { name: "MissingRef" },
    ]);
    expect(normalized).toEqual([
      {
        ref: "abcdefghijklmnop",
        name: "Alpha",
        region: "us-east-1",
        status: "ACTIVE_HEALTHY",
        supabase_url: "https://abcdefghijklmnop.supabase.co",
      },
      {
        ref: "qrstuvwxyz123456",
        name: "Beta",
        region: "eu-west-1",
        status: "ACTIVE_HEALTHY",
        supabase_url: "https://qrstuvwxyz123456.supabase.co",
      },
    ]);

    expect(
      pickSupabaseAnonKey([
        { name: "service_role", api_key: "sb_secret_123" },
        { name: "default", type: "publishable", api_key: "sb_publishable_abc" },
      ])
    ).toBe("sb_publishable_abc");
    expect(
      pickSupabaseAnonKey([
        { name: "service_role", api_key: "eyJservice" },
        { name: "anon", api_key: "eyJanon" },
      ])
    ).toBe("eyJanon");

    const parsedCb = parseOAuthCallbackParams(
      new URL("https://example.com/cb?state=oauth_state_1%3Fstatus%3Dsuccess%26connectedAccountId%3Dca_123")
    );
    expect(parsedCb.state).toBe("oauth_state_1");
    expect(parsedCb.status).toBe("success");
    expect(parsedCb.connectedAccountId).toBe("ca_123");

    const fakeAnonJwt = [
      toBase64UrlJson({ alg: "HS256", typ: "JWT" }),
      toBase64UrlJson({ role: "anon", iss: "supabase" }),
      "sig",
    ].join(".");
    const fakeServiceJwt = [
      toBase64UrlJson({ alg: "HS256", typ: "JWT" }),
      toBase64UrlJson({ role: "service_role", iss: "supabase" }),
      "sig",
    ].join(".");

    expect(validateManualSupabaseCredentials("https://abcdefghijklmnop.supabase.co/", fakeAnonJwt)).toEqual({
      ok: true,
      projectRef: "abcdefghijklmnop",
      supabaseUrl: "https://abcdefghijklmnop.supabase.co",
      anonKey: fakeAnonJwt,
    });
    expect(
      validateManualSupabaseCredentials("https://abcdefghijklmnop.supabase.co", "sb_publishable_valid_123")
    ).toMatchObject({ ok: true, projectRef: "abcdefghijklmnop" });
    expect(validateManualSupabaseCredentials("https://abcdefghijklmnop.supabase.co", "sb_secret_nope").ok).toBe(
      false
    );
    expect(validateManualSupabaseCredentials("https://abcdefghijklmnop.supabase.co", fakeServiceJwt).ok).toBe(
      false
    );
    expect(validateManualSupabaseCredentials("http://not-supabase.local", fakeAnonJwt).ok).toBe(false);
  });
});

describe("Audit security hardening", () => {
  it("validates Composio/Supabase OAuth redirect URLs strictly", () => {
    expect(isSafeOAuthRedirectUrl("https://backend.composio.dev/api/v1/auth/redirect")).toBe(true);
    expect(isSafeOAuthRedirectUrl("https://api.supabase.com/v1/oauth/authorize")).toBe(true);
    expect(isSafeOAuthRedirectUrl("http://backend.composio.dev/insecure")).toBe(false);
    expect(isSafeOAuthRedirectUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeOAuthRedirectUrl("https://evil.example.com/?next=composio.dev")).toBe(false);
    expect(isSafeOAuthRedirectUrl("not-a-url")).toBe(false);
  });

  it("blocks obfuscated openmi.space cross-subdomain cookie writes", () => {
    const bracket = scanFilesForPublish({
      "index.html": `<script>document["cookie"] = "a=1; domain=.openmi.space";</script>`,
    });
    expect(bracket.ok).toBe(false);

    const cookieStore = scanFilesForPublish({
      "index.html": `<script>cookieStore.set({ name: "a", value: "1", domain: "openmi.space" });</script>`,
    });
    expect(cookieStore.ok).toBe(false);
  });

  it("redirects legacy *.openmi.space user sites to USER_SITES_DOMAIN when configured", async () => {
    const procEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
    const prev = procEnv?.USER_SITES_DOMAIN;
    if (procEnv) procEnv.USER_SITES_DOMAIN = "openmi.app";
    try {
      const res = await middleware(
        new Request("https://demo-site.openmi.space/about?x=1", {
          headers: { host: "demo-site.openmi.space", "user-agent": "Mozilla/5.0" },
        }),
      );
      expect(res).toBeDefined();
      expect(res?.status).toBe(308);
      expect(res?.headers.get("location")).toBe("https://demo-site.openmi.app/about?x=1");
    } finally {
      if (procEnv) {
        if (prev === undefined) delete procEnv.USER_SITES_DOMAIN;
        else procEnv.USER_SITES_DOMAIN = prev;
      }
    }
  });
});


