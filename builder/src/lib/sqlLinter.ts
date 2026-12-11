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

export const MAX_SQL_BYTES = 64_000;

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

export function stripSqlComments(sql: string): string {
  let out = "";
  let i = 0;
  const len = sql.length;

  while (i < len) {
    const ch = sql[i];
    const next = i + 1 < len ? sql[i + 1] : "";

    if (ch === "'") {
      out += ch;
      i += 1;
      while (i < len) {
        const sc = sql[i];
        out += sc;
        i += 1;
        if (sc === "'") {
          if (i < len && sql[i] === "'") {
            out += sql[i];
            i += 1;
          } else {
            break;
          }
        }
      }
      continue;
    }

    if (ch === '"') {
      out += ch;
      i += 1;
      while (i < len) {
        const dc = sql[i];
        out += dc;
        i += 1;
        if (dc === '"') {
          if (i < len && sql[i] === '"') {
            out += sql[i];
            i += 1;
          } else {
            break;
          }
        }
      }
      continue;
    }

    if (ch === "-" && next === "-") {
      out += " ";
      i += 2;
      while (i < len && sql[i] !== "\n" && sql[i] !== "\r") {
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      out += " ";
      i += 2;
      let depth = 1;
      while (i < len && depth > 0) {
        if (sql[i] === "/" && i + 1 < len && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && i + 1 < len && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

const BLOCKED_SQL_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bDROP\s+(?:SCHEMA|DATABASE)\b/i, reason: "DROP SCHEMA and DROP DATABASE are blocked for safety." },
  { pattern: /\b(?:ALTER|DROP|CREATE)\s+(?:ROLE|USER)\b/i, reason: "Role and user manipulation is blocked." },
  { pattern: /\b(pg_catalog|pg_authid|pg_shadow|pg_roles)\b/i, reason: "System catalog modifications are blocked." },
  { pattern: /\bTRUNCATE\b/i, reason: "TRUNCATE is blocked for safety." },
  { pattern: /\bDROP\s+TABLE\b/i, reason: "DROP TABLE is blocked for safety." },
  { pattern: /\bDELETE\s+FROM\b/i, reason: "DELETE statements are blocked in migrations." },
  { pattern: /(?:^|;)\s*UPDATE\s+(?!SET\b)/i, reason: "Data UPDATE statements are blocked in migrations." },
  { pattern: /(?:^|;)\s*(?:GRANT|REVOKE)\b/i, reason: "GRANT and REVOKE privilege changes are blocked." },
  { pattern: /\bSECURITY\s+DEFINER\b/i, reason: "SECURITY DEFINER functions are blocked for safety." },
  { pattern: /(?:^|;)\s*DO\s+(?:\$[^$]*\$|')/i, reason: "Anonymous DO code blocks are blocked in migrations for safety." },
  { pattern: /\bEXECUTE\s+(?:FORMAT\s*\(|'|\$)/i, reason: "Dynamic SQL EXECUTE statements are blocked in migrations for safety." },
  { pattern: /\b(?:DISABLE|NO\s+FORCE)\s+ROW\s+LEVEL\s+SECURITY\b/i, reason: "Disabling Row-Level Security is blocked." },
  { pattern: /\bDROP\s+POLICY\b/i, reason: "Dropping RLS policies is blocked for safety." },
  {
    pattern:
      /\b(?:INSERT\s+INTO|ALTER\s+TABLE|CREATE\s+(?:TABLE|POLICY|TRIGGER|FUNCTION|INDEX)|DROP\s+\w+)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:auth|storage|vault|realtime)\./i,
    reason: "Modifying internal auth, storage, vault, or realtime schemas is blocked.",
  },
];

export function lintSqlMigration(sql: string): SqlLintResult {
  const raw = String(sql ?? "");
  const trimmed = raw.trim();
  const blockedReasons: string[] = [];
  const warnings: string[] = [];
  const tablesCreated: string[] = [];

  if (!trimmed) {
    return { ok: false, blockedReasons: ["SQL migration is empty."], warnings, tablesCreated };
  }
  if (new TextEncoder().encode(trimmed).length > MAX_SQL_BYTES) {
    blockedReasons.push("SQL migration exceeds 64 KB limit.");
  }

  const sanitized = stripSqlComments(trimmed);
  if (!sanitized.trim()) {
    return { ok: false, blockedReasons: ["SQL migration is empty."], warnings, tablesCreated };
  }

  for (const rule of BLOCKED_SQL_PATTERNS) {
    if (rule.pattern.test(sanitized)) {
      blockedReasons.push(rule.reason);
    }
  }

  const createTableRegex =
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/gi;
  let match: RegExpExecArray | null;
  while ((match = createTableRegex.exec(sanitized)) !== null) {
    const tableName = match[1];
    tablesCreated.push(tableName);

    const escapedTable = tableName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rlsRegex = new RegExp(
      `ALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:public\\.)?"?${escapedTable}"?\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`,
      "i",
    );
    if (!rlsRegex.test(sanitized)) {
      blockedReasons.push(
        `Table "${tableName}" must enable Row-Level Security (ALTER TABLE public.${tableName} ENABLE ROW LEVEL SECURITY).`,
      );
    }

    const policyRegex = new RegExp(
      `CREATE\\s+POLICY\\s+[\\s\\S]+?\\bON\\s+(?:public\\.)?"?${escapedTable}"?`,
      "i",
    );
    if (!policyRegex.test(sanitized)) {
      blockedReasons.push(`Table "${tableName}" must define at least one CREATE POLICY rule.`);
    }
  }

  const policyStmts = sanitized.match(/CREATE\s+POLICY\s+[\s\S]+?(?=;|$)/gi) ?? [];
  for (const stmt of policyStmts) {
    const isSelectOnly = /\bFOR\s+SELECT\b/i.test(stmt);
    if (!isSelectOnly && /\b(?:USING|WITH\s+CHECK)\s*\(\s*true\s*\)/i.test(stmt)) {
      warnings.push(
        "A write/ALL RLS policy uses USING (true) or WITH CHECK (true), which grants unrestricted write access.",
      );
    }
  }

  return {
    ok: blockedReasons.length === 0,
    blockedReasons: Array.from(new Set(blockedReasons)),
    warnings: Array.from(new Set(warnings)),
    tablesCreated: Array.from(new Set(tablesCreated)),
  };
}
