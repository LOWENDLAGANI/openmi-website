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

const versionFile = join(rootDir, "version.json");
if (existsSync(versionFile)) {
  cpSync(versionFile, join(distDir, "version.json"));
  const { version, cli, android } = JSON.parse(readFileSync(versionFile, "utf8"));
  const resolvedCli = cli || version;
  const distNavPath = join(distDir, "nav.js");
  if (existsSync(distNavPath)) {
    let navSrc = readFileSync(distNavPath, "utf8");
    if (resolvedCli) {
      navSrc = navSrc.replace(
        /const DEFAULT_VERSION = "[^"]+";/,
        `const DEFAULT_VERSION = ${JSON.stringify(String(resolvedCli))};`,
      );
    }
    if (android) {
      navSrc = navSrc.replace(
        /const DEFAULT_ANDROID_VERSION = "[^"]+";/,
        `const DEFAULT_ANDROID_VERSION = ${JSON.stringify(String(android))};`,
      );
    }
    writeFileSync(distNavPath, navSrc, "utf8");
  }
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
