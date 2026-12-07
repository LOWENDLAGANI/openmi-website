// Client-side SQL/RLS safety linter & subdomain slug validator
// Mirrors supabase/functions/_shared/security.ts for instant UI feedback.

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
    return { ok: false, slug, error: "Subdomain must be 3–40 characters." };
  }
  if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(slug)) {
    return { ok: false, slug, error: "Use lowercase letters, numbers, and hyphens only." };
  }
  if (RESERVED_SLUGS.has(slug)) {
    return { ok: false, slug, error: `"${slug}" is a reserved Openmi subdomain.` };
  }
  return { ok: true, slug };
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

  for (const rule of BLOCKED_SQL_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      blockedReasons.push(rule.reason);
    }
  }

  const createTableRegex =
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/gi;
  let match: RegExpExecArray | null;
  while ((match = createTableRegex.exec(trimmed)) !== null) {
    const tableName = match[1];
    tablesCreated.push(tableName);

    const rlsRegex = new RegExp(
      `ALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:public\\.)?"?${tableName}"?\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`,
      "i",
    );
    if (!rlsRegex.test(trimmed)) {
      warnings.push(`Table "${tableName}" is missing ENABLE ROW LEVEL SECURITY.`);
    }

    const policyRegex = new RegExp(
      `CREATE\\s+POLICY\\s+[\\s\\S]+?\\bON\\s+(?:public\\.)?"?${tableName}"?`,
      "i",
    );
    if (!policyRegex.test(trimmed)) {
      warnings.push(`Table "${tableName}" has no CREATE POLICY statement.`);
    }
  }

  return {
    ok: blockedReasons.length === 0,
    blockedReasons: Array.from(new Set(blockedReasons)),
    warnings: Array.from(new Set(warnings)),
    tablesCreated: Array.from(new Set(tablesCreated)),
  };
}
