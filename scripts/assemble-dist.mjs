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
]);

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

for (const entry of readdirSync(rootDir)) {
  const fullPath = join(rootDir, entry);
  const stat = statSync(fullPath);
  if (stat.isFile() && ALLOWED_EXTENSIONS.has(extname(entry).toLowerCase())) {
    cpSync(fullPath, join(distDir, entry));
  }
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

async function fetchDesktopSha256(tag) {
  if (!tag) return "";
  try {
    const clean = String(tag).replace(/^v/i, "");
    const resp = await fetch(
      `https://github.com/LOWENDLAGANI/Openmi-Desktop/releases/download/v${clean}/SHA256SUMS.txt`,
      { signal: AbortSignal.timeout(5000) },
    );
    if (!resp.ok) return "";
    const text = await resp.text();
    const exeLine = text
      .split(/\r?\n/)
      .find((line) => /\.exe\s*$/i.test(line.trim()));
    if (!exeLine) return "";
    const hash = exeLine.trim().split(/\s+/)[0] || "";
    return /^[a-f0-9]{64}$/i.test(hash) ? hash : "";
  } catch {
    return "";
  }
}

const versionFile = join(rootDir, "version.json");
const fallbackVersions = existsSync(versionFile)
  ? JSON.parse(readFileSync(versionFile, "utf8"))
  : { version: "0.3.24", cli: "0.3.24", android: "1.4.6", desktop: "1.0.0", desktop_sha256: "" };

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
const resolvedDesktopSha = skipGithubFetch
  ? fallbackVersions.desktop_sha256 || ""
  : (await fetchDesktopSha256(resolvedDesktop)) || fallbackVersions.desktop_sha256 || "";

const generatedVersionPayload = {
  version: resolvedCli,
  cli: resolvedCli,
  android: resolvedAndroid,
  desktop: resolvedDesktop,
  desktop_sha256: resolvedDesktopSha,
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

const featuresDir = join(rootDir, "features");
if (existsSync(featuresDir)) {
  cpSync(featuresDir, join(distDir, "features"), { recursive: true });
}

const buildDir = join(rootDir, "build");
if (!existsSync(buildDir)) {
  console.error("Missing build/ directory. Run builder Vite build before assembling dist/.");
  process.exit(1);
}
cpSync(buildDir, join(distDir, "build"), { recursive: true });

console.log("Assembled clean Vercel output in dist/");
