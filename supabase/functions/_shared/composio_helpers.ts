// Runtime-agnostic helpers for Composio <-> Supabase integration.
// Shared between the composio-supabase Edge Function and Vitest unit tests.

export interface NormalizedSupabaseProject {
  ref: string;
  name: string;
  region: string;
  status: string;
  supabase_url: string;
}

const DEFAULT_ARRAY_KEYS = [
  "projects",
  "items",
  "results",
  "records",
  "rows",
  "keys",
  "api_keys",
  "data",
  "result",
  "response_data",
  "response",
  "body",
  "details",
  "payload",
  "output",
  "list",
  "value",
];

const DEFAULT_NESTED_KEYS = [
  "data",
  "result",
  "response_data",
  "response",
  "body",
  "details",
  "payload",
  "output",
];

function tryParseJsonString(val: unknown): unknown {
  if (typeof val !== "string") return val;
  const trimmed = val.trim();
  if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) {
    return val;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return val;
  }
}

export function extractArray(
  data: unknown,
  preferredKeys: string[] = [],
  maxDepth = 6,
): Array<Record<string, unknown>> {
  const seen = new WeakSet<object>();

  function walk(node: unknown, depth: number): Array<Record<string, unknown>> {
    if (depth < 0) return [];
    const parsed = tryParseJsonString(node);

    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is Record<string, unknown> =>
          Boolean(item && typeof item === "object" && !Array.isArray(item)),
      );
    }

    if (!parsed || typeof parsed !== "object") {
      return [];
    }

    if (seen.has(parsed)) return [];
    seen.add(parsed);

    const obj = parsed as Record<string, unknown>;
    const candidateKeys = Array.from(new Set([...preferredKeys, ...DEFAULT_ARRAY_KEYS]));

    // 1. Check direct array values (or JSON-stringified arrays) on preferred & known keys
    for (const key of candidateKeys) {
      if (!(key in obj)) continue;
      const val = tryParseJsonString(obj[key]);
      if (Array.isArray(val)) {
        const rows = val.filter(
          (item): item is Record<string, unknown> =>
            Boolean(item && typeof item === "object" && !Array.isArray(item)),
        );
        if (rows.length > 0) return rows;
      }
    }

    // 2. Recurse into known wrapper object keys
    for (const key of DEFAULT_NESTED_KEYS) {
      if (!(key in obj)) continue;
      const val = tryParseJsonString(obj[key]);
      if (val && typeof val === "object") {
        const inner = walk(val, depth - 1);
        if (inner.length > 0) return inner;
      }
    }

    // 3. Fallback: inspect any remaining object/array/JSON-string properties
    const checked = new Set([...candidateKeys, ...DEFAULT_NESTED_KEYS]);
    for (const [key, rawVal] of Object.entries(obj)) {
      if (checked.has(key)) continue;
      const val = tryParseJsonString(rawVal);
      if (val && typeof val === "object") {
        const inner = walk(val, depth - 1);
        if (inner.length > 0) return inner;
      }
    }

    return [];
  }

  return walk(data, maxDepth);
}

export function normalizeSupabaseProjects(
  rawList: Array<Record<string, unknown>>,
): NormalizedSupabaseProject[] {
  const seenRefs = new Set<string>();
  const projects: NormalizedSupabaseProject[] = [];

  for (const p of rawList) {
    const ref = String(p.ref ?? p.id ?? p.project_ref ?? p.slug ?? "").trim();
    if (!ref || !/^[a-z0-9-]{3,64}$/i.test(ref)) continue;
    const refKey = ref.toLowerCase();
    if (seenRefs.has(refKey)) continue;
    seenRefs.add(refKey);

    const rawUrl = typeof p.supabase_url === "string" ? p.supabase_url.trim() : "";
    const name = String(p.name ?? ref).trim() || ref;
    projects.push({
      ref,
      name,
      region: String(p.region ?? "").trim(),
      status: String(p.status ?? "ACTIVE_HEALTHY").trim() || "ACTIVE_HEALTHY",
      supabase_url: rawUrl || `https://${ref}.supabase.co`,
    });
  }

  return projects;
}

