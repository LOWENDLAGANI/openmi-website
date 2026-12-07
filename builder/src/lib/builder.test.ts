import { describe, expect, it } from "vitest";
import { lintSqlMigration, validateSlug } from "./sqlLinter";
import { buildPreviewHtml, PREVIEW_BRIDGE_SOURCE } from "./previewBridge";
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
  it("passes safe DDL with RLS and policy", () => {
    const sql = `
      CREATE TABLE IF NOT EXISTS public.notes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES auth.users(id),
        body text NOT NULL
      );
      ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "notes_owner" ON public.notes
        FOR ALL TO authenticated
        USING (auth.uid() = user_id)
        WITH CHECK (auth.uid() = user_id);
    `;
    const res = lintSqlMigration(sql);
    expect(res.ok).toBe(true);
    expect(res.warnings).toEqual([]);
    expect(res.tablesCreated).toEqual(["notes"]);
  });

  it("warns when a new table lacks RLS or policy", () => {
    const res = lintSqlMigration("CREATE TABLE public.todos (id int primary key);");
    expect(res.ok).toBe(true);
    expect(res.warnings.length).toBe(2);
  });

  it("blocks destructive DDL", () => {
    expect(lintSqlMigration("DROP SCHEMA public CASCADE;").ok).toBe(false);
    expect(lintSqlMigration("ALTER ROLE postgres SUPERUSER;").ok).toBe(false);
    expect(lintSqlMigration("TRUNCATE auth.users;").ok).toBe(false);
  });
});

describe("Preview bundler & self-healing bridge", () => {
  it("inlines CSS and JS and injects the error bridge", () => {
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
  });

  it("returns empty string when project files are empty (no placeholder HTML)", () => {
    expect(buildPreviewHtml({}, true)).toBe("");
    expect(buildPreviewHtml({ "index.html": "   " }, true)).toBe("");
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
