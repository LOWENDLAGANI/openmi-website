import {
  BUILDER_CHAT_ENDPOINT,
  BUILDER_PUBLISH_ENDPOINT,
  COMPOSIO_SUPABASE_ENDPOINT,
  CREDITS_ENDPOINT,
} from "./supabase";
import type {
  ComposioStatusResponse,
  CreditsStatus,
  ProjectBackendBinding,
  ProjectFiles,
  PublishedSite,
  SupabaseProjectOption,
} from "./types";

export function extractApiError(payload: unknown, fallback: string): string {
  if (typeof payload === "string" && payload.trim()) {
    return payload.trim();
  }
  if (!payload || typeof payload !== "object") {
    return fallback;
  }

  const obj = payload as Record<string, unknown>;

  if (typeof obj.message === "string" && obj.message.trim()) {
    const fix =
      typeof obj.suggested_fix === "string" && obj.suggested_fix.trim()
        ? ` (${obj.suggested_fix.trim()})`
        : "";
    return `${obj.message.trim()}${fix}`;
  }
  if (obj.message && typeof obj.message === "object") {
    const nested = extractApiError(obj.message, "");
    if (nested) return nested;
  }

  if (typeof obj.error === "string" && obj.error.trim()) {
    return obj.error.trim();
  }
  if (obj.error && typeof obj.error === "object") {
    const nested = extractApiError(obj.error, "");
    if (nested) return nested;
  }

  if (typeof obj.detail === "string" && obj.detail.trim()) {
    return obj.detail.trim();
  }
  if (obj.detail && typeof obj.detail === "object") {
    const nested = extractApiError(obj.detail, "");
    if (nested) return nested;
  }

  try {
    const serialized = JSON.stringify(payload);
    if (serialized && serialized !== "{}" && serialized !== "[]") {
      return serialized.slice(0, 300);
    }
  } catch {
    // ignore
  }
  return fallback;
}

export interface StreamBuilderChatOptions {
  accessToken: string;
  projectId: string;
  prompt: string;
  model?: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  files: ProjectFiles;
  autoFixError?: { message: string; stack?: string; source?: string } | null;
  supabaseBackend?: ProjectBackendBinding | null;
  signal?: AbortSignal;
  onStatus?: (msg: string) => void;
  onTextDelta?: (delta: string) => void;
  onFileUpdate?: (path: string, content: string) => void;
  onSqlProposal?: (title: string, sql: string) => void;
  onWarning?: (msg: string, code?: string, truncatedFiles?: string[]) => void;
}

