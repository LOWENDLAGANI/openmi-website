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

async function removePublishedStorageBundle(
  admin: SupabaseClient,
  storagePath: string,
  maxAttempts = 3,
): Promise<{ ok: boolean; error?: string }> {
  const cleanPath = String(storagePath ?? "").trim().replace(/^\/+/, "");
  if (!cleanPath) return { ok: true };

  let lastError = "Storage delete failed";
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const { error } = await admin.storage.from("published-sites").remove([cleanPath]);
      if (!error) {
        return { ok: true };
      }
      const status =
        (error as { statusCode?: number; status?: number }).statusCode ??
        (error as { status?: number }).status;
      if (status === 404 || /not\s*found|no such/i.test(error.message ?? "")) {
        return { ok: true };
      }
      lastError = error.message || "Storage delete failed";
    } catch (err) {
      lastError = err instanceof Error ? err.message : "Storage delete failed";
    }

    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 250));
    }
  }

  console.error("[builder-publish] storage remove failed:", cleanPath, lastError);
  return { ok: false, error: lastError };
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

function rewriteCssAssetUrls(css: string, files: Record<string, string>): string {
  return css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (match, _quote: string, ref: string) => {
    if (!isLocalRef(ref)) return match;
    const clean = cleanLocalPath(ref);
    const asset = files[clean];
    if (typeof asset !== "string") return match;
    const uri = toDataUri(clean, asset);
    return uri ? `url("${uri}")` : match;
  });
}

function rewriteSrcset(srcset: string, files: Record<string, string>): string {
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
 * Bundles virtual HTML/CSS/JS/asset files into a single self-contained HTML file
 * so Vercel Edge Middleware can serve <slug>.openmi.space in a single fast request.
 */
function bundleProjectToHtml(files: Record<string, string>, title: string): string {
  let html = files["index.html"] ?? "";
  if (!html.trim()) {
    html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtmlText(title)}</title></head><body></body></html>`;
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

  return html;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return optionsResponse();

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

      if (existing?.is_flagged) {
        return jsonResponse({
          available: false,
          slug: v.slug,
          url: `https://${v.slug}.openmi.space`,
          error: `"${v.slug}.openmi.space" is unavailable.`,
        });
      }

      const ownedBySameProject = Boolean(existing && projectId && existing.project_id === projectId);
      const available = !existing || ownedBySameProject;
      return jsonResponse({
        available,
        slug: v.slug,
        url: `https://${v.slug}.openmi.space`,
        error: available ? null : `"${v.slug}.openmi.space" is already taken.`,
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

    const bundledHtml = bundleProjectToHtml(files, title);
    const sizeCheck = checkBundledHtmlSize(bundledHtml);
    if (!sizeCheck.ok) {
      return jsonResponse(
        {
          error: "bundle_too_large",
          message: sizeCheck.error,
          bundle_bytes: sizeCheck.bytes,
          max_bundle_bytes: sizeCheck.maxBytes,
        },
        413,
      );
    }
    const bundleBytes = sizeCheck.bytes;
    const storagePath = `${v.slug}/index.html`;

    const { error: uploadErr } = await admin.storage
      .from("published-sites")
      .upload(storagePath, new Blob([bundledHtml], { type: "text/html; charset=utf-8" }), {
        upsert: true,
        contentType: "text/html; charset=utf-8",
        cacheControl: "60",
      });

    if (uploadErr) {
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
            message: `Compiled HTML bundle (${Math.ceil(bundleBytes / 1024)} KB) exceeds the ${Math.round(MAX_BUNDLE_BYTES / 1024 / 1024)} MB storage limit. Reduce or compress embedded assets and try again.`,
            bundle_bytes: bundleBytes,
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
        await removePublishedStorageBundle(admin, storagePath, 2);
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

    // Delete old bundle when project slug is renamed
    if (existingSite?.storage_path && existingSite.storage_path !== storagePath) {
      const oldRm = await removePublishedStorageBundle(admin, existingSite.storage_path, 3);
      if (!oldRm.ok) {
        warnings.push(
          `Published at https://${v.slug}.openmi.space, but removing the previous bundle (${existingSite.storage_path}) failed: ${oldRm.error}.`,
        );
      }
    }

    return jsonResponse({
      ok: true,
      site,
      url: `https://${v.slug}.openmi.space`,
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

    const rm = await removePublishedStorageBundle(admin, site.storage_path, 3);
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
