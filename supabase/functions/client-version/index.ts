// Supabase Edge Function: client-version
// Public startup check endpoint for Openmi Android, CLI, and Desktop clients.
//
// GET  /functions/v1/client-version?platform=android&version=2.0.3
// POST /functions/v1/client-version { "platform": "cli", "version": "2.7.1" }
// Also reads X-Openmi-Client / X-Openmi-Version headers when query/body params are omitted.
//
// Always returns HTTP 200 with { allowed, platform, current_version, min_version, force_update, reason, download_url, message }
// so clients can cleanly render an Upgrade Required screen without failing on HTTP error handling.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";
import {
  evaluateClientVersion,
  extractClientFromRequest,
  fetchVersionPolicy,
  normalizePlatform,
} from "../_shared/version_gate.ts";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return optionsResponse(req);
  }

  if (req.method !== "GET" && req.method !== "POST") {
    return jsonResponse(
      { error: "method_not_allowed", message: "Only GET and POST are allowed." },
      405,
      undefined,
      req,
    );
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceKey) {
    return jsonResponse(
      { error: "server_misconfigured", message: "Missing Supabase credentials." },
      500,
      undefined,
      req,
    );
  }

  const url = new URL(req.url);
  let rawPlatform = url.searchParams.get("platform") ?? "";
  let rawVersion = url.searchParams.get("version") ?? "";

  if (req.method === "POST") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      if (!rawPlatform && typeof body.platform === "string") rawPlatform = body.platform;
      if (!rawVersion && typeof body.version === "string") rawVersion = body.version;
    } catch {
      // Ignore empty/non-JSON body and fall back to headers/query params.
    }
  }

  const extracted = extractClientFromRequest(req);
  const platform = rawPlatform ? normalizePlatform(rawPlatform) : extracted.platform;
  const version = rawVersion.trim().slice(0, 40) || extracted.version;

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const policy = await fetchVersionPolicy(admin, { bypassCache: true });
  const result = evaluateClientVersion(policy, platform, version);

  return jsonResponse(
    {
      ...result,
      min_android_version: policy.min_app_version,
      android_force_update: policy.force_update,
      min_cli_version: policy.min_cli_version,
      cli_force_update: policy.cli_force_update,
      min_desktop_version: policy.min_desktop_version,
      desktop_force_update: policy.desktop_force_update,
    },
    200,
    undefined,
    req,
  );
});
