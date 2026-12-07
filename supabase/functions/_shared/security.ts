// Security scanners for Openmi Builder:
// 1. Subdomain slug validation & reserved-name blocking
// 2. Published HTML/CSS/JS abuse & phishing scanner
// 3. SQL & Row-Level Security (RLS) migration safety linter

export const RESERVED_SLUGS = new Set([
  "www", "api", "app", "admin", "auth", "billing", "blog", "build", "builder",
  "cdn", "cli", "cloud", "console", "dashboard", "db", "dev", "docs", "download",
  "edge", "email", "ftp", "help", "home", "imap", "internal", "login", "mail",
  "manage", "mcp", "metrics", "ns1", "ns2", "oauth", "openmi", "pay", "payments",
  "pop", "portal", "preview", "pricing", "privacy", "provider", "receipt", "remix",
  "root", "security", "settings", "shop", "signup", "smtp", "staging", "static",
  "status", "storage", "studio", "supabase", "support", "terms", "test", "try",
  "verify", "waitlist", "web", "webhook", "webhooks", "ws", "wss",
]);

export const MAX_BUNDLE_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_FILE_COUNT = 30;

export function normalizeSlug(raw: string): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

export function validateSlug(raw: string): { ok: boolean; slug: string; error?: string } {
  const slug = normalizeSlug(raw);
  if (slug.length < 3 || slug.length > 40) {
    return { ok: false, slug, error: "Subdomain must be between 3 and 40 characters." };
  }
  if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(slug)) {
    return {
      ok: false,
      slug,
      error: "Subdomain may only contain lowercase letters, numbers, and hyphens.",
    };
  }
  if (RESERVED_SLUGS.has(slug)) {
    return { ok: false, slug, error: `"${slug}" is a reserved Openmi subdomain.` };
  }
  return { ok: true, slug };
}

export interface PublishScanResult {
  ok: boolean;
  blockedReasons: string[];
  warnings: string[];
  totalBytes: number;
}

const BLOCKED_PUBLISH_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /coinhive|cryptonight|webminepool|minero\.cc|coin-hive\.com/i,
    reason: "Browser crypto-mining scripts are not permitted on openmi.space.",
  },
  {
    pattern: /document\.cookie\s*=.*domain\s*=\s*\.?openmi\.space/i,
    reason: "Cross-subdomain cookie writes targeting openmi.space are prohibited.",
  },
  {
    pattern: /umjlmqeghfrfpduhkits\.supabase\.co\/functions\/v1\/(payments|cli-auth|credits)/i,
    reason: "Published apps may not target Openmi internal auth or billing endpoints.",
  },
  {
    pattern: /<form[^>]+action\s*=\s*["']https?:\/\/[^"']*(maybank|cimb|publicbank|rhb|hongleong|paypal|stripe)[^"']*["']/i,
    reason: "Suspicious financial credential phishing form detected.",
  },
];

export function scanFilesForPublish(files: Record<string, string>): PublishScanResult {
  const entries = Object.entries(files);
  const blockedReasons: string[] = [];
  const warnings: string[] = [];

  if (entries.length === 0) {
    return { ok: false, blockedReasons: ["Project has no files to publish."], warnings, totalBytes: 0 };
  }
  if (entries.length > MAX_FILE_COUNT) {
    blockedReasons.push(`Project exceeds maximum of ${MAX_FILE_COUNT} files.`);
  }
  if (!files["index.html"] || !files["index.html"].trim()) {
    blockedReasons.push("Project must include a non-empty index.html file.");
  }

  let totalBytes = 0;
  for (const [path, content] of entries) {
    const text = String(content ?? "");
    const bytes = new TextEncoder().encode(text).length;
    totalBytes += bytes;

    if (path.includes("..") || path.startsWith("/")) {
      blockedReasons.push(`Invalid file path: ${path}`);
    }

    for (const rule of BLOCKED_PUBLISH_PATTERNS) {
      if (rule.pattern.test(text)) {
        blockedReasons.push(`${rule.reason} (${path})`);
      }
    }

    if (/eval\s*\(|new\s+Function\s*\(/i.test(text)) {
      warnings.push(`Dynamic code evaluation detected in ${path}.`);
    }
  }

  if (totalBytes > MAX_BUNDLE_BYTES) {
    blockedReasons.push(
      `Bundle size (${Math.ceil(totalBytes / 1024)} KB) exceeds the ${MAX_BUNDLE_BYTES / 1024 / 1024} MB limit.`,
    );
  }

  return {
    ok: blockedReasons.length === 0,
    blockedReasons: Array.from(new Set(blockedReasons)),
    warnings: Array.from(new Set(warnings)),
    totalBytes,
  };
}

export interface SqlLintResult {
  ok: boolean;
  blockedReasons: string[];
  warnings: string[];
  tablesCreated: string[];
}

const BLOCKED_SQL_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bDROP\s+SCHEMA\b/i, reason: "DROP SCHEMA is blocked for safety." },
  { pattern: /\bALTER\s+ROLE\b|\bDROP\s+ROLE\b|\bCREATE\s+ROLE\b/i, reason: "Role manipulation is blocked." },
  { pattern: /\b(pg_catalog|pg_authid|pg_shadow)\b/i, reason: "System catalog modifications are blocked." },
  { pattern: /\bTRUNCATE\s+(TABLE\s+)?auth\./i, reason: "Truncating auth schema tables is blocked." },
  { pattern: /\bDROP\s+TABLE\s+(IF\s+EXISTS\s+)?auth\./i, reason: "Dropping auth schema tables is blocked." },
  { pattern: /\bDELETE\s+FROM\s+auth\.users\b/i, reason: "Bulk deleting auth.users is blocked." },
];

export function lintSqlMigration(sql: string): SqlLintResult {
  const trimmed = String(sql ?? "").trim();
  const blockedReasons: string[] = [];
  const warnings: string[] = [];
  const tablesCreated: string[] = [];

  if (!trimmed) {
    return { ok: false, blockedReasons: ["SQL migration is empty."], warnings, tablesCreated };
  }
  if (trimmed.length > 64_000) {
    blockedReasons.push("SQL migration exceeds 64 KB limit.");
  }

  for (const rule of BLOCKED_SQL_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      blockedReasons.push(rule.reason);
    }
  }

  // Extract created public tables and verify RLS + policies
  const createTableRegex = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/gi;
  let match: RegExpExecArray | null;
  while ((match = createTableRegex.exec(trimmed)) !== null) {
    const tableName = match[1];
    tablesCreated.push(tableName);

    const rlsRegex = new RegExp(
      `ALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:public\\.)?"?${tableName}"?\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`,
      "i",
    );
    if (!rlsRegex.test(trimmed)) {
      warnings.push(
        `Table "${tableName}" does not enable Row-Level Security (ALTER TABLE public.${tableName} ENABLE ROW LEVEL SECURITY).`,
      );
    }

    const policyRegex = new RegExp(
      `CREATE\\s+POLICY\\s+[\\s\\S]+?\\bON\\s+(?:public\\.)?"?${tableName}"?`,
      "i",
    );
    if (!policyRegex.test(trimmed)) {
      warnings.push(`Table "${tableName}" has no CREATE POLICY rule in this migration.`);
    }
  }

  return {
    ok: blockedReasons.length === 0,
    blockedReasons: Array.from(new Set(blockedReasons)),
    warnings: Array.from(new Set(warnings)),
    tablesCreated: Array.from(new Set(tablesCreated)),
  };
}
