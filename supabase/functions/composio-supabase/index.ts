// Supabase Edge Function: composio-supabase
// Paid-pass-gated Composio OAuth & Bring-Your-Own-Supabase SQL/RLS execution bridge.
//
// Unlocked for all paid passes: pass-15 (RM14.99), pass-30 (RM29), ultra-30 (RM89).
// Supports real Composio REST API when COMPOSIO_API_KEY + COMPOSIO_SUPABASE_AUTH_CONFIG_ID
// are configured, and falls back to an explicit Sandbox/Mock Mode when COMPOSIO_MOCK_MODE=true
// or secrets are unset so the full UI/UX can be verified before live OAuth credentials are added.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jsonResponse, optionsResponse } from "../_shared/cors.ts";
import { getUserTierStatus, verifyAuthenticatedUser } from "../_shared/auth.ts";
import { checkRateLimit } from "../_shared/rate_limit.ts";
import { lintSqlMigration } from "../_shared/security.ts";

const COMPOSIO_API_BASE = (
  Deno.env.get("COMPOSIO_API_BASE") ?? "https://backend.composio.dev/api/v3"
).replace(/\/+$/, "");

function isMockMode(): boolean {
  const flag = (Deno.env.get("COMPOSIO_MOCK_MODE") ?? "").trim().toLowerCase();
  if (flag === "true") return true;
  const apiKey = (Deno.env.get("COMPOSIO_API_KEY") ?? "").trim();
  const authConfigId = (Deno.env.get("COMPOSIO_SUPABASE_AUTH_CONFIG_ID") ?? "").trim();
  return !apiKey || !authConfigId;
}

async function composioFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const apiKey = (Deno.env.get("COMPOSIO_API_KEY") ?? "").trim();
  return fetch(`${COMPOSIO_API_BASE}${path}`, {
    ...init,
    headers: {
      "x-api-key": apiKey,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(30_000),
  });
}

