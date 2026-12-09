#!/usr/bin/env node
// Makes a copy of this project that you can give to someone else, without your login.
//
//   npm run share                  → ../<this folder>-share
//   npm run share -- <folder>      → that folder
//
// In the copy:
//   - mcp-config.json / vscode-mcp.json: username and password become placeholders; token and
//     cookies are removed. The other person fills in their own login.
//   - .auth/ (saved token and cookies), captures/ (recorded requests), node_modules/,
//     TEST-REPORT.md and PARAMETERS.md (answers from the site) are left out.
//   - endpoints.json: sample answers from the site are removed (they hold your and other people's data).
//   - Your password, token, cookies and username/email are replaced with <redacted> in every file.
// Then it lists what may still be personal (for example your IDs in overrides.json) so you can check it.

import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname, basename, resolve, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const target = resolve(process.argv[2] || join(HERE, '..', `${basename(HERE)}-share`));
if (existsSync(target)) { console.error(`${target} already exists. Delete it first, or give another folder: npm run share -- <folder>`); process.exit(1); }

const SKIP = new Set(['node_modules', '.auth', 'captures', 'TEST-REPORT.md', 'PARAMETERS.md', 'requests.log', '.git']);
const TEXT = new Set(['.js', '.mjs', '.json', '.md', '.txt', '.yml', '.yaml', '']);
const readJson = f => { try { return JSON.parse(readFileSync(join(HERE, f), 'utf8')); } catch { return null; } };

// ---- what counts as yours ----
const strong = new Set(); // replaced everywhere
const weak = new Map();   // short values (IDs): only reported
const addValue = (v, label) => {
  if (v == null) return;
  v = String(v).trim();
  if (v.length >= 8) strong.add(v);
  else if (v.length >= 3 && !/^(true|false|null|none|yes|no|employee|admin|user)$/i.test(v)) weak.set(v, label);
};
const cfgFile = readJson('mcp-config.json');
const env = cfgFile ? Object.values(cfgFile.mcpServers || {})[0]?.env || {} : {};
for (const k of ['SITE_PASSWORD', 'SITE_TOKEN', 'SITE_REFRESH_TOKEN']) if (env[k]) strong.add(String(env[k]));
if (env.SITE_USERNAME) { strong.add(env.SITE_USERNAME); addValue(env.SITE_USERNAME, 'your username'); }
const cookieValue = (name, value) => { try { value = decodeURIComponent(value); } catch { /* keep */ } addValue(value, `cookie ${name}`); };
try { for (const v of Object.values(JSON.parse(env.SITE_COOKIES || '{}'))) for (const c of String(v).split(/;\s*/)) { const i = c.indexOf('='); if (i > 0) cookieValue(c.slice(0, i), c.slice(i + 1)); } } catch { /* no inline cookies */ }
for (const c of readJson('.auth/storage-state.json')?.cookies || []) cookieValue(c.name, c.value);
const tok = readJson('.auth/token.json');
if (tok) for (const v of Object.values(tok)) if (typeof v === 'string' && v.length >= 20) strong.add(v);
const sorted = [...strong].sort((a, b) => b.length - a.length);
const scrub = text => { for (const s of sorted) text = text.split(s).join('<redacted>'); return text; };

// ---- copy ----
let copied = 0, redacted = 0;
function copyDir(from, to) {
  mkdirSync(to, { recursive: true });
  for (const f of readdirSync(from)) {
    if (SKIP.has(f)) continue;
    const src = join(from, f), dst = join(to, f);
    if (statSync(src).isDirectory()) { copyDir(src, dst); continue; }
    if (!TEXT.has(extname(f).toLowerCase())) { copyFileSync(src, dst); copied++; continue; }
    const original = readFileSync(src, 'utf8');
    let text = original;
    const rel = relative(HERE, src).replace(/\\/g, '/');
    if (rel === 'mcp-config.json' || rel === 'vscode-mcp.json') text = cleanConfig(text);
    if (rel === 'endpoints.json') text = cleanCatalog(text);
    const out = scrub(text);
    if (out !== original) redacted++;
    writeFileSync(dst, out);
    copied++;
  }
}
function cleanConfig(text) {
  const j = JSON.parse(text);
  for (const s of Object.values(j.mcpServers || j.servers || {})) {
    s.args = ['<full path to the project folder>/server.js'];
    const keep = Object.fromEntries(Object.entries(s.env || {}).filter(([k]) => !/^SITE_(TOKEN|COOKIES|COOKIES_FILE|REFRESH_TOKEN|USERNAME|PASSWORD)$/.test(k)));
    s.env = { ...keep, SITE_USERNAME: '<your username>', SITE_PASSWORD: '<your password>' };
  }
  return JSON.stringify(j, null, 2);
}
function cleanCatalog(text) {
  const j = JSON.parse(text);
  for (const ep of j.endpoints || []) { delete ep.responseExample; delete ep.pages; }
  return JSON.stringify(j, null, 2);
}
copyDir(HERE, target);

// ---- what may still be yours ----
const notes = [];
function scan(dir) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { scan(p); continue; }
    if (!TEXT.has(extname(f).toLowerCase()) || f === 'package-lock.json') continue;
    readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
      for (const [v, label] of weak) {
        if (new RegExp(`(^|[^\\w])${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w]|$)`).test(line)) notes.push(`${relative(target, p)}:${i + 1}  "${v}" (${label})  ${line.trim().slice(0, 100)}`);
      }
    });
  }
}
scan(target);
const ov = readJson('overrides.json');
for (const [key, o] of Object.entries(ov?.endpoints || {})) {
  // Only values that look like an ID or a personal value (not "custom", "project", 1).
  const looksPersonal = v => weak.has(String(v)) || strong.has(String(v)) || /^\d{3,}$/.test(String(v)) || (/^[\w.@-]{8,}$/.test(String(v)) && /\d/.test(String(v))) || /@/.test(String(v));
  for (const [k, v] of Object.entries(o.defaults || {})) if (v !== '' && v != null && looksPersonal(v)) notes.push(`overrides.json  ${key} → defaults.${k} = ${JSON.stringify(v)}  (a default every call uses: is it yours?)`);
}

console.log(`\nShareable copy: ${target}`);
console.log(`  ${copied} files copied; your login removed from ${redacted} of them.`);
console.log(`  Left out: ${[...SKIP].filter(f => existsSync(join(HERE, f))).join(', ') || 'nothing'}.`);
console.log(`  mcp-config.json and vscode-mcp.json now say <your username> / <your password>.`);
if (notes.length) {
  console.log(`\nCheck these: they may be your own IDs or defaults (change or remove them if so):\n`);
  for (const n of [...new Set(notes)].slice(0, 60)) console.log('  ' + n);
  if (notes.length > 60) console.log(`  … and ${notes.length - 60} more`);
}
console.log(`\nThe other person runs, in the copy: npm install, fills in their login in mcp-config.json, then npm run api.\n`);
