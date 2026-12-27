// Shared client version enforcement guard for Openmi Supabase Edge Functions.
// Reads minimum versions and force-update flags from public.app_settings (id = 1)
// with a short in-memory TTL cache and rejects outdated or legacy headerless
// Android / CLI / Desktop clients with HTTP 426 Upgrade Required.

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isOriginAllowed, jsonResponse } from "./cors.ts";

export type ClientPlatform = "android" | "cli" | "desktop" | "web" | "unknown";

export interface VersionPolicy {
  min_app_version: string;
  force_update: boolean;
  min_cli_version: string;
  cli_force_update: boolean;
  min_desktop_version: string;
  desktop_force_update: boolean;
  version_block_message: string;
}

export interface VersionCheckResult {
  allowed: boolean;
  platform: ClientPlatform;
  current_version: string;
  min_version: string;
  force_update: boolean;
  reason: "ok" | "version_outdated" | "missing_version_header";
  download_url: string;
  message: string;
}

const DOWNLOAD_URL = "https://www.openmi.space/download";
const POLICY_CACHE_TTL_MS = 15_000;

let cachedPolicy: { value: VersionPolicy; expiresAt: number } | null = null;

export function normalizePlatform(raw: string | null | undefined): ClientPlatform {
  const value = String(raw ?? "").trim().toLowerCase();
  if (value === "android" || value === "mobile") return "android";
  if (value === "cli" || value === "tui" || value === "terminal") return "cli";
  if (value === "desktop" || value === "windows" || value === "macos") return "desktop";
  if (value === "web" || value === "browser" || value === "website") return "web";
  return "unknown";
}

export function compareSemver(a: string | null | undefined, b: string | null | undefined): number | null {
  const rawA = String(a ?? "").trim().replace(/^[vV]+/, "").split("+")[0];
  const rawB = String(b ?? "").trim().replace(/^[vV]+/, "").split("+")[0];
  if (!rawA || !rawB) return null;

  const dashA = rawA.indexOf("-");
  const dashB = rawB.indexOf("-");
  const coreA = dashA >= 0 ? rawA.slice(0, dashA) : rawA;
  const coreB = dashB >= 0 ? rawB.slice(0, dashB) : rawB;
  const preA = dashA >= 0 ? rawA.slice(dashA + 1) : "";
  const preB = dashB >= 0 ? rawB.slice(dashB + 1) : "";

  if (!/^\d+(\.\d+){0,3}$/.test(coreA) || !/^\d+(\.\d+){0,3}$/.test(coreB)) {
    return null;
  }

  const partsA = coreA.split(".").map((n) => Number.parseInt(n, 10));
  const partsB = coreB.split(".").map((n) => Number.parseInt(n, 10));
  const maxLen = Math.max(partsA.length, partsB.length);

  for (let i = 0; i < maxLen; i++) {
    const numA = partsA[i] ?? 0;
    const numB = partsB[i] ?? 0;
    if (numA < numB) return -1;
    if (numA > numB) return 1;
  }

  if (!preA && preB) return 1;
  if (preA && !preB) return -1;
  if (preA < preB) return -1;
  if (preA > preB) return 1;
  return 0;
}

export function extractClientFromRequest(req: Request): {
  platform: ClientPlatform;
  version: string;
} {
  const headerPlatform = normalizePlatform(req.headers.get("x-openmi-client"));
  const headerVersion = (req.headers.get("x-openmi-version") ?? "").trim().slice(0, 40);

  if (headerPlatform !== "unknown") {
    return { platform: headerPlatform, version: headerVersion };
  }

  // Requests coming from the official website in a browser send Origin (openmi.space).
  const origin = (req.headers.get("origin") ?? "").trim();
  if (origin && isOriginAllowed(origin)) {
    return { platform: "web", version: headerVersion };
  }

  // Best-effort inference from User-Agent for legacy clients so error messages name the right platform.
  const ua = (req.headers.get("user-agent") ?? "").trim();
  const androidMatch = ua.match(/Openmi-Android\/([0-9][0-9A-Za-z.+-]*)/i);
  if (androidMatch) {
    return { platform: "android", version: headerVersion || androidMatch[1] };
  }
  const cliMatch = ua.match(/Openmi-CLI\/([0-9][0-9A-Za-z.+-]*)/i);
  if (cliMatch) {
    return { platform: "cli", version: headerVersion || cliMatch[1] };
  }
  if (/okhttp|android/i.test(ua)) {
    return { platform: "android", version: headerVersion };
  }
  if (/openmi|bun\/|node\/|reqwest|rust/i.test(ua)) {
    return { platform: "cli", version: headerVersion };
  }

  return { platform: "unknown", version: headerVersion };
}

