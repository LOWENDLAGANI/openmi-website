// Supabase Edge Function: builder-publish
// Handles publishing static/full-stack apps to <slug>.openmi.space, slug availability checks,
// unpublishing, and viral Remix cloning into new user accounts.
//
// GET  /functions/v1/builder-publish?action=check-slug&slug=my-app
// GET  /functions/v1/builder-publish?action=list (auth required)
// POST /functions/v1/builder-publish { action: "publish" | "unpublish" | "remix", ... }

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { getUserTierStatus, verifyAuthenticatedUser } from "../_shared/auth.ts";
import { checkRateLimit, getClientIp } from "../_shared/rate_limit.ts";
import { verifyTurnstileToken } from "../_shared/turnstile.ts";
import { scanFilesForPublish, validateSlug } from "../_shared/security.ts";

/**
 * Bundles virtual HTML/CSS/JS files into a single self-contained HTML file
 * so Vercel Edge Middleware can serve <slug>.openmi.space in a single fast request.
 */
function bundleProjectToHtml(files: Record<string, string>, title: string): string {
  let html = files["index.html"] ?? "";
  if (!html.trim()) {
    html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body></body></html>`;
  }

  // Inline local <link rel="stylesheet" href="...">
  html = html.replace(
    /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["'](?:\.\/)?([^"'http][^"']*)["'][^>]*\/?>/gi,
    (match, relPath: string) => {
      const clean = relPath.trim().replace(/^\/+/, "");
      const css = files[clean];
      if (typeof css === "string") {
        return `<style data-openmi-file="${clean}">\n${css}\n</style>`;
      }
      return match;
    },
  );

  // Inline local <script ... src="..."></script>
  html = html.replace(
    /<script\b([^>]*)src=["'](?:\.\/)?([^"'http][^"']*)["']([^>]*)>\s*<\/script>/gi,
    (match, before: string, relPath: string, after: string) => {
      const clean = relPath.trim().replace(/^\/+/, "");
      const js = files[clean];
      if (typeof js === "string") {
        const isModule = /type=["']module["']/i.test(before + after);
        const typeAttr = isModule ? ' type="module"' : "";
        // Escape </script> inside inline script safely
        const safeJs = js.replace(/<\/script>/gi, "<\\/script>");
        return `<script${typeAttr} data-openmi-file="${clean}">\n${safeJs}\n</script>`;
      }
      return match;
    },
  );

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

    if (action === "check-slug") {
      const rawSlug = url.searchParams.get("slug") ?? "";
      const projectId = url.searchParams.get("project_id") ?? "";
      const v = validateSlug(rawSlug);
      if (!v.ok) {
        return jsonResponse({ available: false, slug: v.slug, error: v.error }, 200);
      }

      const { data: existing } = await admin
        .from("published_sites")
        .select("id, project_id")
        .eq("slug", v.slug)
        .maybeSingle();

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
      return jsonResponse({ error: "captcha_failed", message: turnstile.message }, 403);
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

    // Check slug conflict
    const { data: slugConflict } = await admin
      .from("published_sites")
      .select("id, project_id, user_id")
      .eq("slug", v.slug)
      .maybeSingle();

    if (slugConflict && slugConflict.project_id !== projectId) {
      return jsonResponse(
        { error: "slug_taken", message: `"${v.slug}.openmi.space" is already claimed.` },
        409,
      );
    }

    const bundledHtml = bundleProjectToHtml(files, title);
    const bundleBytes = new TextEncoder().encode(bundledHtml).length;
    const storagePath = `${v.slug}/index.html`;

    const { error: uploadErr } = await admin.storage
      .from("published-sites")
      .upload(storagePath, new Blob([bundledHtml], { type: "text/html; charset=utf-8" }), {
        upsert: true,
        contentType: "text/html; charset=utf-8",
        cacheControl: "60",
      });

    if (uploadErr) {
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
      return jsonResponse({ error: "db_error", message: upsertErr.message }, 500);
    }

    return jsonResponse({
      ok: true,
      site,
      url: `https://${v.slug}.openmi.space`,
      warnings: scan.warnings,
    });
  }

  // ── UNPUBLISH ──
  if (action === "unpublish") {
    const projectId = String(body.project_id ?? "").trim();
    const { data: site } = await admin
      .from("published_sites")
      .select("id, slug, storage_path")
      .eq("project_id", projectId)
      .eq("user_id", auth.userId)
      .maybeSingle();

    if (!site) {
      return jsonResponse({ error: "not_found", message: "No published site found for this project." }, 404);
    }

    await admin.storage.from("published-sites").remove([site.storage_path]);
    await admin
      .from("published_sites")
      .update({ is_published: false, updated_at: new Date().toISOString() })
      .eq("id", site.id);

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
      .maybeSingle();

    if (srcErr || !sourceSite || !sourceSite.is_published || sourceSite.is_flagged) {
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

    await admin.from("builder_versions").insert({
      project_id: newProject.id,
      user_id: auth.userId,
      version_number: 1,
      prompt: `Remixed from ${sourceSite.slug}.openmi.space`,
      summary: `Cloned from ${sourceSite.slug}.openmi.space`,
      files: sourceSite.files,
    });

    await admin.from("site_remixes").insert({
      source_site_id: sourceSite.id,
      source_slug: sourceSite.slug,
      remixed_project_id: newProject.id,
      remixed_by_user_id: auth.userId,
    });

    await admin.rpc("increment_site_remix_count", { target_site_id: sourceSite.id });

    return jsonResponse({ ok: true, project: newProject, source_slug: sourceSite.slug });
  }

  return jsonResponse({ error: "unknown_action" }, 400);
});
