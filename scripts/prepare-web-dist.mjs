#!/usr/bin/env node
/**
 * After `expo export --platform web`:
 * - SPA _redirects for Netlify
 * - _headers (SW no-cache, manifest content-type)
 * - Stamp sw.js with build cache version + precache asset list
 * - Ensure PWA icons / manifest are present in dist/
 */
import {
  mkdirSync,
  writeFileSync,
  existsSync,
  cpSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { createHash as cryptoHash } from 'node:crypto';
import { execSync } from 'node:child_process';

const root = process.cwd();
const dist = join(root, 'dist');
const publicDir = join(root, 'public');

if (!existsSync(dist)) {
  console.error('dist/ missing — run expo export --platform web first');
  process.exit(1);
}

function walkFiles(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, acc);
    else acc.push(full);
  }
  return acc;
}

function toUrlPath(abs) {
  const rel = relative(dist, abs).split('\\').join('/');
  return '/' + rel;
}

// Build id: short git sha + content hash of dist listing
let gitSha = 'dev';
try {
  gitSha = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
} catch {
  /* ignore */
}
const listingHash = cryptoHash('sha256')
  .update(
    walkFiles(dist)
      .map((f) => relative(dist, f))
      .sort()
      .join('\n'),
  )
  .digest('hex')
  .slice(0, 10);
const cacheVersion = `${gitSha}-${listingHash}`;

// Collect hashed JS/CSS/fonts + shell for precache
const allFiles = walkFiles(dist);
const precache = new Set(['/', '/index.html', '/manifest.webmanifest', '/favicon.png']);
for (const f of allFiles) {
  const url = toUrlPath(f);
  // Never precache the service worker itself
  if (url === '/sw.js' || url.endsWith('/sw.js')) continue;
  if (/\.(js|css|woff2?|ttf|otf)$/i.test(url)) precache.add(url);
  if (url.startsWith('/icons/')) precache.add(url);
  if (url.includes('_expo/static')) precache.add(url);
}
precache.delete('/sw.js');
// Cap precache list (keep shell + assets under a few hundred)
const precacheList = [...precache].sort().slice(0, 250);

// Stamp service worker from public template (or dist copy from public/)
const swTemplatePath = existsSync(join(publicDir, 'sw.js'))
  ? join(publicDir, 'sw.js')
  : join(dist, 'sw.js');
let swSource = readFileSync(swTemplatePath, 'utf8');
if (!swSource.includes('__CACHE_VERSION__')) {
  console.warn('sw.js missing __CACHE_VERSION__ placeholder — writing stamped file anyway');
}
swSource = swSource
  .replaceAll('__CACHE_VERSION__', cacheVersion)
  .replace('__PRECACHE_URLS__', JSON.stringify(precacheList));
writeFileSync(join(dist, 'sw.js'), swSource, 'utf8');
console.log(`Stamped sw.js cache version: ${cacheVersion}`);

// SPA fallback — static files win on Netlify for /sw.js, /manifest.webmanifest, /icons/*
const redirects = `/*    /index.html   200\n`;
writeFileSync(join(dist, '_redirects'), redirects, 'utf8');
mkdirSync(publicDir, { recursive: true });
writeFileSync(join(publicDir, '_redirects'), redirects, 'utf8');

// Headers
const headersSrc = join(publicDir, '_headers');
if (existsSync(headersSrc)) {
  cpSync(headersSrc, join(dist, '_headers'));
} else {
  writeFileSync(
    join(dist, '_headers'),
    `/sw.js
  Cache-Control: no-cache
  Content-Type: application/javascript; charset=utf-8

/manifest.webmanifest
  Cache-Control: public, max-age=0, must-revalidate
  Content-Type: application/manifest+json
`,
    'utf8',
  );
}

// Ensure icons + manifest landed (expo copies public/, but be defensive)
if (existsSync(join(publicDir, 'manifest.webmanifest'))) {
  cpSync(join(publicDir, 'manifest.webmanifest'), join(dist, 'manifest.webmanifest'));
}
if (existsSync(join(publicDir, 'icons'))) {
  mkdirSync(join(dist, 'icons'), { recursive: true });
  cpSync(join(publicDir, 'icons'), join(dist, 'icons'), { recursive: true });
}
if (existsSync(join(publicDir, 'favicon.png'))) {
  cpSync(join(publicDir, 'favicon.png'), join(dist, 'favicon.png'));
}

// Ensure index.html has PWA head tags (Expo template may strip unknown links in some versions —
// we patch post-export if missing).
const indexPath = join(dist, 'index.html');
if (existsSync(indexPath)) {
  let html = readFileSync(indexPath, 'utf8');
  const injections = [
    ['rel="manifest"', '<link rel="manifest" href="/manifest.webmanifest" />'],
    ['apple-touch-icon', '<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />'],
    ['apple-mobile-web-app-capable', '<meta name="apple-mobile-web-app-capable" content="yes" />'],
    [
      'apple-mobile-web-app-status-bar-style',
      '<meta name="apple-mobile-web-app-status-bar-style" content="default" />',
    ],
    ['name="theme-color"', '<meta name="theme-color" content="#0F5E52" />'],
    ['rel="icon"', '<link rel="icon" type="image/png" href="/favicon.png" />'],
  ];
  for (const [needle, tag] of injections) {
    if (!html.includes(needle)) {
      html = html.replace('</head>', `    ${tag}\n  </head>`);
    }
  }
  writeFileSync(indexPath, html, 'utf8');
}

const listing = readdirSync(dist).slice(0, 30).join(', ');
console.log(
  `Prepared web dist (cache ${cacheVersion}, precache ${precacheList.length}). Entries: ${listing}`,
);
