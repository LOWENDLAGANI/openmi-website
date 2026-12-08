// Runtime-agnostic protocol parser and path normalizer for Openmi Builder.
// Shared between the builder-chat Edge Function and Vitest unit tests.

export function normalizeWorkspacePath(raw: string): string | null {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "")
    .replace(/\/{2,}/g, "/");

  if (!cleaned) return null;

  // Reject control characters (U+0000..U+001F, U+007F)
  for (let i = 0; i < cleaned.length; i += 1) {
    const code = cleaned.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return null;
    }
  }

  const segments = cleaned.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    return null;
  }

  return cleaned;
}

export interface ParsedBuilderBlocks {
  files: Array<{ path: string; content: string }>;
  sqlProposals: Array<{ title: string; sql: string }>;
  unclosedFilePaths: string[];
}

export function parseCompletedBlocks(fullText: string): ParsedBuilderBlocks {
  const filesMap = new Map<string, string>();
  const fileRegex = /<<<FILE\s+path=["']([^"']+)["']\s*>>>[ \t]*\r?\n([\s\S]*?)<<<END_FILE>>>/g;
  const completeRanges: Array<{ start: number; end: number }> = [];

  let fm: RegExpExecArray | null;
  while ((fm = fileRegex.exec(fullText)) !== null) {
    completeRanges.push({ start: fm.index, end: fm.index + fm[0].length });
    const normalized = normalizeWorkspacePath(fm[1]);
    if (!normalized) continue;
    const content = fm[2].replace(/\r?\n$/, "");
    if (filesMap.has(normalized)) {
      filesMap.delete(normalized);
    }
    filesMap.set(normalized, content);
  }

  const files: Array<{ path: string; content: string }> = Array.from(
    filesMap.entries(),
    ([path, content]) => ({ path, content }),
  );

  const sqlProposals: Array<{ title: string; sql: string }> = [];
  const sqlRegex = /<<<SQL_MIGRATION\s+title=["']([^"']+)["']\s*>>>[ \t]*\r?\n([\s\S]*?)<<<END_SQL_MIGRATION>>>/g;
  let sm: RegExpExecArray | null;
  while ((sm = sqlRegex.exec(fullText)) !== null) {
    const title = sm[1].trim();
    const sql = sm[2].trim();
    if (sql) {
      sqlProposals.push({ title: title || "Database migration", sql });
    }
  }

  // Strip matched complete file blocks, then check for any unclosed <<<FILE ...>>> markers
  let remainder = "";
  let cursor = 0;
  for (const range of completeRanges) {
    remainder += fullText.slice(cursor, range.start);
    cursor = range.end;
  }
  remainder += fullText.slice(cursor);

  const unclosedFilePaths: string[] = [];
  const unclosedSet = new Set<string>();
  const unclosedRegex = /<<<FILE\s+path=["']([^"']+)["']\s*>>>/g;
  let um: RegExpExecArray | null;
  while ((um = unclosedRegex.exec(remainder)) !== null) {
    const normalized = normalizeWorkspacePath(um[1]);
    if (normalized && !unclosedSet.has(normalized)) {
      unclosedSet.add(normalized);
      unclosedFilePaths.push(normalized);
    }
  }

  return { files, sqlProposals, unclosedFilePaths };
}
