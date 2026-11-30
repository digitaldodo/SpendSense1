/**
 * Injects deterministic version identifiers into sw.js and writes version.json.
 * Runs in --prebuild (before `next build`) so Next/Vercel static output snapshots
 * never freeze stale Git-committed /sw.js or /version.json files, and again after
 * `next build` to embed built static assets and offline HTML into public/sw.js
 * (plus .vercel/output/static when present on Vercel).
 */
const fs = require('fs');
const path = require('path');

const isPrebuild = process.argv.includes('--prebuild');
const frontendDir = path.resolve(__dirname, '..');
const templatePath = path.join(frontendDir, 'src/sw/sw.template.js');
const targetSwPath = path.join(frontendDir, 'public/sw.js');
const targetVersionPath = path.join(frontendDir, 'public/version.json');
const targetOfflineHtmlPath = path.join(frontendDir, 'public/offline.html');
const staticDir = path.join(frontendDir, '.next/static');

const gitCommitSha =
  process.env.VERCEL_GIT_COMMIT_SHA ||
  process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA ||
  process.env.GITHUB_SHA ||
  '';

function collectShellAssets(directory, relative = '') {
  if (!fs.existsSync(directory)) return [];
  const useVercelImmutablePrefix = Boolean(process.env.VERCEL) && !fs.existsSync(path.join(staticDir, 'immutable'));
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    const nextRelative = path.join(relative, entry.name).split(path.sep).join('/');
    if (entry.isDirectory()) return collectShellAssets(absolute, nextRelative);
    if (!/\.(?:js|css|woff2?|ttf|otf)$/i.test(entry.name)) return [];
    const prefix = useVercelImmutablePrefix ? '/_next/static/immutable' : '/_next/static';
    return [`${prefix}/${nextRelative}`];
  });
}

function resolveBuildIdentity() {
  const shortSha = gitCommitSha ? gitCommitSha.substring(0, 7) : 'v1';
  if (!isPrebuild && fs.existsSync(targetVersionPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(targetVersionPath, 'utf8'));
      const ageMs = existing.builtAt ? Date.now() - Date.parse(existing.builtAt) : Infinity;
      const sameCommit = (existing.commitSha || '') === gitCommitSha;
      if (existing.buildId && sameCommit && Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 15 * 60 * 1000) {
        return { swVersion: existing.buildId, builtAt: existing.builtAt };
      }
    } catch {
      // Fall through to minting a new build ID
    }
  }
  const timestamp = Math.floor(Date.now() / 1000).toString(36);
  return {
    swVersion: `${shortSha}-${timestamp}`,
    builtAt: new Date().toISOString(),
  };
}

let fallbackOfflineHtml = '';
const offlineHtmlPath = path.join(frontendDir, '.next/server/app/offline.html');
if (!isPrebuild && fs.existsSync(offlineHtmlPath)) {
  fallbackOfflineHtml = fs.readFileSync(offlineHtmlPath, 'utf8');
} else if (fs.existsSync(targetOfflineHtmlPath)) {
  fallbackOfflineHtml = fs.readFileSync(targetOfflineHtmlPath, 'utf8');
}

// Precache static shell assets needed to bootstrap offline PWA sessions (never API/auth/SSR HTML).
const precacheAssets = [
  '/offline',
  '/manifest.webmanifest',
  '/favicon.ico',
  '/favicon.svg',
  '/icons/icon-192x192.png',
  '/icons/icon-512x512.png',
  '/icons/icon-512x512-maskable.png',
  '/icons/apple-touch-icon.png',
  ...(!isPrebuild ? collectShellAssets(staticDir) : []),
];

if (fallbackOfflineHtml) {
  precacheAssets.push('/offline.html');
  if (!isPrebuild) {
    try {
      fs.writeFileSync(targetOfflineHtmlPath, fallbackOfflineHtml, 'utf8');
    } catch (err) {
      console.warn('[build-sw] Could not write public/offline.html:', err);
    }
  }
}

const { swVersion, builtAt } = resolveBuildIdentity();

if (!fs.existsSync(templatePath)) {
  throw new Error(`[build-sw] Required service-worker template not found at ${templatePath}`);
}
let template = fs.readFileSync(templatePath, 'utf8');
template = template.replace(/__SW_VERSION__/g, swVersion);
template = template.replace('__PRECACHE_ASSETS__', JSON.stringify([...new Set(precacheAssets)]));
template = template.replace('__FALLBACK_OFFLINE_HTML__', JSON.stringify(fallbackOfflineHtml));
if (template.includes('__SW_VERSION__')) {
  throw new Error('[build-sw] Service-worker version placeholder was not fully replaced');
}
if (template.includes('__PRECACHE_ASSETS__')) {
  throw new Error('[build-sw] Service-worker precache placeholder was not replaced');
}
if (template.includes('__FALLBACK_OFFLINE_HTML__')) {
  throw new Error('[build-sw] Service-worker fallback offline HTML placeholder was not replaced');
}
fs.writeFileSync(targetSwPath, template, 'utf8');
console.log(`[build-sw${isPrebuild ? ':prebuild' : ''}] Generated public/sw.js with version: ${swVersion}`);

const versionInfo = {
  version: '0.1.0',
  buildId: swVersion,
  commitSha: gitCommitSha || null,
  builtAt,
};

fs.writeFileSync(targetVersionPath, JSON.stringify(versionInfo, null, 2), 'utf8');
console.log(`[build-sw${isPrebuild ? ':prebuild' : ''}] Generated public/version.json with buildId: ${swVersion}`);

if (!isPrebuild) {
  // Mirror finalized sw.js, version.json, and offline.html into Vercel static output if present.
  for (const vercelStaticDir of [
    path.join(frontendDir, '.vercel/output/static'),
    path.join(frontendDir, '../.vercel/output/static'),
  ]) {
    if (fs.existsSync(vercelStaticDir)) {
      fs.writeFileSync(path.join(vercelStaticDir, 'sw.js'), template, 'utf8');
      fs.writeFileSync(path.join(vercelStaticDir, 'version.json'), JSON.stringify(versionInfo, null, 2), 'utf8');
      if (fallbackOfflineHtml) {
        fs.writeFileSync(path.join(vercelStaticDir, 'offline.html'), fallbackOfflineHtml, 'utf8');
      }
      console.log(`[build-sw] Synced finalized PWA files to ${vercelStaticDir}`);
    }
  }
}