async function executeComposioTool(
  toolSlug: string,
  connectedAccountId: string,
  userId: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const resp = await composioFetch(`/tools/execute/${encodeURIComponent(toolSlug)}`, {
    method: "POST",
    body: JSON.stringify({
      connected_account_id: connectedAccountId,
      user_id: userId,
      arguments: args,
    }),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok || json?.successful === false) {
    return {
      ok: false,
      error: json?.error || json?.message || `Composio tool ${toolSlug} failed (HTTP ${resp.status})`,
    };
  }
  return { ok: true, data: json?.data ?? json };
}

const MOCK_PROJECTS = [
  {
    ref: "demo-openmi-app",
    name: "My Full-Stack App (Sandbox)",
    region: "ap-southeast-1",
    status: "ACTIVE_HEALTHY",
    supabase_url: "https://demo-openmi-app.supabase.co",
    anon_key: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.openmi-sandbox-anon-key",
  },
  {
    ref: "demo-saas-starter",
    name: "SaaS Starter DB (Sandbox)",
    region: "ap-southeast-1",
    status: "ACTIVE_HEALTHY",
    supabase_url: "https://demo-saas-starter.supabase.co",
    anon_key: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.openmi-sandbox-saas-key",
  },
];

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return optionsResponse();

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const url = new URL(req.url);
  const mockMode = isMockMode();

  // OAuth browser redirect callback (no Authorization header from browser redirect)
  if (req.method === "GET" && url.searchParams.get("action") === "callback") {
    const userId = (url.searchParams.get("user_id") ?? "").trim();
    const connectedAccountId =
      (url.searchParams.get("connected_account_id") ?? url.searchParams.get("connectedAccountId") ?? "").trim();
    const status = (url.searchParams.get("status") ?? "connected").toLowerCase();

    if (userId && connectedAccountId) {
      await admin.from("user_supabase_connections").upsert(
        {
          user_id: userId,
          composio_entity_id: `openmi_${userId}`,
          composio_connected_account_id: connectedAccountId,
          status: status === "failed" ? "error" : "connected",
          is_mock: mockMode,
          connected_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id" },
      );
    }

    const webBase = (Deno.env.get("OPENMI_WEB_BASE_URL") ?? "https://www.openmi.space").replace(/\/+$/, "");
    return Response.redirect(`${webBase}/build?supabase=${status === "failed" ? "error" : "connected"}`, 302);
  }

  // All other endpoints require authenticated user
  const auth = await verifyAuthenticatedUser(admin, req);
  if (!auth.ok) return jsonResponse({ error: auth.error, message: auth.message }, auth.status);

  const tier = await getUserTierStatus(admin, auth.userId);

  // GET ?action=status is allowed for free users so the UI can show the upgrade gate cleanly
  if (req.method === "GET" && url.searchParams.get("action") === "status") {
    const projectId = (url.searchParams.get("project_id") ?? "").trim();
    const { data: conn } = await admin
      .from("user_supabase_connections")
      .select("id, status, is_mock, selected_project_ref, selected_project_name, selected_project_url, connected_at")
      .eq("user_id", auth.userId)
      .maybeSingle();

    let projectBackend = null;
    let migrations: unknown[] = [];
    if (projectId) {
      const { data: backend } = await admin
        .from("builder_project_backends")
        .select("project_id, supabase_project_ref, supabase_project_name, supabase_url, supabase_anon_key, schema_snapshot, is_mock, updated_at")
        .eq("project_id", projectId)
        .eq("user_id", auth.userId)
        .maybeSingle();
      projectBackend = backend ?? null;

      const { data: logs } = await admin
        .from("builder_migrations_log")
        .select("id, sql_text, warnings, status, error_message, is_mock, executed_at")
        .eq("project_id", projectId)
        .eq("user_id", auth.userId)
        .order("executed_at", { ascending: false })
        .limit(15);
      migrations = logs ?? [];
    }

    return jsonResponse({
      tier: tier.tier,
      is_paid: tier.isPaid,
      mock_mode: mockMode,
      connection: conn ?? null,
      project_backend: projectBackend,
      migrations,
    });
  }

  // Strictly enforce Paid Pass (RM14.99 / RM29 / Ultra RM89) for all Composio actions
  if (!tier.isPaid) {
    return jsonResponse(
      {
        error: "paid_pass_required",
        message: "Connecting your Supabase account via Composio OAuth requires an active Paid Pass (RM14.99, RM29, or Ultra RM89).",
        upgrade_url: "/pay",
      },
      402,
    );
  }

  // GET ?action=projects -> list user's Supabase projects via Composio
  if (req.method === "GET" && url.searchParams.get("action") === "projects") {
    if (mockMode) {
      return jsonResponse({ mock_mode: true, projects: MOCK_PROJECTS });
    }

    const { data: conn } = await admin
      .from("user_supabase_connections")
      .select("composio_connected_account_id, composio_entity_id")
      .eq("user_id", auth.userId)
      .eq("status", "connected")
      .maybeSingle();

    if (!conn?.composio_connected_account_id) {
      return jsonResponse({ error: "not_connected", message: "Connect your Supabase account first." }, 400);
    }

    const res = await executeComposioTool(
      "SUPABASE_LIST_PROJECTS",
      conn.composio_connected_account_id,
      conn.composio_entity_id,
      {},
    );
    if (!res.ok) {
      return jsonResponse({ error: "composio_error", message: res.error }, 502);
    }

    const rawList = Array.isArray(res.data)
      ? res.data
      : Array.isArray((res.data as { projects?: unknown[] })?.projects)
        ? (res.data as { projects: unknown[] }).projects
        : [];

    const projects = rawList.map((p: Record<string, unknown>) => {
      const ref = String(p.id ?? p.ref ?? "");
      return {
        ref,
        name: String(p.name ?? ref),
        region: String(p.region ?? ""),
        status: String(p.status ?? "ACTIVE_HEALTHY"),
        supabase_url: ref ? `https://${ref}.supabase.co` : "",
      };
    });

    return jsonResponse({ mock_mode: false, projects });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405);
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }

  const action = String(body.action ?? "");

  // ── CONNECT (Initiate Composio OAuth) ──
  if (action === "connect") {
    const entityId = `openmi_${auth.userId}`;
    if (mockMode) {
      const mockAccountId = `mock_ca_${auth.userId.slice(0, 8)}`;
      const { data: conn } = await admin
        .from("user_supabase_connections")
        .upsert(
          {
            user_id: auth.userId,
            composio_entity_id: entityId,
            composio_connected_account_id: mockAccountId,
            status: "connected",
            is_mock: true,
            connected_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
          { onConflict: "user_id" },
        )
        .select("*")
        .single();

      return jsonResponse({
        ok: true,
        mock_mode: true,
        connected: true,
        connection: conn,
      });
    }

    const authConfigId = (Deno.env.get("COMPOSIO_SUPABASE_AUTH_CONFIG_ID") ?? "").trim();
    const callbackUrl = `${supabaseUrl.replace(/\/+$/, "")}/functions/v1/composio-supabase?action=callback&user_id=${encodeURIComponent(auth.userId)}`;

    const resp = await composioFetch("/connected_accounts", {
      method: "POST",
      body: JSON.stringify({
        auth_config: { id: authConfigId },
        connection: {
          user_id: entityId,
          callback_url: callbackUrl,
        },
      }),
    });

    const json = await resp.json().catch(() => ({}));
    if (!resp.ok || !json?.redirect_url) {
      return jsonResponse(
        {
          error: "composio_connect_failed",
          message: json?.message || json?.error || `Failed to initiate Composio OAuth (HTTP ${resp.status}).`,
        },
        502,
      );
    }

    await admin.from("user_supabase_connections").upsert(
      {
        user_id: auth.userId,
        composio_entity_id: entityId,
        composio_connected_account_id: json.id ?? null,
        status: "pending",
        is_mock: false,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id" },
    );

    return jsonResponse({
      ok: true,
      mock_mode: false,
      redirect_url: json.redirect_url,
      connected_account_id: json.id ?? null,
    });
  }

  // ── BIND PROJECT ──
  if (action === "bind-project") {
    const projectId = String(body.project_id ?? "").trim();
    const projectRef = String(body.supabase_project_ref ?? "").trim();
    const projectName = String(body.supabase_project_name ?? projectRef).trim();

    if (!projectId || !projectRef) {
      return jsonResponse({ error: "missing_fields", message: "project_id and supabase_project_ref are required." }, 400);
    }

    const { data: conn } = await admin
      .from("user_supabase_connections")
      .select("*")
      .eq("user_id", auth.userId)
      .eq("status", "connected")
      .maybeSingle();

    if (!conn) {
      return jsonResponse({ error: "not_connected", message: "Connect your Supabase account first." }, 400);
    }

    let targetUrl = `https://${projectRef}.supabase.co`;
    let anonKey = String(body.supabase_anon_key ?? "").trim();

    if (mockMode) {
      const found = MOCK_PROJECTS.find((p) => p.ref === projectRef) ?? MOCK_PROJECTS[0];
      targetUrl = found.supabase_url;
      anonKey = found.anon_key;
    } else if (!anonKey && conn.composio_connected_account_id) {
      const keysRes = await executeComposioTool(
        "SUPABASE_GET_PROJECT_API_KEYS",
        conn.composio_connected_account_id,
        conn.composio_entity_id,
        { ref: projectRef },
      );
      if (keysRes.ok && Array.isArray(keysRes.data)) {
        const anon = (keysRes.data as Array<{ name?: string; api_key?: string }>).find(
          (k) => k.name === "anon" || k.name === "publishable",
        );
        if (anon?.api_key) anonKey = anon.api_key;
      }
    }

    const { data: backend, error: bindErr } = await admin
      .from("builder_project_backends")
      .upsert(
        {
          project_id: projectId,
          user_id: auth.userId,
          connection_id: conn.id,
          supabase_project_ref: projectRef,
          supabase_project_name: projectName,
          supabase_url: targetUrl,
          supabase_anon_key: anonKey,
          is_mock: mockMode,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "project_id" },
      )
      .select("*")
      .single();

    if (bindErr) return jsonResponse({ error: "db_error", message: bindErr.message }, 500);

    await admin
      .from("builder_projects")
      .update({ is_fullstack: true, updated_at: new Date().toISOString() })
      .eq("id", projectId)
      .eq("user_id", auth.userId);

    await admin
      .from("user_supabase_connections")
      .update({
        selected_project_ref: projectRef,
        selected_project_name: projectName,
        selected_project_url: targetUrl,
        selected_project_anon_key: anonKey,
        updated_at: new Date().toISOString(),
      })
      .eq("id", conn.id);

    return jsonResponse({ ok: true, backend });
  }

  // ── EXECUTE SQL MIGRATION ──
  if (action === "execute-sql") {
    const rl = await checkRateLimit("sql_exec", auth.userId, 25, 3600);
    if (!rl.allowed) {
      return jsonResponse(
        { error: "rate_limited", message: `SQL migration rate limit reached. Retry in ${rl.retryAfterSec}s.` },
        429,
      );
    }

    const projectId = String(body.project_id ?? "").trim();
    const sql = String(body.sql ?? "").trim();
    const lint = lintSqlMigration(sql);

    const { data: backend } = await admin
      .from("builder_project_backends")
      .select("*, user_supabase_connections(*)")
      .eq("project_id", projectId)
      .eq("user_id", auth.userId)
      .maybeSingle();

    if (!backend) {
      return jsonResponse(
        { error: "backend_not_bound", message: "Select a Supabase project in the Database drawer first." },
        400,
      );
    }

    if (!lint.ok) {
      await admin.from("builder_migrations_log").insert({
        project_id: projectId,
        user_id: auth.userId,
        supabase_project_ref: backend.supabase_project_ref,
        sql_text: sql,
        warnings: lint.warnings,
        status: "blocked",
        error_message: lint.blockedReasons.join(" "),
        is_mock: mockMode,
      });
      return jsonResponse(
        {
          error: "sql_blocked",
          message: lint.blockedReasons[0],
          blocked_reasons: lint.blockedReasons,
          warnings: lint.warnings,
        },
        400,
      );
    }

    if (mockMode || backend.is_mock) {
      const existingSchema = Array.isArray(backend.schema_snapshot) ? backend.schema_snapshot : [];
      const mergedSchema = [
        ...existingSchema,
        ...lint.tablesCreated.map((t) => ({
          table: t,
          rls_enabled: !lint.warnings.some((w) => w.includes(`"${t}"`)),
          created_at: new Date().toISOString(),
        })),
      ];

      await admin
        .from("builder_project_backends")
        .update({ schema_snapshot: mergedSchema, updated_at: new Date().toISOString() })
        .eq("project_id", projectId);

      const { data: logRow } = await admin
        .from("builder_migrations_log")
        .insert({
          project_id: projectId,
          user_id: auth.userId,
          supabase_project_ref: backend.supabase_project_ref,
          sql_text: sql,
          warnings: lint.warnings,
          status: "applied",
          is_mock: true,
        })
        .select("*")
        .single();

      return jsonResponse({
        ok: true,
        mock_mode: true,
        warnings: lint.warnings,
        tables_created: lint.tablesCreated,
        schema_snapshot: mergedSchema,
        migration: logRow,
      });
    }

    const conn = backend.user_supabase_connections as {
      composio_connected_account_id?: string;
      composio_entity_id?: string;
    } | null;

    if (!conn?.composio_connected_account_id || !conn?.composio_entity_id) {
      return jsonResponse({ error: "not_connected", message: "Composio connection expired. Please reconnect." }, 400);
    }

    const execRes = await executeComposioTool(
      "SUPABASE_RUN_SQL_QUERY",
      conn.composio_connected_account_id,
      conn.composio_entity_id,
      {
        ref: backend.supabase_project_ref,
        query: sql,
      },
    );

    if (!execRes.ok) {
      await admin.from("builder_migrations_log").insert({
        project_id: projectId,
        user_id: auth.userId,
        supabase_project_ref: backend.supabase_project_ref,
        sql_text: sql,
        warnings: lint.warnings,
        status: "failed",
        error_message: execRes.error,
        is_mock: false,
      });

      return jsonResponse(
        {
          error: "sql_execution_failed",
          message: execRes.error,
          warnings: lint.warnings,
        },
        400,
      );
    }

    // Refresh public schema snapshot
    const schemaRes = await executeComposioTool(
      "SUPABASE_RUN_SQL_QUERY",
      conn.composio_connected_account_id,
      conn.composio_entity_id,
      {
        ref: backend.supabase_project_ref,
        query: `SELECT tablename AS table, rowsecurity AS rls_enabled FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename;`,
      },
    );
    const schemaSnapshot = schemaRes.ok && Array.isArray(schemaRes.data) ? schemaRes.data : backend.schema_snapshot;

    await admin
      .from("builder_project_backends")
      .update({ schema_snapshot: schemaSnapshot, updated_at: new Date().toISOString() })
      .eq("project_id", projectId);

    const { data: logRow } = await admin
      .from("builder_migrations_log")
      .insert({
        project_id: projectId,
        user_id: auth.userId,
        supabase_project_ref: backend.supabase_project_ref,
        sql_text: sql,
        warnings: lint.warnings,
        status: "applied",
        is_mock: false,
      })
      .select("*")
      .single();

    return jsonResponse({
      ok: true,
      mock_mode: false,
      warnings: lint.warnings,
      tables_created: lint.tablesCreated,
      schema_snapshot: schemaSnapshot,
      migration: logRow,
    });
  }

  // ── DISCONNECT ──
  if (action === "disconnect") {
    await admin
      .from("user_supabase_connections")
      .update({
        status: "disconnected",
        composio_connected_account_id: null,
        updated_at: new Date().toISOString(),
      })
      .eq("user_id", auth.userId);

    return jsonResponse({ ok: true });
  }

  return jsonResponse({ error: "unknown_action" }, 400);
});
