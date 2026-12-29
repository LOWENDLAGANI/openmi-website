import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";

const rootDir = resolve(import.meta.dirname, "..");
const distDir = join(rootDir, "dist");

const ALLOWED_EXTENSIONS = new Set([
  ".html",
  ".css",
  ".js",
  ".svg",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".ico",
  ".txt",
  ".xml",
  ".md",
]);

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

for (const entry of readdirSync(rootDir)) {
  const fullPath = join(rootDir, entry);
  const stat = statSync(fullPath);
  const ext = extname(entry).toLowerCase();
  if (!stat.isFile() || !ALLOWED_EXTENSIONS.has(ext)) continue;
  // Skip repo meta Markdown files (README.md, AGENTS.md, CLAUDE.md, etc.) while keeping public mirrors like docs.md
  if (ext === ".md" && entry !== entry.toLowerCase()) continue;
  cpSync(fullPath, join(distDir, entry));
}

async function fetchLatestReleaseVersion(repo) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "openmi-website-build",
  };
  const token = (process.env.GITHUB_TOKEN || "").trim();
  if (token) headers.Authorization = `Bearer ${token}`;

  try {
    const resp = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    const tag = typeof data?.tag_name === "string" ? data.tag_name.trim().replace(/^v/i, "") : "";
    return /^\d+\.\d+\.\d+/.test(tag) ? tag : null;
  } catch {
    return null;
  }
}

const versionFile = join(rootDir, "version.json");
const fallbackVersions = existsSync(versionFile)
  ? JSON.parse(readFileSync(versionFile, "utf8"))
  : { version: "0.3.27", cli: "0.3.27", android: "1.4.7" };

const skipGithubFetch = (process.env.SKIP_GITHUB_VERSION_FETCH || "").trim().toLowerCase() === "true";
const [liveCli, liveAndroid, liveDesktop] = skipGithubFetch
  ? [null, null, null]
  : await Promise.all([
      fetchLatestReleaseVersion("LOWENDLAGANI/Openmi-cli"),
      fetchLatestReleaseVersion("LOWENDLAGANI/Openmi-Android"),
      fetchLatestReleaseVersion("LOWENDLAGANI/Openmi-Desktop"),
    ]);

const resolvedCli = liveCli || fallbackVersions.cli || fallbackVersions.version;
const resolvedAndroid = liveAndroid || fallbackVersions.android;
const resolvedDesktop = liveDesktop || fallbackVersions.desktop || "1.0.0";
const resolvedStarterTokens = fallbackVersions.starter_tokens || "2M";

const generatedVersionPayload = {
  version: resolvedCli,
  cli: resolvedCli,
  android: resolvedAndroid,
  desktop: resolvedDesktop,
  starter_tokens: resolvedStarterTokens,
};
writeFileSync(join(distDir, "version.json"), `${JSON.stringify(generatedVersionPayload, null, 2)}\n`, "utf8");
console.log(
  `Generated dist/version.json (cli=${resolvedCli}${liveCli ? " [github]" : " [fallback]"}, android=${resolvedAndroid}${liveAndroid ? " [github]" : " [fallback]"}, desktop=${resolvedDesktop}${liveDesktop ? " [github]" : " [fallback]"})`,
);

const distNavPath = join(distDir, "nav.js");
if (existsSync(distNavPath)) {
  let navSrc = readFileSync(distNavPath, "utf8");
  if (resolvedCli) {
    navSrc = navSrc.replace(
      /const DEFAULT_VERSION = "[^"]+";/,
      `const DEFAULT_VERSION = ${JSON.stringify(String(resolvedCli))};`,
    );
  }
  if (resolvedAndroid) {
    navSrc = navSrc.replace(
      /const DEFAULT_ANDROID_VERSION = "[^"]+";/,
      `const DEFAULT_ANDROID_VERSION = ${JSON.stringify(String(resolvedAndroid))};`,
    );
  }
  if (resolvedDesktop) {
    navSrc = navSrc.replace(
      /const DEFAULT_DESKTOP_VERSION = "[^"]+";/,
      `const DEFAULT_DESKTOP_VERSION = ${JSON.stringify(String(resolvedDesktop))};`,
    );
  }
  writeFileSync(distNavPath, navSrc, "utf8");
}

const distLandingPath = join(distDir, "landing.js");
if (existsSync(distLandingPath)) {
  let landingSrc = readFileSync(distLandingPath, "utf8");
  if (resolvedCli) {
    landingSrc = landingSrc.replace(
      /cliVersion:\s*"[^"]+"/,
      `cliVersion: ${JSON.stringify(String(resolvedCli))}`,
    );
  }
  if (resolvedAndroid) {
    landingSrc = landingSrc.replace(
      /androidVersion:\s*"[^"]+"/,
      `androidVersion: ${JSON.stringify(String(resolvedAndroid))}`,
    );
  }
  if (resolvedStarterTokens) {
    landingSrc = landingSrc.replace(
      /starterTokens:\s*"[^"]+"/,
      `starterTokens: ${JSON.stringify(String(resolvedStarterTokens))}`,
    );
  }
  writeFileSync(distLandingPath, landingSrc, "utf8");
}

const featuresDir = join(rootDir, "features");
if (existsSync(featuresDir)) {
  cpSync(featuresDir, join(distDir, "features"), { recursive: true });
}

const docsDir = join(rootDir, "docs");
if (existsSync(docsDir)) {
  const distDocsDir = join(distDir, "docs");
  mkdirSync(distDocsDir, { recursive: true });
  for (const entry of readdirSync(docsDir)) {
    const fullPath = join(docsDir, entry);
    const stat = statSync(fullPath);
    if (!stat.isFile()) continue;
    const ext = extname(entry).toLowerCase();
    // Copy public docs subpages (HTML + lowercase Markdown mirrors); skip internal uppercase docs
    if (ext === ".html" || (ext === ".md" && entry === entry.toLowerCase())) {
      cpSync(fullPath, join(distDocsDir, entry));
    }
  }
  const screenshotsDir = join(docsDir, "screenshots");
  if (existsSync(screenshotsDir)) {
    cpSync(screenshotsDir, join(distDocsDir, "screenshots"), { recursive: true });
  }
}

console.log("Assembled clean Vercel output in dist/");