export function evaluateClientVersion(
  policy: VersionPolicy,
  platform: ClientPlatform,
  version: string,
): VersionCheckResult {
  const customMsg = policy.version_block_message.trim();
  const minAndroid = policy.min_app_version.trim();
  const minCli = policy.min_cli_version.trim();
  const minDesktop = policy.min_desktop_version.trim();

  if (platform === "web") {
    return {
      allowed: true,
      platform: "web",
      current_version: version,
      min_version: "",
      force_update: false,
      reason: "ok",
      download_url: DOWNLOAD_URL,
      message: "",
    };
  }

  let minVersion = "";
  let enforced = false;

  if (platform === "android") {
    minVersion = minAndroid;
    enforced = Boolean(policy.force_update && minAndroid);
  } else if (platform === "cli") {
    minVersion = minCli;
    enforced = Boolean(policy.cli_force_update && minCli);
  } else if (platform === "desktop") {
    minVersion = minDesktop;
    enforced = Boolean(policy.desktop_force_update && minDesktop);
  } else {
    // Legacy headerless client without a recognizable platform.
    // Block when Android or CLI enforcement is active.
    const anyEnforced = Boolean((policy.force_update && minAndroid) || (policy.cli_force_update && minCli));
    if (anyEnforced) {
      return {
        allowed: false,
        platform: "unknown",
        current_version: version,
        min_version: minAndroid || minCli,
        force_update: true,
        reason: "missing_version_header",
        download_url: DOWNLOAD_URL,
        message:
          customMsg ||
          `Your Openmi client version is outdated and no longer supported. Please update to the latest version at ${DOWNLOAD_URL}`,
      };
    }
    return {
      allowed: true,
      platform: "unknown",
      current_version: version,
      min_version: "",
      force_update: false,
      reason: "ok",
      download_url: DOWNLOAD_URL,
      message: "",
    };
  }

  if (!enforced) {
    return {
      allowed: true,
      platform,
      current_version: version,
      min_version: minVersion,
      force_update: false,
      reason: "ok",
      download_url: DOWNLOAD_URL,
      message: "",
    };
  }

  const cmp = compareSemver(version, minVersion);
  if (cmp === null) {
    return {
      allowed: false,
      platform,
      current_version: version,
      min_version: minVersion,
      force_update: true,
      reason: "missing_version_header",
      download_url: DOWNLOAD_URL,
      message:
        customMsg ||
        `Your Openmi ${platform.toUpperCase()} version could not be verified. Minimum required version is v${minVersion}. Please update at ${DOWNLOAD_URL}`,
    };
  }

  if (cmp < 0) {
    const cleanVer = version.replace(/^[vV]+/, "");
    return {
      allowed: false,
      platform,
      current_version: version,
      min_version: minVersion,
      force_update: true,
      reason: "version_outdated",
      download_url: DOWNLOAD_URL,
      message:
        customMsg ||
        `Openmi ${platform.toUpperCase()} v${cleanVer} is no longer supported. Minimum required version is v${minVersion}. Please update to continue.`,
    };
  }

  return {
    allowed: true,
    platform,
    current_version: version,
    min_version: minVersion,
    force_update: true,
    reason: "ok",
    download_url: DOWNLOAD_URL,
    message: "",
  };
}

export async function fetchVersionPolicy(
  admin: SupabaseClient,
  opts?: { bypassCache?: boolean },
): Promise<VersionPolicy> {
  const now = Date.now();
  if (!opts?.bypassCache && cachedPolicy && cachedPolicy.expiresAt > now) {
    return cachedPolicy.value;
  }

  const { data, error } = await admin
    .from("app_settings")
    .select(
      "min_app_version, force_update, min_cli_version, cli_force_update, min_desktop_version, desktop_force_update, version_block_message",
    )
    .eq("id", 1)
    .maybeSingle();

  if (error || !data) {
    // Fail open if columns aren't migrated yet or settings row is temporarily unreachable.
    return {
      min_app_version: "",
      force_update: false,
      min_cli_version: "",
      cli_force_update: false,
      min_desktop_version: "",
      desktop_force_update: false,
      version_block_message: "",
    };
  }

  const row = data as Record<string, unknown>;
  const policy: VersionPolicy = {
    min_app_version: String(row.min_app_version ?? "").trim(),
    force_update: Boolean(row.force_update),
    min_cli_version: String(row.min_cli_version ?? "").trim(),
    cli_force_update: Boolean(row.cli_force_update),
    min_desktop_version: String(row.min_desktop_version ?? "").trim(),
    desktop_force_update: Boolean(row.desktop_force_update),
    version_block_message: String(row.version_block_message ?? "").trim(),
  };

  cachedPolicy = { value: policy, expiresAt: now + POLICY_CACHE_TTL_MS };
  return policy;
}

export async function enforceClientVersion(
  admin: SupabaseClient,
  req: Request,
): Promise<{ allowed: true; result: VersionCheckResult } | { allowed: false; result: VersionCheckResult; response: Response }> {
  const { platform, version } = extractClientFromRequest(req);
  const policy = await fetchVersionPolicy(admin);
  const result = evaluateClientVersion(policy, platform, version);

  if (result.allowed) {
    return { allowed: true, result };
  }

  return {
    allowed: false,
    result,
    response: jsonResponse(
      {
        error: "version_outdated",
        code: result.reason,
        platform: result.platform,
        current_version: result.current_version,
        min_version: result.min_version,
        force_update: true,
        download_url: result.download_url,
        message: result.message,
      },
      426,
      { "X-Openmi-Min-Version": result.min_version },
      req,
    ),
  };
}