export async function streamBuilderChat(opts: StreamBuilderChatOptions): Promise<{
  filesUpdated: number;
  sqlProposals: number;
  truncated: boolean;
  truncatedFiles: string[];
}> {
  const resp = await fetch(BUILDER_CHAT_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${opts.accessToken}`,
    },
    signal: opts.signal,
    body: JSON.stringify({
      project_id: opts.projectId,
      model: opts.model || undefined,
      prompt: opts.prompt,
      messages: opts.messages,
      files: opts.files,
      auto_fix_error: opts.autoFixError ?? null,
      supabase_backend: opts.supabaseBackend
        ? {
            project_ref: opts.supabaseBackend.supabase_project_ref,
            supabase_url: opts.supabaseBackend.supabase_url,
            supabase_anon_key: opts.supabaseBackend.supabase_anon_key,
            schema_snapshot: opts.supabaseBackend.schema_snapshot,
          }
        : null,
    }),
  });

  if (!resp.ok || !resp.body) {
    const errJson = await resp.json().catch(() => ({}));
    throw new Error(extractApiError(errJson, `Generation failed (HTTP ${resp.status})`));
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let filesUpdated = 0;
  let sqlProposals = 0;
  let truncated = false;
  let truncatedFiles: string[] = [];

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const raw of lines) {
        const line = raw.trim();
        if (!line.startsWith("data:")) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr) continue;
        let ev: Record<string, unknown>;
        try {
          ev = JSON.parse(dataStr);
        } catch {
          continue;
        }

        if (ev.type === "status" && typeof ev.message === "string") {
          opts.onStatus?.(ev.message);
        } else if (ev.type === "text_delta" && typeof ev.text === "string") {
          opts.onTextDelta?.(ev.text);
        } else if (ev.type === "file_update" && typeof ev.path === "string" && typeof ev.content === "string") {
          filesUpdated += 1;
          opts.onFileUpdate?.(ev.path, ev.content);
        } else if (ev.type === "sql_proposal" && typeof ev.sql === "string") {
          sqlProposals += 1;
          opts.onSqlProposal?.(String(ev.title ?? "Database Migration"), ev.sql);
        } else if (ev.type === "warning" && typeof ev.message === "string") {
          const warnFiles = Array.isArray(ev.truncated_files) ? ev.truncated_files.map(String) : [];
          if (ev.code === "output_truncated") {
            truncated = true;
            truncatedFiles = warnFiles;
          }
          opts.onWarning?.(
            ev.message,
            typeof ev.code === "string" ? ev.code : undefined,
            warnFiles,
          );
        } else if (ev.type === "done") {
          if (ev.truncated === true) truncated = true;
          if (Array.isArray(ev.truncated_files) && ev.truncated_files.length > 0) {
            truncatedFiles = ev.truncated_files.map(String);
          }
        } else if (ev.type === "error") {
          throw new Error(extractApiError(ev, String(ev.code ?? "Generation error")));
        }
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }

  return { filesUpdated, sqlProposals, truncated, truncatedFiles };
}

export async function fetchCreditsStatus(accessToken: string): Promise<CreditsStatus> {
  const resp = await fetch(CREDITS_ENDPOINT, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!resp.ok) {
    return { tier: "free", is_paid: false, is_ultra: false, quota_remaining: 0, quota_percent: 0 };
  }
  const c = await resp.json().catch(() => ({}));
  const isUltra = Boolean(c.is_ultra);
  const isPaid = isUltra || Boolean(c.is_paid);
  const hasPaid = Boolean(c.has_paid);
  const passTotal = Number(c.pass_quota_total ?? c.daily_quota_limit ?? 0);
  const passRem = Number(c.pass_quota_remaining ?? Math.max(0, (c.daily_quota_limit ?? 0) - (c.daily_quota_used ?? 0)));
  const wallet = Number(c.quota_wallet ?? 0);
  const starterQuota = Number(c.free_starter_quota ?? 1_000_000);
  const debtUnits = Number(c.debt_units ?? 0);

  let quotaPercent = 0;
  if (isPaid && passTotal > 0) {
    quotaPercent = Math.max(0, Math.min(100, Math.round((Math.max(0, passRem) / Math.max(1, passTotal)) * 100)));
  } else if (!hasPaid) {
    quotaPercent = Math.max(0, Math.min(100, Math.round((Math.max(0, wallet) / Math.max(1, starterQuota)) * 100)));
  } else {
    quotaPercent = wallet > 0 && debtUnits === 0 ? 100 : 0;
  }

  const tier: CreditsStatus["tier"] = isUltra
    ? "ultra"
    : isPaid
      ? "paid"
      : hasPaid && wallet > 0
        ? "quota"
        : "free";

  return {
    tier,
    is_paid: isPaid || (hasPaid && wallet > 0),
    is_ultra: isUltra,
    paid_until: c.paid_until ?? null,
    ultra_until: c.ultra_until ?? null,
    quota_remaining: Math.max(0, (isPaid ? passRem : 0) + wallet),
    quota_percent: quotaPercent,
  };
}

export class ApiRequestError extends Error {
  status: number;
  code?: string;
  captchaRequired?: boolean;
  errorCodes?: string[];

  constructor(
    message: string,
    opts: {
      status: number;
      code?: string;
      captchaRequired?: boolean;
      errorCodes?: string[];
    },
  ) {
    super(message);
    this.name = "ApiRequestError";
    this.status = opts.status;
    this.code = opts.code;
    this.captchaRequired = opts.captchaRequired;
    this.errorCodes = opts.errorCodes;
  }
}

export interface PublishConfig {
  captcha_enabled: boolean;
  turnstile_site_key: string | null;
}

export async function fetchPublishConfig(): Promise<PublishConfig> {
  let resp: Response;
  try {
    resp = await fetch(`${BUILDER_PUBLISH_ENDPOINT}?action=config`, { cache: "no-store" });
  } catch (err) {
    throw new ApiRequestError(
      err instanceof Error ? `Could not load verification settings: ${err.message}` : "Could not load verification settings.",
      { status: 0, code: "network_error" },
    );
  }
  const json = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    throw new ApiRequestError(
      extractApiError(json, `Could not load publish verification settings (HTTP ${resp.status}).`),
      {
        status: resp.status,
        code: typeof json.error === "string" ? json.error : undefined,
      },
    );
  }
  return {
    captcha_enabled: Boolean(json?.captcha_enabled),
    turnstile_site_key:
      typeof json?.turnstile_site_key === "string" && json.turnstile_site_key.trim()
        ? json.turnstile_site_key.trim()
        : null,
  };
}

export async function checkSlugAvailability(slug: string, projectId?: string): Promise<{
  available: boolean;
  slug: string;
  url?: string;
  error?: string | null;
}> {
  const params = new URLSearchParams({ action: "check-slug", slug });
  if (projectId) params.set("project_id", projectId);
  const resp = await fetch(`${BUILDER_PUBLISH_ENDPOINT}?${params.toString()}`);
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(extractApiError(json, "Could not check slug availability"));
  }
  return json;
}

export async function publishProjectSite(
  accessToken: string,
  payload: {
    project_id: string;
    slug: string;
    title: string;
    files: ProjectFiles;
    remix_enabled: boolean;
    turnstile_token?: string;
  },
): Promise<{ ok: boolean; site: PublishedSite; url: string; warnings?: string[] }> {
  const resp = await fetch(BUILDER_PUBLISH_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ action: "publish", ...payload }),
  });
  const json = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    throw new ApiRequestError(extractApiError(json, "Publish failed"), {
      status: resp.status,
      code: typeof json.error === "string" ? json.error : undefined,
      captchaRequired: Boolean(json.captcha_required || json.error === "captcha_failed"),
      errorCodes: Array.isArray(json.error_codes) ? json.error_codes.map(String) : undefined,
    });
  }
  return json as unknown as { ok: boolean; site: PublishedSite; url: string; warnings?: string[] };
}

export async function unpublishProjectSite(accessToken: string, projectId: string): Promise<void> {
  const resp = await fetch(BUILDER_PUBLISH_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ action: "unpublish", project_id: projectId }),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(extractApiError(json, "Unpublish failed"));
}

export async function remixPublishedSite(
  accessToken: string,
  slug: string,
): Promise<{ ok: boolean; project: { id: string; title: string; files: ProjectFiles; remixed_from_slug: string } }> {
  const resp = await fetch(BUILDER_PUBLISH_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ action: "remix", slug }),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(extractApiError(json, "Remix failed"));
  return json;
}

export async function fetchComposioStatus(
  accessToken: string,
  projectId?: string,
): Promise<ComposioStatusResponse> {
  const params = new URLSearchParams({ action: "status" });
  if (projectId) params.set("project_id", projectId);
  const resp = await fetch(`${COMPOSIO_SUPABASE_ENDPOINT}?${params.toString()}`, {
    cache: "no-store",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(extractApiError(json, "Failed to load database status"));
  return json;
}

export async function initiateComposioConnect(accessToken: string): Promise<{
  ok: boolean;
  mock_mode: boolean;
  connected?: boolean;
  redirect_url?: string;
}> {
  const resp = await fetch(COMPOSIO_SUPABASE_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ action: "connect" }),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(extractApiError(json, "Failed to connect Supabase"));
  return json;
}

export async function fetchUserSupabaseProjects(accessToken: string): Promise<{
  mock_mode: boolean;
  projects: SupabaseProjectOption[];
  diagnostic?: string | null;
}> {
  const resp = await fetch(`${COMPOSIO_SUPABASE_ENDPOINT}?action=projects`, {
    cache: "no-store",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(extractApiError(json, "Failed to list Supabase projects"));
  return json;
}

export async function bindSupabaseProject(
  accessToken: string,
  payload: {
    project_id: string;
    manual?: boolean;
    supabase_url?: string;
    supabase_project_ref?: string;
    supabase_project_name?: string;
    supabase_anon_key?: string;
    project_title?: string;
    project_description?: string;
    project_files?: ProjectFiles;
    sync_local_project?: boolean;
  },
): Promise<{ ok: boolean; backend: ProjectBackendBinding }> {
  const resp = await fetch(COMPOSIO_SUPABASE_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ action: "bind-project", ...payload }),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(extractApiError(json, "Failed to bind Supabase project"));
  return json;
}

export async function unbindSupabaseProject(
  accessToken: string,
  projectId: string,
): Promise<void> {
  const resp = await fetch(COMPOSIO_SUPABASE_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ action: "unbind-project", project_id: projectId }),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(extractApiError(json, "Failed to unbind Supabase project"));
}

export async function executeSqlMigration(
  accessToken: string,
  projectId: string,
  sql: string,
): Promise<{
  ok: boolean;
  mock_mode: boolean;
  warnings: string[];
  tables_created: string[];
  schema_snapshot: Array<{ table: string; rls_enabled?: boolean }>;
}> {
  const resp = await fetch(COMPOSIO_SUPABASE_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ action: "execute-sql", project_id: projectId, sql }),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(extractApiError(json, "SQL migration failed"));
  return json;
}

export async function disconnectComposioSupabase(accessToken: string): Promise<void> {
  const resp = await fetch(COMPOSIO_SUPABASE_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ action: "disconnect" }),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(extractApiError(json, "Disconnect failed"));
}
