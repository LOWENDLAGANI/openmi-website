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
import {
  extractArray,
  normalizeSupabaseProjects,
  parseOAuthCallbackParams,
  pickSupabaseAnonKey,
  validateManualSupabaseCredentials,
} from "../_shared/composio_helpers.ts";

const COMPOSIO_API_BASE = (
  Deno.env.get("COMPOSIO_API_BASE") ?? "https://backend.composio.dev/api/v3.1"
).replace(/\/+$/, "");

const COMPOSIO_SUPABASE_TOOLKIT_VERSION = (
  Deno.env.get("COMPOSIO_SUPABASE_TOOLKIT_VERSION") ?? "latest"
).trim();

const OAUTH_STATE_TTL_MS = 15 * 60 * 1000;

interface OAuthStatePayload {
  uid: string;
  nonce: string;
  exp: number;
}

function extractErrorMessage(payload: unknown, fallback: string): string {
  if (typeof payload === "string" && payload.trim()) {
    return payload.trim();
  }
  if (!payload || typeof payload !== "object") {
    return fallback;
  }
  const obj = payload as Record<string, unknown>;

  if (typeof obj.message === "string" && obj.message.trim()) {
    const fix = typeof obj.suggested_fix === "string" && obj.suggested_fix.trim()
      ? ` (${obj.suggested_fix.trim()})`
      : "";
    return `${obj.message.trim()}${fix}`;
  }
  if (obj.message && typeof obj.message === "object") {
    const nested = extractErrorMessage(obj.message, "");
    if (nested) return nested;
  }

  if (typeof obj.error === "string" && obj.error.trim()) {
    return obj.error.trim();
  }
  if (obj.error && typeof obj.error === "object") {
    const nested = extractErrorMessage(obj.error, "");
    if (nested) return nested;
  }

  if (typeof obj.detail === "string" && obj.detail.trim()) {
    return obj.detail.trim();
  }
  if (obj.detail && typeof obj.detail === "object") {
    const nested = extractErrorMessage(obj.detail, "");
    if (nested) return nested;
  }

  if (typeof obj.status_reason === "string" && obj.status_reason.trim()) {
    return obj.status_reason.trim();
  }

  try {
    const serialized = JSON.stringify(payload);
    if (serialized && serialized !== "{}" && serialized !== "[]") {
      return serialized.slice(0, 400);
    }
  } catch {
    // ignore serialization failures
  }
  return fallback;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function getOAuthStateSecret(): string {
  return (Deno.env.get("OAUTH_STATE_SECRET") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
}

async function hmacSha256(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return new Uint8Array(sig);
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function signOAuthState(payload: OAuthStatePayload): Promise<string> {
  const secret = getOAuthStateSecret();
  if (!secret) throw new Error("OAuth state secret is not configured.");
  const encodedPayload = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await hmacSha256(secret, encodedPayload);
  return `${encodedPayload}.${toBase64Url(sig)}`;
}

async function verifyOAuthState(state: string): Promise<OAuthStatePayload | null> {
  const secret = getOAuthStateSecret();
  if (!secret || !state) return null;
  const parts = state.split(".");
  if (parts.length !== 2) return null;
  const [encodedPayload, encodedSig] = parts;
  if (!encodedPayload || !encodedSig) return null;

  const actualSig = fromBase64Url(encodedSig);
  if (!actualSig) return null;
  const expectedSig = await hmacSha256(secret, encodedPayload);
  if (!timingSafeEqualBytes(actualSig, expectedSig)) return null;

  const payloadBytes = fromBase64Url(encodedPayload);
  if (!payloadBytes) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as Partial<OAuthStatePayload>;
    if (
      typeof parsed.uid !== "string" ||
      !parsed.uid ||
      typeof parsed.nonce !== "string" ||
      !parsed.nonce ||
      typeof parsed.exp !== "number" ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
    return { uid: parsed.uid, nonce: parsed.nonce, exp: parsed.exp };
  } catch {
    return null;
  }
}

function generateNonceHex(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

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
): Promise<{ ok: boolean; data?: unknown; error?: string; status?: number }> {
  const baseBody: Record<string, unknown> = {
    connected_account_id: connectedAccountId,
    user_id: userId,
    arguments: args,
  };
  if (COMPOSIO_SUPABASE_TOOLKIT_VERSION) {
    baseBody.version = COMPOSIO_SUPABASE_TOOLKIT_VERSION;
  }

  let resp = await composioFetch(`/tools/execute/${encodeURIComponent(toolSlug)}`, {
    method: "POST",
    body: JSON.stringify(baseBody),
  });
  let json = (await resp.json().catch(() => ({}))) as Record<string, unknown>;

  if (
    !resp.ok &&
    (resp.status === 400 || resp.status === 422) &&
    "version" in baseBody &&
    /version/i.test(extractErrorMessage(json, ""))
  ) {
    const retryBody = { ...baseBody };
    delete retryBody.version;
    resp = await composioFetch(`/tools/execute/${encodeURIComponent(toolSlug)}`, {
      method: "POST",
      body: JSON.stringify(retryBody),
    });
    json = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  }

  if (!resp.ok || json?.successful === false) {
    return {
      ok: false,
      status: resp.status,
      error: extractErrorMessage(json, `Composio tool ${toolSlug} failed (HTTP ${resp.status})`),
    };
  }
  return { ok: true, status: resp.status, data: json?.data ?? json };
}

async function executeComposioProxy(
  connectedAccountId: string,
  userId: string,
  method: "GET" | "POST",
  endpoint: string,
  body?: Record<string, unknown>,
): Promise<{ ok: boolean; data?: unknown; error?: string; status?: number }> {
  if (!/^https:\/\/api\.supabase\.com\/v1\//i.test(endpoint)) {
    return { ok: false, error: "Blocked Supabase proxy endpoint." };
  }

  const payload: Record<string, unknown> = {
    connected_account_id: connectedAccountId,
    user_id: userId,
    endpoint,
    method,
  };
  if (body !== undefined) {
    payload.body = body;
  }

  const resp = await composioFetch("/tools/execute/proxy", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const json = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  const upstreamStatus = typeof json?.status === "number" ? json.status : resp.status;

  if (!resp.ok || upstreamStatus >= 400 || json?.successful === false) {
    const errPayload = upstreamStatus >= 400 && json?.data ? json.data : json;
    return {
      ok: false,
      status: upstreamStatus,
      error: extractErrorMessage(errPayload, `Supabase API proxy request failed (HTTP ${upstreamStatus})`),
    };
  }

  return { ok: true, status: upstreamStatus, data: json?.data ?? json };
}

function isComposioToolOrVersionError(errorMsg: string | undefined, status?: number): boolean {
  const msg = String(errorMsg ?? "");
  // Never retry proxy if Postgres already evaluated the SQL and returned an SQL error
  if (
    /syntax error|relation\s+"?[^"]+"?\s+(?:already\s+exists|does\s+not\s+exist)|column\s+"?[^"]+"?|permission denied|constraint|violates|SQLSTATE|42P\d{2}|42601|ERROR:/i.test(
      msg,
    )
  ) {
    return false;
  }
  if (status === 404 || status === 422) return true;
  return /tool(?:_slug)?|version|ToolVersionRequired|not\s+found\s+in\s+toolkit|schema|validation/i.test(
    msg,
  );
}

interface ComposioAccountCheck {
  ok: boolean;
  status: string;
  id: string;
  userMatches: boolean;
}

async function verifyComposioAccountStatus(
  connectedAccountId: string,
  entityId: string,
): Promise<ComposioAccountCheck> {
  const accResp = await composioFetch(`/connected_accounts/${encodeURIComponent(connectedAccountId)}`);
  if (!accResp.ok) {
    return { ok: false, status: `HTTP_${accResp.status}`, id: connectedAccountId, userMatches: false };
  }
  const accJson = (await accResp.json().catch(() => ({}))) as Record<string, unknown>;
  const accUserId = String(
    accJson?.user_id ??
      accJson?.entity_id ??
      (accJson?.connection as Record<string, unknown> | undefined)?.user_id ??
      "",
  ).trim();
  const accStatus = String(accJson?.status ?? "").trim().toUpperCase();
  const userMatches = accUserId === entityId;
  return {
    ok: userMatches && accStatus === "ACTIVE",
    status: accStatus,
    id: String(accJson?.id ?? connectedAccountId).trim() || connectedAccountId,
    userMatches,
  };
}

async function listComposioAccountsForEntity(
  entityId: string,
  authConfigId: string,
): Promise<Array<{ id: string; status: string }>> {
  const params = new URLSearchParams({ user_ids: entityId });
  if (authConfigId) params.set("auth_config_ids", authConfigId);
  const resp = await composioFetch(`/connected_accounts?${params.toString()}`);
  if (!resp.ok) return [];
  const json = await resp.json().catch(() => ({}));
  const items = extractArray(json, ["items", "data"]);
  return items
    .map((item) => ({
      id: String(item.id ?? "").trim(),
      status: String(item.status ?? "").trim().toUpperCase(),
    }))
    .filter((item) => Boolean(item.id));
}

async function findActiveComposioAccount(
  entityId: string,
  authConfigId: string,
): Promise<string | null> {
  const params = new URLSearchParams({ user_ids: entityId, statuses: "ACTIVE" });
  if (authConfigId) params.set("auth_config_ids", authConfigId);
  const resp = await composioFetch(`/connected_accounts?${params.toString()}`);
  if (resp.ok) {
    const json = await resp.json().catch(() => ({}));
    const items = extractArray(json, ["items", "data"]);
    const active = items.find((i) => String(i.status ?? "ACTIVE").toUpperCase() === "ACTIVE" && typeof i.id === "string");
    if (active && typeof active.id === "string" && active.id.trim()) {
      return active.id.trim();
    }
  }
  const all = await listComposioAccountsForEntity(entityId, authConfigId);
  const match = all.find((a) => a.status === "ACTIVE");
  return match?.id ?? null;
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
  if (req.method === "OPTIONS") return optionsResponse(req);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const url = new URL(req.url);
  const mockMode = isMockMode();

  // OAuth browser redirect callback (verified via HMAC-signed state + single-use DB nonce + Composio ACTIVE check)
  if (req.method === "GET" && url.searchParams.get("action") === "callback") {
    const webBase = (Deno.env.get("OPENMI_WEB_BASE_URL") ?? "https://www.openmi.space").replace(/\/+$/, "");
    const errorRedirect = () => Response.redirect(`${webBase}/dashboard?supabase=error`, 302);
    const pendingRedirect = () => Response.redirect(`${webBase}/dashboard?supabase=pending`, 302);

    const cb = parseOAuthCallbackParams(url);
    const verified = await verifyOAuthState(cb.state);
    if (!verified) {
      return errorRedirect();
    }

    const userId = verified.uid;
    const entityId = `openmi_${userId}`;
    const nowIso = new Date().toISOString();

    const { data: connRow } = await admin
      .from("user_supabase_connections")
      .select("user_id, status, composio_connected_account_id, oauth_state_nonce, oauth_state_expires_at")
      .eq("user_id", userId)
      .maybeSingle();

    if (
      !connRow ||
      connRow.status !== "pending" ||
      !connRow.oauth_state_nonce ||
      connRow.oauth_state_nonce !== verified.nonce ||
      !connRow.oauth_state_expires_at ||
      Date.parse(connRow.oauth_state_expires_at) <= Date.now()
    ) {
      return errorRedirect();
    }

    // Atomically consume single-use state nonce
    const { data: consumed } = await admin
      .from("user_supabase_connections")
      .update({
        oauth_state_nonce: null,
        oauth_state_expires_at: null,
        updated_at: nowIso,
      })
      .eq("user_id", userId)
      .eq("oauth_state_nonce", verified.nonce)
      .select("user_id")
      .maybeSingle();

    if (!consumed) {
      return errorRedirect();
    }

    if (cb.status === "failed" || cb.error) {
      await admin
        .from("user_supabase_connections")
        .update({ status: "error", updated_at: nowIso })
        .eq("user_id", userId);
      return errorRedirect();
    }

    let connectedAccountId = (cb.connectedAccountId || connRow.composio_connected_account_id || "").trim();

    if (!mockMode) {
      const authConfigId = (Deno.env.get("COMPOSIO_SUPABASE_AUTH_CONFIG_ID") ?? "").trim();
      const delaysMs = [0, 800, 1200, 1500];
      let activeAccountId: string | null = null;
      let terminalFailure = false;

      for (const delay of delaysMs) {
        if (delay > 0) {
          await new Promise((resolve) => setTimeout(resolve, delay));
        }

        if (connectedAccountId) {
          const check = await verifyComposioAccountStatus(connectedAccountId, entityId);
          if (check.ok) {
            activeAccountId = check.id;
            break;
          }
          if (
            !check.userMatches &&
            check.status &&
            !check.status.startsWith("HTTP_")
          ) {
            terminalFailure = true;
            break;
          }
          if (["FAILED", "EXPIRED", "REVOKED", "DELETED"].includes(check.status)) {
            terminalFailure = true;
            break;
          }
        }

        const discoveredActive = await findActiveComposioAccount(entityId, authConfigId);
        if (discoveredActive) {
          activeAccountId = discoveredActive;
          break;
        }
      }

      if (terminalFailure) {
        await admin
          .from("user_supabase_connections")
          .update({ status: "error", updated_at: nowIso })
          .eq("user_id", userId);
        return errorRedirect();
      }

      if (!activeAccountId) {
        await admin
          .from("user_supabase_connections")
          .update({
            composio_entity_id: entityId,
            ...(connectedAccountId ? { composio_connected_account_id: connectedAccountId } : {}),
            status: "pending",
            is_mock: false,
            updated_at: nowIso,
          })
          .eq("user_id", userId);
        return pendingRedirect();
      }

      connectedAccountId = activeAccountId;
    }

    if (!connectedAccountId) {
      await admin
        .from("user_supabase_connections")
        .update({ status: "error", updated_at: nowIso })
        .eq("user_id", userId);
      return errorRedirect();
    }

    await admin
      .from("user_supabase_connections")
      .update({
        composio_entity_id: entityId,
        composio_connected_account_id: connectedAccountId,
        status: "connected",
        is_mock: mockMode,
        connected_at: nowIso,
        updated_at: nowIso,
      })
      .eq("user_id", userId);

    return Response.redirect(`${webBase}/dashboard?supabase=connected`, 302);
  }

  // All other endpoints require authenticated user
  const auth = await verifyAuthenticatedUser(admin, req);
  if (!auth.ok) return jsonResponse({ error: auth.error, message: auth.message }, auth.status);

  const tier = await getUserTierStatus(admin, auth.userId);

  // GET ?action=status is allowed for free users so the UI can show the upgrade gate cleanly
  if (req.method === "GET" && url.searchParams.get("action") === "status") {
    const projectId = (url.searchParams.get("project_id") ?? "").trim();
    const { data: rawConn } = await admin
      .from("user_supabase_connections")
      .select(
        "id, status, is_mock, composio_connected_account_id, composio_entity_id, selected_project_ref, selected_project_name, selected_project_url, connected_at",
      )
      .eq("user_id", auth.userId)
      .maybeSingle();

    let conn = rawConn;
    const nowIso = new Date().toISOString();

    // Auto-reset stale Sandbox connections when running in live Composio mode
    if (!mockMode && conn?.is_mock && conn.status === "connected") {
      await admin
        .from("user_supabase_connections")
        .update({
          status: "disconnected",
          composio_connected_account_id: null,
          is_mock: false,
          selected_project_ref: null,
          selected_project_name: null,
          selected_project_url: null,
          selected_project_anon_key: null,
          updated_at: nowIso,
        })
        .eq("id", conn.id);

      conn = {
        ...conn,
        status: "disconnected",
        is_mock: false,
        composio_connected_account_id: null,
        selected_project_ref: null,
        selected_project_name: null,
        selected_project_url: null,
      };
    }

    // Auto-promote a pending connection if Composio finished activating it asynchronously
    if (tier.isPaid && !mockMode && conn?.status === "pending") {
      const entityId = conn.composio_entity_id || `openmi_${auth.userId}`;
      const authConfigId = (Deno.env.get("COMPOSIO_SUPABASE_AUTH_CONFIG_ID") ?? "").trim();
      let activeId: string | null = null;
      let terminalStatus: string | null = null;

      if (conn.composio_connected_account_id) {
        const check = await verifyComposioAccountStatus(conn.composio_connected_account_id, entityId);
        if (check.ok) {
          activeId = check.id;
        } else if (["FAILED", "EXPIRED", "REVOKED", "DELETED"].includes(check.status)) {
          terminalStatus = check.status;
        }
      }

      if (!activeId) {
        activeId = await findActiveComposioAccount(entityId, authConfigId);
      }

      if (activeId) {
        await admin
          .from("user_supabase_connections")
          .update({
            composio_entity_id: entityId,
            composio_connected_account_id: activeId,
            status: "connected",
            is_mock: false,
            oauth_state_nonce: null,
            oauth_state_expires_at: null,
            connected_at: nowIso,
            updated_at: nowIso,
          })
          .eq("id", conn.id);

        conn = {
          ...conn,
          status: "connected",
          is_mock: false,
          composio_connected_account_id: activeId,
          connected_at: nowIso,
        };
      } else if (terminalStatus) {
        await admin
          .from("user_supabase_connections")
          .update({ status: "error", updated_at: nowIso })
          .eq("id", conn.id);
        conn = { ...conn, status: "error" };
      }
    }

    const safeConn = conn
      ? {
          id: conn.id,
          status: conn.status,
          is_mock: conn.is_mock,
          selected_project_ref: conn.selected_project_ref,
          selected_project_name: conn.selected_project_name,
          selected_project_url: conn.selected_project_url,
          connected_at: conn.connected_at,
        }
      : null;

    let projectBackend = null;
    let migrations: unknown[] = [];
    if (projectId) {
      const { data: backend } = await admin
        .from("builder_project_backends")
        .select(
          "project_id, connection_id, supabase_project_ref, supabase_project_name, supabase_url, supabase_anon_key, schema_snapshot, is_mock, updated_at",
        )
        .eq("project_id", projectId)
        .eq("user_id", auth.userId)
        .maybeSingle();

      if (
        backend &&
        (backend.connection_id === null ||
          (safeConn?.status === "connected" && (!backend.is_mock || mockMode)))
      ) {
        projectBackend = backend;
      }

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
      connection: safeConn,
      project_backend: projectBackend,
      migrations,
    });
  }

  // Strictly enforce Paid Pass (RM14.99 / RM29 / Ultra RM89) for all Composio / BYO DB actions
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
      .select("id, composio_connected_account_id, composio_entity_id, is_mock")
      .eq("user_id", auth.userId)
      .eq("status", "connected")
      .maybeSingle();

    if (!conn?.composio_connected_account_id) {
      return jsonResponse({ error: "not_connected", message: "Connect your Supabase account first." }, 400);
    }

    if (conn.is_mock || conn.composio_connected_account_id.startsWith("mock_ca_")) {
      await admin
        .from("user_supabase_connections")
        .update({
          status: "disconnected",
          composio_connected_account_id: null,
          is_mock: false,
          updated_at: new Date().toISOString(),
        })
        .eq("id", conn.id);
      return jsonResponse(
        {
          error: "not_connected",
          message: "Your previous Sandbox connection is invalid in live mode. Click Connect Supabase to sign in.",
        },
        400,
      );
    }

    const entityId = conn.composio_entity_id || `openmi_${auth.userId}`;
    const authConfigId = (Deno.env.get("COMPOSIO_SUPABASE_AUTH_CONFIG_ID") ?? "").trim();
    let activeAccountId = conn.composio_connected_account_id;

    const statusCheck = await verifyComposioAccountStatus(activeAccountId, entityId);
    if (!statusCheck.ok) {
      const healedId = await findActiveComposioAccount(entityId, authConfigId);
      if (healedId) {
        activeAccountId = healedId;
        await admin
          .from("user_supabase_connections")
          .update({
            composio_connected_account_id: healedId,
            updated_at: new Date().toISOString(),
          })
          .eq("id", conn.id);
      } else {
        await admin
          .from("user_supabase_connections")
          .update({ status: "error", updated_at: new Date().toISOString() })
          .eq("id", conn.id);
        return jsonResponse(
          {
            error: "connection_not_active",
            message: `Your Supabase connection is not active (status: ${statusCheck.status || "unknown"}). Please click Disconnect and reconnect your Supabase account.`,
          },
          400,
        );
      }
    }

    const res = await executeComposioTool(
      "SUPABASE_LIST_ALL_PROJECTS",
      activeAccountId,
      entityId,
      {},
    );

    let projects = res.ok
      ? normalizeSupabaseProjects(
          extractArray(res.data, ["projects", "items", "results", "data", "result", "response_data"]),
        )
      : [];

    let fallbackError: string | undefined;
    if (!res.ok || projects.length === 0) {
      const proxyRes = await executeComposioProxy(
        activeAccountId,
        entityId,
        "GET",
        "https://api.supabase.com/v1/projects",
      );
      if (proxyRes.ok) {
        const proxyProjects = normalizeSupabaseProjects(extractArray(proxyRes.data));
        if (!res.ok || proxyProjects.length > 0) {
          projects = proxyProjects;
        }
      } else {
        fallbackError = proxyRes.error;
        if (!res.ok) {
          return jsonResponse(
            { error: "composio_error", message: fallbackError || res.error },
            502,
          );
        }
      }
    }

    return jsonResponse({
      mock_mode: false,
      projects,
      ...(projects.length === 0
        ? {
            diagnostic:
              "Connected to Supabase, but 0 projects were returned for the authorized organization. Ensure you selected an organization with projects (and granted project read access) during OAuth, or connect manually below.",
          }
        : {}),
    });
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
    const rl = await checkRateLimit("composio_connect", auth.userId, 15, 3600);
    if (!rl.allowed) {
      return jsonResponse({ error: "rate_limited", message: "Too many connection attempts. Please wait and try again." }, 429);
    }
    const entityId = `openmi_${auth.userId}`;
    const nowIso = new Date().toISOString();

    if (mockMode) {
      const mockAccountId = `mock_ca_${auth.userId.slice(0, 8)}`;
      const { data: conn, error: mockErr } = await admin
        .from("user_supabase_connections")
        .upsert(
          {
            user_id: auth.userId,
            composio_entity_id: entityId,
            composio_connected_account_id: mockAccountId,
            status: "connected",
            is_mock: true,
            oauth_state_nonce: null,
            oauth_state_expires_at: null,
            connected_at: nowIso,
            updated_at: nowIso,
          },
          { onConflict: "user_id" },
        )
        .select("*")
        .single();

      if (mockErr) {
        return jsonResponse({ error: "db_error", message: mockErr.message }, 500);
      }

      return jsonResponse({
        ok: true,
        mock_mode: true,
        connected: true,
        connection: conn,
      });
    }

    const authConfigId = (Deno.env.get("COMPOSIO_SUPABASE_AUTH_CONFIG_ID") ?? "").trim();

    // Best-effort cleanup of stale non-active Composio accounts so reconnects start clean
    const { data: existingConn } = await admin
      .from("user_supabase_connections")
      .select("composio_connected_account_id, status, is_mock")
      .eq("user_id", auth.userId)
      .maybeSingle();

    if (
      existingConn?.composio_connected_account_id &&
      existingConn.status !== "connected" &&
      !existingConn.is_mock
    ) {
      await composioFetch(
        `/connected_accounts/${encodeURIComponent(existingConn.composio_connected_account_id)}`,
        { method: "DELETE" },
      ).catch(() => null);
    }

    const existingComposioAccounts = await listComposioAccountsForEntity(entityId, authConfigId);
    for (const acc of existingComposioAccounts) {
      if (acc.status !== "ACTIVE") {
        await composioFetch(`/connected_accounts/${encodeURIComponent(acc.id)}`, {
          method: "DELETE",
        }).catch(() => null);
      }
    }

    const nonce = generateNonceHex();
    const exp = Date.now() + OAUTH_STATE_TTL_MS;
    const state = await signOAuthState({ uid: auth.userId, nonce, exp });

    const callbackUrl = `${supabaseUrl.replace(/\/+$/, "")}/functions/v1/composio-supabase?action=callback&state=${encodeURIComponent(state)}`;

    const resp = await composioFetch("/connected_accounts/link", {
      method: "POST",
      body: JSON.stringify({
        auth_config_id: authConfigId,
        user_id: entityId,
        callback_url: callbackUrl,
        allow_multiple: true,
      }),
    });

    const json = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    const redirectUrl = typeof json?.redirect_url === "string" ? json.redirect_url : "";
    if (!resp.ok || !redirectUrl) {
      return jsonResponse(
        {
          error: "composio_connect_failed",
          message: extractErrorMessage(
            json,
            `Failed to initiate Composio OAuth (HTTP ${resp.status}).`,
          ),
        },
        502,
      );
    }

    const connectedAccountId =
      typeof json?.connected_account_id === "string"
        ? json.connected_account_id
        : typeof json?.id === "string"
          ? json.id
          : null;

    const { error: upsertErr } = await admin.from("user_supabase_connections").upsert(
      {
        user_id: auth.userId,
        composio_entity_id: entityId,
        composio_connected_account_id: connectedAccountId,
        status: "pending",
        is_mock: false,
        oauth_state_nonce: nonce,
        oauth_state_expires_at: new Date(exp).toISOString(),
        updated_at: nowIso,
      },
      { onConflict: "user_id" },
    );

    if (upsertErr) {
      return jsonResponse({ error: "db_error", message: upsertErr.message }, 500);
    }

    return jsonResponse({
      ok: true,
      mock_mode: false,
      redirect_url: redirectUrl,
      connected_account_id: connectedAccountId,
    });
  }

  // ── BIND PROJECT (Composio OAuth or Manual URL + Anon Key) ──
  if (action === "bind-project") {
    const rl = await checkRateLimit("composio_bind", auth.userId, 30, 3600);
    if (!rl.allowed) {
      return jsonResponse({ error: "rate_limited", message: "Too many project bind attempts. Please wait and try again." }, 429);
    }
    const projectId = String(body.project_id ?? "").trim();
    const isManual = body.manual === true;

    if (!projectId) {
      return jsonResponse(
        { error: "missing_fields", message: "project_id is required." },
        400,
      );
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(projectId)) {
      return jsonResponse(
        { error: "invalid_project_id", message: "Invalid project ID." },
        400,
      );
    }

    let projectRef = String(body.supabase_project_ref ?? "").trim();
    let targetUrl = `https://${projectRef}.supabase.co`;
    let anonKey = String(body.supabase_anon_key ?? "").trim();

    if (isManual) {
      const cred = validateManualSupabaseCredentials(
        String(body.supabase_url ?? ""),
        String(body.supabase_anon_key ?? ""),
      );
      if (!cred.ok) {
        return jsonResponse(
          { error: "invalid_supabase_credentials", message: cred.message },
          400,
        );
      }
      projectRef = cred.projectRef;
      targetUrl = cred.supabaseUrl;
      anonKey = cred.anonKey;
    } else {
      if (!projectRef) {
        return jsonResponse(
          { error: "missing_fields", message: "project_id and supabase_project_ref are required." },
          400,
        );
      }
      if (!/^[a-z0-9-]{3,64}$/i.test(projectRef)) {
        return jsonResponse(
          { error: "invalid_project_ref", message: "Invalid Supabase project reference." },
          400,
        );
      }
    }

    const projectName = String(body.supabase_project_name ?? projectRef).trim() || projectRef;

    // Enforce project ownership before reading API keys or writing backend binding
    const { data: ownedProject, error: projErr } = await admin
      .from("builder_projects")
      .select("id, user_id")
      .eq("id", projectId)
      .maybeSingle();

    if (projErr) {
      return jsonResponse({ error: "db_error", message: projErr.message }, 500);
    }
    if (ownedProject && ownedProject.user_id !== auth.userId) {
      return jsonResponse({ error: "project_not_found", message: "Project not found." }, 404);
    }
    if (!ownedProject && body.sync_local_project !== true) {
      return jsonResponse({ error: "project_not_found", message: "Project not found." }, 404);
    }

    let syncFiles: Record<string, string> = {};
    if (!ownedProject && body.project_files !== undefined) {
      if (!body.project_files || typeof body.project_files !== "object" || Array.isArray(body.project_files)) {
        return jsonResponse({ error: "invalid_files", message: "project_files must be an object map." }, 400);
      }
      const entries = Object.entries(body.project_files as Record<string, unknown>);
      if (entries.length > 50) {
        return jsonResponse({ error: "files_too_large", message: "Project exceeds 50 file limit." }, 413);
      }
      let totalChars = 0;
      for (const [path, val] of entries) {
        const content = String(val ?? "");
        totalChars += content.length;
        if (totalChars > 450_000) {
          return jsonResponse(
            { error: "files_too_large", message: "Combined project files exceed 450,000 character limit." },
            413,
          );
        }
        syncFiles[path] = content;
      }
    }

    const ensureLocalProjectSynced = async () => {
      if (ownedProject) return null;
      const safeTitle =
        typeof body.project_title === "string" && body.project_title.trim()
          ? body.project_title.trim().slice(0, 80)
          : "Untitled Project";
      const safeDescription =
        typeof body.project_description === "string"
          ? body.project_description.trim().slice(0, 500)
          : "";

      const { error: syncErr } = await admin.from("builder_projects").insert({
        id: projectId,
        user_id: auth.userId,
        title: safeTitle,
        description: safeDescription,
        files: syncFiles,
        active_version_number: Object.keys(syncFiles).length > 0 ? 1 : 0,
        is_fullstack: true,
      });

      if (syncErr) {
        if (
          syncErr.code === "23505" ||
          /duplicate key|unique constraint/i.test(syncErr.message ?? "")
        ) {
          return jsonResponse({ error: "project_not_found", message: "Project not found." }, 404);
        }
        return jsonResponse({ error: "db_error", message: syncErr.message }, 500);
      }
      return null;
    };

    if (isManual) {
      const syncFail = await ensureLocalProjectSynced();
      if (syncFail) return syncFail;

      const { data: backend, error: bindErr } = await admin
        .from("builder_project_backends")
        .upsert(
          {
            project_id: projectId,
            user_id: auth.userId,
            connection_id: null,
            supabase_project_ref: projectRef,
            supabase_project_name: projectName,
            supabase_url: targetUrl,
            supabase_anon_key: anonKey,
            is_mock: false,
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

      return jsonResponse({ ok: true, backend });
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

    if (!mockMode && (conn.is_mock || String(conn.composio_connected_account_id ?? "").startsWith("mock_ca_"))) {
      return jsonResponse(
        {
          error: "not_connected",
          message: "Your previous Sandbox connection is invalid in live mode. Please reconnect your Supabase account.",
        },
        400,
      );
    }

    const syncFail = await ensureLocalProjectSynced();
    if (syncFail) return syncFail;

    if (mockMode) {
      const found = MOCK_PROJECTS.find((p) => p.ref === projectRef) ?? MOCK_PROJECTS[0];
      targetUrl = found.supabase_url;
      anonKey = found.anon_key;
    } else if (!anonKey && conn.composio_connected_account_id) {
      const entityId = conn.composio_entity_id || `openmi_${auth.userId}`;
      const keysRes = await executeComposioTool(
        "SUPABASE_GET_PROJECT_API_KEYS",
        conn.composio_connected_account_id,
        entityId,
        { ref: projectRef },
      );

      if (keysRes.ok) {
        const keyRows = extractArray(keysRes.data, ["keys", "api_keys", "items", "results", "data", "result", "response_data"]);
        anonKey = pickSupabaseAnonKey(keyRows);
      }

      if (!anonKey) {
        const proxyKeys = await executeComposioProxy(
          conn.composio_connected_account_id,
          entityId,
          "GET",
          `https://api.supabase.com/v1/projects/${encodeURIComponent(projectRef)}/api-keys?reveal=true`,
        );
        if (proxyKeys.ok) {
          anonKey = pickSupabaseAnonKey(extractArray(proxyKeys.data));
        } else if (!keysRes.ok) {
          return jsonResponse(
            {
              error: "composio_error",
              message: proxyKeys.error || keysRes.error || "Failed to retrieve project API keys.",
            },
            502,
          );
        }
      }
    }

    if (!mockMode && !anonKey) {
      return jsonResponse(
        {
          error: "missing_anon_key",
          message: "Could not retrieve the Supabase project's anon/publishable key. You can bind it using Manual Connection below.",
        },
        502,
      );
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

  // ── UNBIND PROJECT ──
  if (action === "unbind-project") {
    const projectId = String(body.project_id ?? "").trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(projectId)) {
      return jsonResponse({ error: "invalid_project_id", message: "Invalid project ID." }, 400);
    }

    const { data: ownedProject, error: projErr } = await admin
      .from("builder_projects")
      .select("id, user_id")
      .eq("id", projectId)
      .maybeSingle();

    if (projErr) {
      return jsonResponse({ error: "db_error", message: projErr.message }, 500);
    }
    if (ownedProject && ownedProject.user_id !== auth.userId) {
      return jsonResponse({ error: "project_not_found", message: "Project not found." }, 404);
    }

    const { error: delErr } = await admin
      .from("builder_project_backends")
      .delete()
      .eq("project_id", projectId)
      .eq("user_id", auth.userId);

    if (delErr) {
      return jsonResponse({ error: "db_error", message: delErr.message }, 500);
    }

    await admin
      .from("builder_projects")
      .update({ is_fullstack: false, updated_at: new Date().toISOString() })
      .eq("id", projectId)
      .eq("user_id", auth.userId);

    return jsonResponse({ ok: true });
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

    if (mockMode) {
      const existingSchema = Array.isArray(backend.schema_snapshot) ? backend.schema_snapshot : [];
      const mergedSchema = [
        ...existingSchema,
        ...lint.tablesCreated.map((t) => ({
          table: t,
          rls_enabled: !lint.blockedReasons.some((r) => r.includes(`"${t}"`)),
          created_at: new Date().toISOString(),
        })),
      ];

      await admin
        .from("builder_project_backends")
        .update({ schema_snapshot: mergedSchema, updated_at: new Date().toISOString() })
        .eq("project_id", projectId)
        .eq("user_id", auth.userId);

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

    if (backend.connection_id === null) {
      return jsonResponse(
        {
          error: "manual_backend_sql",
          message:
            "1-click SQL execution requires Composio OAuth. Copy the SQL into your Supabase SQL Editor, or connect Supabase via Composio in the Database tab.",
        },
        400,
      );
    }

    if (backend.is_mock) {
      return jsonResponse(
        {
          error: "not_connected",
          message: "Sandbox backend binding is inactive in live mode. Reconnect your Supabase account.",
        },
        400,
      );
    }

    const conn = backend.user_supabase_connections as {
      status?: string;
      is_mock?: boolean;
      composio_connected_account_id?: string;
      composio_entity_id?: string;
    } | null;

    if (
      conn?.status !== "connected" ||
      conn?.is_mock ||
      !conn?.composio_connected_account_id ||
      conn.composio_connected_account_id.startsWith("mock_ca_") ||
      !conn?.composio_entity_id
    ) {
      return jsonResponse({ error: "not_connected", message: "Composio connection expired. Please reconnect." }, 400);
    }

    let execRes = await executeComposioTool(
      "SUPABASE_BETA_RUN_SQL_QUERY",
      conn.composio_connected_account_id,
      conn.composio_entity_id,
      {
        ref: backend.supabase_project_ref,
        query: sql,
      },
    );

    if (!execRes.ok && isComposioToolOrVersionError(execRes.error, execRes.status)) {
      execRes = await executeComposioProxy(
        conn.composio_connected_account_id,
        conn.composio_entity_id,
        "POST",
        `https://api.supabase.com/v1/projects/${encodeURIComponent(backend.supabase_project_ref)}/database/query`,
        { query: sql },
      );
    }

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
    const schemaSql = `SELECT tablename AS table, rowsecurity AS rls_enabled FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename;`;
    let schemaRes = await executeComposioTool(
      "SUPABASE_BETA_RUN_SQL_QUERY",
      conn.composio_connected_account_id,
      conn.composio_entity_id,
      {
        ref: backend.supabase_project_ref,
        query: schemaSql,
      },
    );
    if (!schemaRes.ok && isComposioToolOrVersionError(schemaRes.error, schemaRes.status)) {
      schemaRes = await executeComposioProxy(
        conn.composio_connected_account_id,
        conn.composio_entity_id,
        "POST",
        `https://api.supabase.com/v1/projects/${encodeURIComponent(backend.supabase_project_ref)}/database/query`,
        { query: schemaSql },
      );
    }

    const extractedSchema = schemaRes.ok
      ? extractArray(schemaRes.data, ["rows", "result", "data", "response_data", "items"])
      : [];
    const schemaSnapshot = extractedSchema.length > 0 ? extractedSchema : backend.schema_snapshot;

    await admin
      .from("builder_project_backends")
      .update({ schema_snapshot: schemaSnapshot, updated_at: new Date().toISOString() })
      .eq("project_id", projectId)
      .eq("user_id", auth.userId);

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
    const rl = await checkRateLimit("composio_disconnect", auth.userId, 15, 3600);
    if (!rl.allowed) {
      return jsonResponse({ error: "rate_limited", message: "Too many disconnect requests. Please wait and try again." }, 429);
    }
    const nowIso = new Date().toISOString();
    const entityId = `openmi_${auth.userId}`;
    const authConfigId = (Deno.env.get("COMPOSIO_SUPABASE_AUTH_CONFIG_ID") ?? "").trim();

    const { data: existingConn } = await admin
      .from("user_supabase_connections")
      .select("id, composio_connected_account_id, is_mock")
      .eq("user_id", auth.userId)
      .maybeSingle();

    if (!mockMode) {
      const idsToDelete = new Set<string>();
      if (existingConn && !existingConn.is_mock && existingConn.composio_connected_account_id) {
        idsToDelete.add(existingConn.composio_connected_account_id);
      }
      const listed = await listComposioAccountsForEntity(entityId, authConfigId);
      for (const acc of listed) {
        idsToDelete.add(acc.id);
      }
      for (const accId of idsToDelete) {
        await composioFetch(`/connected_accounts/${encodeURIComponent(accId)}`, {
          method: "DELETE",
        }).catch(() => null);
      }
    }

    await admin
      .from("user_supabase_connections")
      .update({
        status: "disconnected",
        composio_connected_account_id: null,
        oauth_state_nonce: null,
        oauth_state_expires_at: null,
        selected_project_ref: null,
        selected_project_name: null,
        selected_project_url: null,
        selected_project_anon_key: null,
        updated_at: nowIso,
      })
      .eq("user_id", auth.userId);

    // Only remove Composio-linked project backends (preserve manual URL + Anon Key bindings)
    const { data: composioBackends } = await admin
      .from("builder_project_backends")
      .select("project_id")
      .eq("user_id", auth.userId)
      .not("connection_id", "is", null);

    const composioProjectIds = (composioBackends ?? [])
      .map((row: { project_id?: string | null }) => String(row.project_id ?? "").trim())
      .filter(Boolean);

    await admin
      .from("builder_project_backends")
      .delete()
      .eq("user_id", auth.userId)
      .not("connection_id", "is", null);

    if (composioProjectIds.length > 0) {
      await admin
        .from("builder_projects")
        .update({ is_fullstack: false, updated_at: nowIso })
        .eq("user_id", auth.userId)
        .in("id", composioProjectIds);
    }

    return jsonResponse({ ok: true });
  }

  return jsonResponse({ error: "unknown_action" }, 400);
});
