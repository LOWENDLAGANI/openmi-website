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
export const MAX_FILE_COUNT = 50;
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
    pattern: /(?:document\s*(?:\.\s*cookie|\[\s*["'`]cookie["'`]\s*\])|cookieStore\s*\.\s*set)\s*[=(][\s\S]{0,200}domain\s*[:=]\s*["'`]?\.?openmi\.space/i,
    reason: "Cross-subdomain cookie writes targeting openmi.space are prohibited.",
  },
  {
    pattern: /domain\s*=\s*\.?openmi\.space/i,
    reason: "Setting cookies scoped to the parent openmi.space domain is prohibited.",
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

export function checkBundledHtmlSize(
  bundledHtml: string,
  maxBytes = MAX_BUNDLE_BYTES,
): { ok: boolean; bytes: number; maxBytes: number; error?: string } {
  const bytes = new TextEncoder().encode(String(bundledHtml ?? "")).length;
  if (bytes > maxBytes) {
    return {
      ok: false,
      bytes,
      maxBytes,
      error: `Compiled HTML bundle (${Math.ceil(bytes / 1024)} KB) exceeds the ${(maxBytes / (1024 * 1024)).toFixed(0)} MB publish limit after inlining assets. Reduce or compress embedded images/assets and try again.`,
    };
  }
  return { ok: true, bytes, maxBytes };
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

    // Preserve single-quoted SQL string literals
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

    // Preserve double-quoted SQL identifiers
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

    // Strip -- line comments (replace with space to avoid token gluing)
    if (ch === "-" && next === "-") {
      out += " ";
      i += 2;
      while (i < len && sql[i] !== "\n" && sql[i] !== "\r") {
        i += 1;
      }
      continue;
    }

    // Strip /* ... */ block comments (supports nested Postgres block comments)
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

  // Extract created public tables and enforce RLS + policies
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

  // Advisory check for overly permissive write/all policies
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
