// Supabase Edge Function: builder-publish
// Handles publishing static/full-stack apps to <slug>.openmi.space, slug availability checks,
// unpublishing, and viral Remix cloning into new user accounts.
//
// GET  /functions/v1/builder-publish?action=config
// GET  /functions/v1/builder-publish?action=check-slug&slug=my-app
// GET  /functions/v1/builder-publish?action=list (auth required)
// POST /functions/v1/builder-publish { action: "publish" | "unpublish" | "remix", ... }

import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { getUserTierStatus, verifyAuthenticatedUser } from "../_shared/auth.ts";
import { checkRateLimit, getClientIp } from "../_shared/rate_limit.ts";
import { getTurnstileSiteKey, isTurnstileRequired, verifyTurnstileToken } from "../_shared/turnstile.ts";
import { checkBundledHtmlSize, MAX_BUNDLE_BYTES, scanFilesForPublish, validateSlug } from "../_shared/security.ts";

function getUserSitesDomain(): string {
  const configured = (Deno.env.get("USER_SITES_DOMAIN") ?? "").trim().toLowerCase().replace(/^\.+|\.+$/g, "");
  return configured || "openmi.space";
}

function timingSafeEqualString(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  if (aBytes.length !== bBytes.length) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.length; i += 1) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

async function listStorageObjectsUnderPrefix(
  admin: SupabaseClient,
  prefix: string,
  maxDepth = 8,
): Promise<string[]> {
  const rootPrefix = String(prefix ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!rootPrefix) return [];

  const files: string[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootPrefix, depth: 0 }];
  const visitedDirs = new Set<string>();

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visitedDirs.has(current.dir) || current.depth > maxDepth) continue;
    visitedDirs.add(current.dir);

    let offset = 0;
    const limit = 100;
    while (true) {
      const { data, error } = await admin.storage
        .from("published-sites")
        .list(current.dir, { limit, offset });
      if (error || !Array.isArray(data) || data.length === 0) {
        break;
      }

      for (const item of data) {
        const name = typeof item?.name === "string" ? item.name.trim() : "";
        if (!name || name === ".emptyFolderPlaceholder") continue;
        const fullPath = `${current.dir}/${name}`;
        // In Supabase Storage, folder placeholders have id === null and metadata === null
        if (item.id === null || item.metadata === null) {
          queue.push({ dir: fullPath, depth: current.depth + 1 });
        } else {
          files.push(fullPath);
        }
      }

      if (data.length < limit) break;
      offset += limit;
    }
  }

  return files;
}

async function removePublishedStoragePaths(
  admin: SupabaseClient,
  paths: string[],
  maxAttempts = 3,
): Promise<{ ok: boolean; error?: string }> {
  const cleanPaths = Array.from(
    new Set(
      paths
        .map((p) => String(p ?? "").trim().replace(/^\/+/, ""))
        .filter(Boolean),
    ),
  );
  if (cleanPaths.length === 0) return { ok: true };

  let lastError = "Storage delete failed";
  for (let i = 0; i < cleanPaths.length; i += 100) {
    const batch = cleanPaths.slice(i, i + 100);
    let batchOk = false;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const { error } = await admin.storage.from("published-sites").remove(batch);
        if (!error) {
          batchOk = true;
          break;
        }
        const status =
          (error as { statusCode?: number; status?: number }).statusCode ??
          (error as { status?: number }).status;
        if (status === 404 || /not\s*found|no such/i.test(error.message ?? "")) {
          batchOk = true;
          break;
        }
        lastError = error.message || "Storage delete failed";
      } catch (err) {
        lastError = err instanceof Error ? err.message : "Storage delete failed";
      }

      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 250));
      }
    }

    if (!batchOk) {
      console.error("[builder-publish] storage remove failed:", batch, lastError);
      return { ok: false, error: lastError };
    }
  }

  return { ok: true };
}

