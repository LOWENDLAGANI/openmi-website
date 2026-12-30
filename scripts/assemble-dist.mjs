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

async function fetchLatestRelease(repo) {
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
    const version = /^\d+\.\d+\.\d+/.test(tag) ? tag : null;
    const assets = Array.isArray(data?.assets) ? data.assets : [];
    const exeAsset = assets.find(
      (a) => typeof a?.name === "string" && a.name.toLowerCase().endsWith(".exe") && typeof a?.browser_download_url === "string",
    );
    return {
      version,
      exeUrl: exeAsset ? exeAsset.browser_download_url : null,
    };
  } catch {
    return null;
  }
}

const versionFile = join(rootDir, "version.json");
const fallbackVersions = existsSync(versionFile)
  ? JSON.parse(readFileSync(versionFile, "utf8"))
  : { version: "1.7.4", android: "1.7.2", desktop: "1.7.4" };

const skipGithubFetch = (process.env.SKIP_GITHUB_VERSION_FETCH || "").trim().toLowerCase() === "true";
const [liveAndroidRel, liveDesktopRel] = skipGithubFetch
  ? [null, null]
  : await Promise.all([
      fetchLatestRelease("LOWENDLAGANI/Openmi-Android"),
      fetchLatestRelease("LOWENDLAGANI/Openmi-Desktop"),
    ]);

const resolvedAndroid = liveAndroidRel?.version || fallbackVersions.android || "1.7.2";
const resolvedDesktop = liveDesktopRel?.version || fallbackVersions.desktop || "1.7.4";
const resolvedDesktopExeUrl =
  liveDesktopRel?.exeUrl ||
  fallbackVersions.desktop_exe_url ||
  `https://github.com/LOWENDLAGANI/Openmi-Desktop/releases/download/v${resolvedDesktop}/Openmi-Desktop-Setup-${resolvedDesktop}-x64.exe`;
const resolvedStarterTokens = fallbackVersions.starter_tokens || "2M";

const generatedVersionPayload = {
  version: resolvedDesktop,
  android: resolvedAndroid,
  desktop: resolvedDesktop,
  desktop_exe_url: resolvedDesktopExeUrl,
  starter_tokens: resolvedStarterTokens,
};
writeFileSync(join(distDir, "version.json"), `${JSON.stringify(generatedVersionPayload, null, 2)}\n`, "utf8");
console.log(
  `Generated dist/version.json (android=${resolvedAndroid}${liveAndroidRel?.version ? " [github]" : " [fallback]"}, desktop=${resolvedDesktop}${liveDesktopRel?.version ? " [github]" : " [fallback]"})`,
);

const distNavPath = join(distDir, "nav.js");
if (existsSync(distNavPath)) {
  let navSrc = readFileSync(distNavPath, "utf8");
  if (resolvedDesktop) {
    navSrc = navSrc.replace(
      /const DEFAULT_VERSION = "[^"]+";/,
      `const DEFAULT_VERSION = ${JSON.stringify(String(resolvedDesktop))};`,
    );
    navSrc = navSrc.replace(
      /const DEFAULT_DESKTOP_VERSION = "[^"]+";/,
      `const DEFAULT_DESKTOP_VERSION = ${JSON.stringify(String(resolvedDesktop))};`,
    );
  }
  if (resolvedDesktopExeUrl) {
    navSrc = navSrc.replace(
      /const DEFAULT_DESKTOP_EXE_URL = "[^"]+";/,
      `const DEFAULT_DESKTOP_EXE_URL = ${JSON.stringify(String(resolvedDesktopExeUrl))};`,
    );
  }
  if (resolvedAndroid) {
    navSrc = navSrc.replace(
      /const DEFAULT_ANDROID_VERSION = "[^"]+";/,
      `const DEFAULT_ANDROID_VERSION = ${JSON.stringify(String(resolvedAndroid))};`,
    );
  }
  writeFileSync(distNavPath, navSrc, "utf8");
}

const distLandingPath = join(distDir, "landing.js");
if (existsSync(distLandingPath)) {
  let landingSrc = readFileSync(distLandingPath, "utf8");
  if (resolvedDesktop) {
    landingSrc = landingSrc.replace(
      /desktopVersion:\s*"[^"]+"/,
      `desktopVersion: ${JSON.stringify(String(resolvedDesktop))}`,
    );
  }
  if (resolvedDesktopExeUrl) {
    landingSrc = landingSrc.replace(
      /desktopExeUrl:\s*"[^"]+"/,
      `desktopExeUrl: ${JSON.stringify(String(resolvedDesktopExeUrl))}`,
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