export function pickSupabaseAnonKey(keyRows: Array<Record<string, unknown>>): string {
  const nonSecret = keyRows.filter((k) => {
    const name = String(k.name ?? "").trim().toLowerCase();
    const type = String(k.type ?? "").trim().toLowerCase();
    const val = String(k.api_key ?? k.key ?? k.value ?? "").trim();
    if (name === "service_role" || type === "secret" || /^sb_secret_/i.test(val)) {
      return false;
    }
    return true;
  });

  const match =
    nonSecret.find((k) => {
      const name = String(k.name ?? "").trim().toLowerCase();
      const type = String(k.type ?? "").trim().toLowerCase();
      const val = String(k.api_key ?? k.key ?? k.value ?? "").trim();
      return (
        type === "publishable" ||
        name === "publishable" ||
        name === "anon" ||
        val.startsWith("sb_publishable_")
      );
    }) ?? null;

  if (!match) return "";
  return String(match.api_key ?? match.key ?? match.value ?? "").trim();
}

export interface ParsedOAuthCallback {
  state: string;
  status: string;
  error: string;
  connectedAccountId: string;
}

export function parseOAuthCallbackParams(url: URL): ParsedOAuthCallback {
  let state = (url.searchParams.get("state") ?? "").trim();
  let extraParams: URLSearchParams | null = null;

  const qIdx = state.indexOf("?");
  if (qIdx !== -1) {
    const querySuffix = state.slice(qIdx + 1);
    state = state.slice(0, qIdx).trim();
    extraParams = new URLSearchParams(querySuffix);
  }

  const readParam = (name: string): string => {
    const direct = url.searchParams.get(name);
    if (direct !== null && direct.trim()) return direct.trim();
    const fallback = extraParams?.get(name);
    return fallback ? fallback.trim() : "";
  };

  const status = (readParam("status") || "connected").toLowerCase();
  const error = readParam("error") || readParam("error_description");
  const connectedAccountId =
    readParam("connected_account_id") ||
    readParam("connectedAccountId") ||
    readParam("connection_id");

  return { state, status, error, connectedAccountId };
}

function decodeBase64UrlToUtf8(input: string): string | null {
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

export type ManualCredentialValidationResult =
  | { ok: true; projectRef: string; supabaseUrl: string; anonKey: string }
  | { ok: false; message: string };

export function validateManualSupabaseCredentials(
  rawUrl: string,
  rawKey: string,
): ManualCredentialValidationResult {
  const trimmedUrl = String(rawUrl ?? "").trim();
  const match = /^https:\/\/([a-z0-9-]{3,64})\.supabase\.co\/?$/i.exec(trimmedUrl);
  if (!match) {
    return {
      ok: false,
      message: "Supabase URL must look like https://<project-ref>.supabase.co",
    };
  }

  const projectRef = match[1].toLowerCase();
  const supabaseUrl = `https://${projectRef}.supabase.co`;

  const anonKey = String(rawKey ?? "").trim();
  if (!anonKey || anonKey.length < 20 || /\s/.test(anonKey)) {
    return {
      ok: false,
      message: "Enter a valid Supabase anon or publishable API key (at least 20 characters, no spaces).",
    };
  }

  if (/^sb_secret_/i.test(anonKey)) {
    return {
      ok: false,
      message:
        "Do not paste a secret (sb_secret_...) key. Only use your public anon or sb_publishable_ key.",
    };
  }

  const jwtParts = anonKey.split(".");
  if (jwtParts.length === 3) {
    const decoded = decodeBase64UrlToUtf8(jwtParts[1]);
    if (decoded) {
      try {
        const claims = JSON.parse(decoded) as { role?: unknown };
        if (typeof claims?.role === "string" && claims.role.toLowerCase() === "service_role") {
          return {
            ok: false,
            message:
              "Do not paste a service_role key. Only use your public anon or publishable key.",
          };
        }
      } catch {
        // ignore non-JSON middle segment
      }
    }
  }

  return { ok: true, projectRef, supabaseUrl, anonKey };
}