function escapeHtmlText(str: string): string {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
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

function resolveLocalFilePath(
  baseFilePath: string,
  ref: string,
  files: Record<string, string>,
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

  // Binary image files stored in virtual project files may already be raw base64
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

function processCssWithImports(
  css: string,
  baseCssPath: string,
  files: Record<string, string>,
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

function rewriteSrcset(baseFilePath: string, srcset: string, files: Record<string, string>): string {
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

function hasLocalModuleImports(
  js: string,
  baseJsPath: string,
  files: Record<string, string>,
): boolean {
  let found = false;
  const check = (spec: string) => {
    if (!found && resolveLocalFilePath(baseJsPath, spec, files, true)) {
      found = true;
    }
  };

  js.replace(
    /(\b(?:import|export)\b[\w\s{},*$\n\r]*?\bfrom\s*)(['"])([^'"]+)\2/g,
    (m, _p: string, _q: string, spec: string) => {
      check(spec);
      return m;
    },
  );
  if (found) return true;

  js.replace(
    /(^|[;\n\r{}])([ \t]*import\s+)(['"])([^'"]+)\3/g,
    (m, _b: string, _p: string, _q: string, spec: string) => {
      check(spec);
      return m;
    },
  );
  if (found) return true;

  js.replace(
    /(\bimport\s*\(\s*)(['"])([^'"]+)\2(\s*\))/g,
    (m, _p: string, _q: string, spec: string) => {
      check(spec);
      return m;
    },
  );
  return found;
}

function rewriteLocalModulePathsToRoot(
  js: string,
  baseJsPath: string,
  files: Record<string, string>,
): string {
  let out = js.replace(
    /(\b(?:import|export)\b[\w\s{},*$\n\r]*?\bfrom\s*)(['"])([^'"]+)\2/g,
    (match, prefix: string, quote: string, spec: string) => {
      const target = resolveLocalFilePath(baseJsPath, spec, files, true);
      return target ? `${prefix}${quote}/${target}${quote}` : match;
    },
  );

  out = out.replace(
    /(^|[;\n\r{}])([ \t]*import\s+)(['"])([^'"]+)\3/g,
    (match, boundary: string, prefix: string, quote: string, spec: string) => {
      const target = resolveLocalFilePath(baseJsPath, spec, files, true);
      return target ? `${boundary}${prefix}${quote}/${target}${quote}` : match;
    },
  );

  out = out.replace(
    /(\bimport\s*\(\s*)(['"])([^'"]+)\2(\s*\))/g,
    (match, prefix: string, quote: string, spec: string, suffix: string) => {
      const target = resolveLocalFilePath(baseJsPath, spec, files, true);
      return target ? `${prefix}${quote}/${target}${quote}${suffix}` : match;
    },
  );

  return out;
}

/**
 * Bundles virtual HTML/CSS/JS/asset files for a specific HTML entry page.
 * Simple scripts without local ES module imports are inlined for single-request speed;
 * module scripts that import local JS files are linked to /<path> so published multi-file modules work cleanly.
 */
function bundleProjectToHtml(
  files: Record<string, string>,
  title: string,
  entryPath = "index.html",
): string {
  let html = files[entryPath] ?? "";
  if (!html.trim()) {
    html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtmlText(title)}</title></head><body></body></html>`;
  }

  const cssVisited = new Set<string>();

  // Inline local <link rel="stylesheet" href="..."> and icon links regardless of attribute order
  html = html.replace(/<link\b([^>]*?)\/?>/gi, (match, attrs: string) => {
    const rel = getAttr(attrs, "rel") ?? "";
    const href = getAttr(attrs, "href");
    if (!href || !isLocalRef(href)) return match;
    const resolved = resolveLocalFilePath(entryPath, href, files);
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

  // Handle local <script ... src="..."></script> and inline <script type="module">...</script>
  html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (match, attrs: string, inlineBody: string) => {
    const src = getAttr(attrs, "src");
    const isModule = /\btype\s*=\s*["']module["']/i.test(attrs);

    if (src) {
      if (!isLocalRef(src) || inlineBody.trim().length > 0) return match;
      const resolved = resolveLocalFilePath(entryPath, src, files, isModule);
      if (!resolved) return match;
      const js = files[resolved];
      if (typeof js !== "string") return match;

      if (isModule && hasLocalModuleImports(js, resolved, files)) {
        return `<script type="module" src="/${resolved}"></script>`;
      }

      const typeAttr = isModule ? ' type="module"' : "";
      const safeJs = js.replace(/<\/script>/gi, "<\\/script>");
      return `<script${typeAttr} data-openmi-file="${resolved}">\n${safeJs}\n</script>`;
    }

    if (isModule && inlineBody.trim().length > 0 && hasLocalModuleImports(inlineBody, entryPath, files)) {
      const rewrittenInline = rewriteLocalModulePathsToRoot(inlineBody, entryPath, files);
      return `<script${attrs}>${rewrittenInline.replace(/<\/script>/gi, "<\\/script>")}</script>`;
    }

    return match;
  });

  // Inline local asset references in <img src|srcset> and <source src|srcset>
  html = html.replace(/<(img|source)\b([^>]*?)>/gi, (match, _tag: string, attrs: string) => {
    let next = match;
    const src = getAttr(attrs, "src");
    if (src && isLocalRef(src)) {
      const resolved = resolveLocalFilePath(entryPath, src, files);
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
      const updated = rewriteSrcset(entryPath, srcset, files);
      if (updated !== srcset) {
        next = replaceAttr(next, "srcset", updated);
      }
    }
    return next;
  });

  // Rewrite CSS @import and url(...) inside inline <style> tags
  html = html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, open: string, css: string, close: string) => {
    return `${open}${processCssWithImports(css, entryPath, files, cssVisited)}${close}`;
  });

  return html;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return optionsResponse(req);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const url = new URL(req.url);

  if (req.method === "GET") {
    const action = url.searchParams.get("action") ?? "";

    if (action === "config") {
      const captchaEnabled = await isTurnstileRequired();
      return jsonResponse({
        captcha_enabled: captchaEnabled,
        turnstile_site_key: captchaEnabled ? getTurnstileSiteKey() : null,
      });
    }

    if (action === "check-slug") {
      const clientIp = getClientIp(req);
      const slugCheckRl = await checkRateLimit("check_slug_ip", clientIp, 60, 60);
      if (!slugCheckRl.allowed) {
        return jsonResponse(
          { available: false, error: "Too many slug checks. Please wait a moment and try again." },
          429,
        );
      }

      const rawSlug = url.searchParams.get("slug") ?? "";
      const projectId = url.searchParams.get("project_id") ?? "";
      const v = validateSlug(rawSlug);
      if (!v.ok) {
        return jsonResponse({ available: false, slug: v.slug, error: v.error }, 200);
      }

      const { data: existing } = await admin
        .from("published_sites")
        .select("id, project_id, is_flagged")
        .eq("slug", v.slug)
        .or("is_published.eq.true,is_flagged.eq.true")
        .maybeSingle();

      const sitesDomain = getUserSitesDomain();
      if (existing?.is_flagged) {
        return jsonResponse({
          available: false,
          slug: v.slug,
          url: `https://${v.slug}.${sitesDomain}`,
          error: `"${v.slug}.${sitesDomain}" is unavailable.`,
        });
      }

      const ownedBySameProject = Boolean(existing && projectId && existing.project_id === projectId);
      const available = !existing || ownedBySameProject;
      return jsonResponse({
        available,
        slug: v.slug,
        url: `https://${v.slug}.${sitesDomain}`,
        error: available ? null : `"${v.slug}.${sitesDomain}" is already taken.`,
      });
    }

    if (action === "list") {
      const auth = await verifyAuthenticatedUser(admin, req);
      if (!auth.ok) return jsonResponse({ error: auth.error, message: auth.message }, auth.status);

      const { data, error } = await admin
        .from("published_sites")
        .select("id, project_id, slug, title, is_published, is_flagged, remix_enabled, remix_count, views_count, published_at, updated_at")
        .eq("user_id", auth.userId)
        .order("updated_at", { ascending: false });

      if (error) return jsonResponse({ error: "db_error", message: error.message }, 500);
      return jsonResponse({ sites: data ?? [] });
    }

    return jsonResponse({ error: "invalid_action" }, 400);
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405);
  }

  // Server-to-server view tracking endpoint called by Vercel Edge Middleware when only OPENMI_EDGE_VIEW_SECRET is set
  if (url.searchParams.get("action") === "track-view") {
    const expectedSecret = (Deno.env.get("OPENMI_EDGE_VIEW_SECRET") ?? "").trim();
    const providedSecret = (req.headers.get("x-openmi-view-secret") ?? "").trim();
    if (!expectedSecret || !providedSecret || !timingSafeEqualString(providedSecret, expectedSecret)) {
      return jsonResponse({ error: "forbidden", message: "Forbidden." }, 403);
    }

    let viewBody: Record<string, unknown>;
    try {
      viewBody = (await req.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400);
    }

    const v = validateSlug(String(viewBody.slug ?? ""));
    if (!v.ok) {
      return jsonResponse({ error: "invalid_slug", message: v.error }, 400);
    }

    const rl = await checkRateLimit("site_view_slug", v.slug, 12, 60);
    if (!rl.allowed) {
      return jsonResponse({ ok: true, throttled: true });
    }

    const { error: viewErr } = await admin.rpc("increment_site_views", { target_slug: v.slug });
    if (viewErr) {
      console.error("[builder-publish] increment_site_views error:", viewErr.message);
      return jsonResponse({ error: "db_error", message: viewErr.message }, 500);
    }
    return jsonResponse({ ok: true });
  }

  const auth = await verifyAuthenticatedUser(admin, req);
  if (!auth.ok) return jsonResponse({ error: auth.error, message: auth.message }, auth.status);

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }

  const action = String(body.action ?? "");
  const ip = getClientIp(req);

  // ── PUBLISH ──
  if (action === "publish") {
    const rl = await checkRateLimit("publish_user", auth.userId, 15, 3600);
    if (!rl.allowed) {
      return jsonResponse(
        { error: "rate_limited", message: `Publish rate limit reached. Try again in ${rl.retryAfterSec}s.` },
        429,
      );
    }

    const turnstile = await verifyTurnstileToken(body.turnstile_token as string | undefined, req);
    if (!turnstile.ok) {
      return jsonResponse(
        {
          error: "captcha_failed",
          captcha_required: true,
          message: turnstile.message,
          ...(turnstile.errorCodes?.length ? { error_codes: turnstile.errorCodes } : {}),
        },
        403,
      );
    }

    const projectId = String(body.project_id ?? "").trim();
    const rawSlug = String(body.slug ?? "").trim();
    const remixEnabled = body.remix_enabled !== false;
    const title = String(body.title ?? "Openmi App").trim().slice(0, 80) || "Openmi App";

    const v = validateSlug(rawSlug);
    if (!v.ok) return jsonResponse({ error: "invalid_slug", message: v.error }, 400);

    // Verify project ownership (and auto-sync local-only projects created before DB sync)
    const { data: existingProject, error: projErr } = await admin
      .from("builder_projects")
      .select("id, user_id, title, description, files")
      .eq("id", projectId)
      .maybeSingle();

    if (projErr) {
      return jsonResponse({ error: "db_error", message: `Failed to load project: ${projErr.message}` }, 500);
    }

    if (existingProject && existingProject.user_id !== auth.userId) {
      return jsonResponse({ error: "project_not_found", message: "Project not found." }, 404);
    }

    let project = existingProject;
    const submittedFiles =
      body.files && typeof body.files === "object" && !Array.isArray(body.files)
        ? (body.files as Record<string, string>)
        : null;

    if (!project) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(projectId);
      if (!isUuid || !submittedFiles || Object.keys(submittedFiles).length === 0) {
        return jsonResponse({ error: "project_not_found", message: "Project not found." }, 404);
      }

      const { data: createdProject, error: createErr } = await admin
        .from("builder_projects")
        .insert({
          id: projectId,
          user_id: auth.userId,
          title,
          description: "",
          files: submittedFiles,
          active_version_number: 1,
        })
        .select("id, user_id, title, description, files")
        .single();

      if (createErr || !createdProject) {
        return jsonResponse(
          { error: "db_error", message: `Failed to register project before publishing: ${createErr?.message ?? "unknown error"}` },
          500,
        );
      }
      project = createdProject;
    }

    const files = (submittedFiles ?? project.files) as Record<string, string>;

    // Static abuse & security scan
    const scan = scanFilesForPublish(files);
    if (!scan.ok) {
      return jsonResponse(
        {
          error: "publish_blocked",
          message: scan.blockedReasons[0],
          reasons: scan.blockedReasons,
        },
        400,
      );
    }

    // Check existing site record for this project (to enforce takedown & clean up old slug on rename)
    const { data: existingSite } = await admin
      .from("published_sites")
      .select("id, slug, storage_path, is_flagged")
      .eq("project_id", projectId)
      .maybeSingle();

    if (existingSite?.is_flagged) {
      return jsonResponse(
        {
          error: "site_flagged",
          message: "This published site was removed for violating Openmi safety policies.",
        },
        403,
      );
    }

    // Enforce tier published-site quota
    const tier = await getUserTierStatus(admin, auth.userId);
    const { count: existingCount } = await admin
      .from("published_sites")
      .select("id", { count: "exact", head: true })
      .eq("user_id", auth.userId)
      .eq("is_published", true)
      .neq("project_id", projectId);

    if ((existingCount ?? 0) >= tier.maxPublishedSites) {
      return jsonResponse(
        {
          error: "site_limit_reached",
          message: `Your ${tier.tier.toUpperCase()} plan allows up to ${tier.maxPublishedSites} live sites. Unpublish one or upgrade at /pay.`,
          upgrade_url: "/pay",
        },
        402,
      );
    }

    // Check active/flagged slug conflict
    const { data: slugConflict } = await admin
      .from("published_sites")
      .select("id, project_id, user_id, is_flagged")
      .eq("slug", v.slug)
      .or("is_published.eq.true,is_flagged.eq.true")
      .maybeSingle();

    if (slugConflict && (slugConflict.is_flagged || slugConflict.project_id !== projectId)) {
      return jsonResponse(
        { error: "slug_taken", message: `"${v.slug}.openmi.space" is already claimed.` },
        409,
      );
    }

    interface PublishArtifact {
      storagePath: string;
      content: string;
      contentType: string;
      bytes: number;
    }

    const artifacts: PublishArtifact[] = [];
    const seenStoragePaths = new Set<string>();
    let totalBundleBytes = 0;

    const sortedPaths = Object.keys(files).sort((a, b) => {
      if (a === "index.html") return -1;
      if (b === "index.html") return 1;
      return a.localeCompare(b);
    });

    for (const rawPath of sortedPaths) {
      const cleanRelPath = String(rawPath ?? "")
        .trim()
        .replace(/\\/g, "/")
        .replace(/^(?:\.\/)+/, "")
        .replace(/^\/+/, "");
      if (!cleanRelPath || cleanRelPath.includes("..")) continue;

      const lower = cleanRelPath.toLowerCase();
      let content = "";
      let contentType = "";

      if (lower.endsWith(".html") || lower.endsWith(".htm")) {
        content = bundleProjectToHtml(files, title, rawPath);
        contentType = "text/html; charset=utf-8";
      } else if (lower.endsWith(".js") || lower.endsWith(".mjs")) {
        content = rewriteLocalModulePathsToRoot(String(files[rawPath] ?? ""), rawPath, files);
        contentType = "application/javascript; charset=utf-8";
      } else if (lower.endsWith(".json")) {
        content = String(files[rawPath] ?? "");
        contentType = "application/json; charset=utf-8";
      } else {
        continue;
      }

      const sizeCheck = checkBundledHtmlSize(content);
      if (!sizeCheck.ok) {
        return jsonResponse(
          {
            error: "bundle_too_large",
            message: `${cleanRelPath}: ${sizeCheck.error}`,
            bundle_bytes: sizeCheck.bytes,
            max_bundle_bytes: sizeCheck.maxBytes,
          },
          413,
        );
      }

      const objectPath = `${v.slug}/${cleanRelPath}`;
      if (seenStoragePaths.has(objectPath)) continue;
      seenStoragePaths.add(objectPath);
      totalBundleBytes += sizeCheck.bytes;
      artifacts.push({
        storagePath: objectPath,
        content,
        contentType,
        bytes: sizeCheck.bytes,
      });
    }

    const storagePath = `${v.slug}/index.html`;
    const bundleBytes = totalBundleBytes;
    const uploadedPaths: string[] = [];

    for (const artifact of artifacts) {
      const { error: uploadErr } = await admin.storage
        .from("published-sites")
        .upload(
          artifact.storagePath,
          new Blob([artifact.content], { type: artifact.contentType }),
          {
            upsert: true,
            contentType: artifact.contentType,
            cacheControl: "60",
          },
        );

      if (uploadErr) {
        if (v.slug !== existingSite?.slug && uploadedPaths.length > 0) {
          await removePublishedStoragePaths(admin, uploadedPaths, 2);
        }
        const statusCode =
          (uploadErr as { statusCode?: number; status?: number }).statusCode ??
          (uploadErr as { status?: number }).status;
        if (
          statusCode === 413 ||
          /maximum allowed size|payload too large|entity too large/i.test(uploadErr.message ?? "")
        ) {
          return jsonResponse(
            {
              error: "bundle_too_large",
              message: `Compiled bundle artifact (${Math.ceil(artifact.bytes / 1024)} KB) exceeds the ${Math.round(MAX_BUNDLE_BYTES / 1024 / 1024)} MB storage limit. Reduce or compress embedded assets and try again.`,
              bundle_bytes: artifact.bytes,
              max_bundle_bytes: MAX_BUNDLE_BYTES,
            },
            413,
          );
        }
        return jsonResponse(
          { error: "storage_upload_failed", message: `Failed to upload site bundle: ${uploadErr.message}` },
          500,
        );
      }

      uploadedPaths.push(artifact.storagePath);
    }

    const nowIso = new Date().toISOString();
    const { data: site, error: upsertErr } = await admin
      .from("published_sites")
      .upsert(
        {
          project_id: projectId,
          user_id: auth.userId,
          slug: v.slug,
          title,
          description: project.description ?? "",
          files,
          storage_path: storagePath,
          bundle_bytes: bundleBytes,
          is_published: true,
          remix_enabled: remixEnabled,
          published_at: nowIso,
          updated_at: nowIso,
        },
        { onConflict: "project_id" },
      )
      .select("id, slug, title, remix_enabled, remix_count, views_count, published_at")
      .single();

    if (upsertErr) {
      if (storagePath !== existingSite?.storage_path) {
        await removePublishedStoragePaths(admin, uploadedPaths, 2);
      }
      if (
        upsertErr.code === "23505" ||
        /duplicate key|unique constraint/i.test(upsertErr.message)
      ) {
        return jsonResponse(
          { error: "slug_taken", message: `"${v.slug}.openmi.space" was just claimed. Please choose another subdomain.` },
          409,
        );
      }
      return jsonResponse({ error: "db_error", message: upsertErr.message }, 500);
    }

    const warnings: string[] = [...scan.warnings];

    // Delete stale files in current slug (removed pages/scripts) and all files from old slug if renamed
    const uploadedSet = new Set(uploadedPaths);
    const stalePaths: string[] = [];

    const currentExisting = await listStorageObjectsUnderPrefix(admin, v.slug);
    for (const p of currentExisting) {
      if (!uploadedSet.has(p)) {
        stalePaths.push(p);
      }
    }

    if (existingSite?.storage_path && existingSite.storage_path !== storagePath) {
      const oldPrefix = existingSite.slug || existingSite.storage_path.split("/")[0];
      const oldExisting = oldPrefix ? await listStorageObjectsUnderPrefix(admin, oldPrefix) : [];
      stalePaths.push(existingSite.storage_path, ...oldExisting);
    }

    const sitesDomain = getUserSitesDomain();
    if (stalePaths.length > 0) {
      const oldRm = await removePublishedStoragePaths(admin, stalePaths, 3);
      if (!oldRm.ok) {
        warnings.push(
          `Published at https://${v.slug}.${sitesDomain}, but removing stale storage artifacts failed: ${oldRm.error}.`,
        );
      }
    }

    return jsonResponse({
      ok: true,
      site,
      url: `https://${v.slug}.${sitesDomain}`,
      warnings,
    });
  }

  // ── UNPUBLISH ──
  if (action === "unpublish") {
    const projectId = String(body.project_id ?? "").trim();
    const { data: site } = await admin
      .from("published_sites")
      .select("id, slug, storage_path, is_flagged")
      .eq("project_id", projectId)
      .eq("user_id", auth.userId)
      .maybeSingle();

    if (!site) {
      return jsonResponse({ error: "not_found", message: "No published site found for this project." }, 404);
    }
    if (site.is_flagged) {
      return jsonResponse({ error: "site_flagged", message: "Flagged sites cannot be modified." }, 403);
    }

    const slugPrefix = site.slug || String(site.storage_path ?? "").split("/")[0];
    const listedPaths = slugPrefix ? await listStorageObjectsUnderPrefix(admin, slugPrefix) : [];
    const pathsToDelete = [
      ...(site.storage_path ? [site.storage_path] : []),
      ...listedPaths,
    ];

    const rm = await removePublishedStoragePaths(admin, pathsToDelete, 3);
    if (!rm.ok) {
      return jsonResponse(
        {
          error: "storage_delete_failed",
          message: `Failed to remove published bundle from storage (${rm.error}). The site remains marked published so you can retry unpublishing.`,
        },
        502,
      );
    }

    const { error: unpubErr } = await admin
      .from("published_sites")
      .update({ is_published: false, updated_at: new Date().toISOString() })
      .eq("id", site.id);

    if (unpubErr) {
      return jsonResponse({ error: "db_error", message: unpubErr.message }, 500);
    }

    return jsonResponse({ ok: true, slug: site.slug });
  }

  // ── REMIX CLONE ──
  if (action === "remix") {
    const rl = await checkRateLimit("remix_user", `${auth.userId}:${ip}`, 20, 3600);
    if (!rl.allowed) {
      return jsonResponse(
        { error: "rate_limited", message: `Remix rate limit reached. Try again in ${rl.retryAfterSec}s.` },
        429,
      );
    }

    const v = validateSlug(String(body.slug ?? ""));
    if (!v.ok) return jsonResponse({ error: "invalid_slug", message: v.error }, 400);

    const { data: sourceSite, error: srcErr } = await admin
      .from("published_sites")
      .select("id, slug, title, description, files, is_published, is_flagged, remix_enabled")
      .eq("slug", v.slug)
      .eq("is_published", true)
      .eq("is_flagged", false)
      .maybeSingle();

    if (srcErr || !sourceSite) {
      return jsonResponse({ error: "site_not_found", message: "Published site not found." }, 404);
    }
    if (!sourceSite.remix_enabled) {
      return jsonResponse({ error: "remix_disabled", message: "The author disabled remixing for this site." }, 403);
    }

    const newTitle = `${sourceSite.title} (Remix)`.slice(0, 80);
    const { data: newProject, error: insertErr } = await admin
      .from("builder_projects")
      .insert({
        user_id: auth.userId,
        title: newTitle,
        description: sourceSite.description ?? "",
        files: sourceSite.files,
        active_version_number: 1,
        remixed_from_slug: sourceSite.slug,
        remixed_from_site_id: sourceSite.id,
      })
      .select("id, title, files, remixed_from_slug, created_at")
      .single();

    if (insertErr || !newProject) {
      return jsonResponse({ error: "remix_failed", message: insertErr?.message ?? "Could not clone project." }, 500);
    }

    const warnings: string[] = [];

    const { error: verErr } = await admin.from("builder_versions").insert({
      project_id: newProject.id,
      user_id: auth.userId,
      version_number: 1,
      prompt: `Remixed from ${sourceSite.slug}.openmi.space`,
      summary: `Cloned from ${sourceSite.slug}.openmi.space`,
      files: sourceSite.files,
    });
    if (verErr) {
      console.error("[builder-publish] remix builder_versions insert failed:", verErr.message);
      warnings.push(`Initial checkpoint row failed: ${verErr.message}`);
    }

    const { error: lineageErr } = await admin.from("site_remixes").insert({
      source_site_id: sourceSite.id,
      source_slug: sourceSite.slug,
      remixed_project_id: newProject.id,
      remixed_by_user_id: auth.userId,
    });
    if (lineageErr) {
      console.error("[builder-publish] remix site_remixes insert failed:", lineageErr.message);
      warnings.push(`Remix lineage log failed: ${lineageErr.message}`);
    }

    const { error: countErr } = await admin.rpc("increment_site_remix_count", {
      target_site_id: sourceSite.id,
    });
    if (countErr) {
      console.error("[builder-publish] increment_site_remix_count failed:", countErr.message);
    }

    return jsonResponse({
      ok: true,
      project: newProject,
      source_slug: sourceSite.slug,
      ...(warnings.length > 0 ? { warnings } : {}),
    });
  }

  return jsonResponse({ error: "unknown_action" }, 400);
});
