import { describe, expect, it } from "vitest";
import { lintSqlMigration, MAX_SQL_BYTES, validateSlug } from "./sqlLinter";
import { buildPreviewHtml, PREVIEW_BRIDGE_SOURCE } from "./previewBridge";
import { extractApiError } from "./builderApi";
import { extractWildcardSlug, injectRemixBadge } from "../../../middleware";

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

describe("Wildcard Edge Middleware routing & Remix badge", () => {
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
});
