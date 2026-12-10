// Calls every READ endpoint of a generated MCP server with different parameter
// combinations, and writes PARAMETERS.md: every parameter of every endpoint, with an
// example value and what it does (required / changes the result / no effect seen).
//
// Usage: node test/test-params.mjs <output-dir> [--only name1,name2] [--verbose]
//
// Write endpoints are never called here (they would change data on the site). Actions never
// seen in real traffic are skipped too, unless --include-untested is given.
// Variants per endpoint:
//   example        the recorded example (or values guessed from other endpoints)
//   no params      nothing at all
//   without X      the example minus one parameter, for each parameter
//   last 30 days   date parameters set to a 30-day range ending today (when there are dates)

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const args = process.argv.slice(2);
const dir = resolve(args.find(a => !a.startsWith('--')) || '');
const only = (() => { const i = args.indexOf('--only'); return i >= 0 ? new Set(args[i + 1].split(',')) : null; })();
const verbose = args.includes('--verbose');

// Actions found only in the site's JavaScript were never seen running, so what they do is unknown
// (a get… action may still send mail). They are skipped unless --include-untested is given.
const includeUntested = args.includes('--include-untested');
const untested = ep => ep.source === 'bundle' && !ep.count && !ep._overridden;

const catalog = JSON.parse(readFileSync(join(dir, 'endpoints.json'), 'utf8'));
try {
  const ov = JSON.parse(readFileSync(join(dir, 'overrides.json'), 'utf8'));
  for (const [key, o] of Object.entries(ov.endpoints || {})) {
    const ep = catalog.endpoints.find(e => e.operation === key || `${e.method} ${e.path}` === key || e.name === key);
    if (ep && !key.startsWith('_')) Object.assign(ep, o, { _overridden: true });
  }
  catalog.endpoints = catalog.endpoints.filter(e => !e.hidden);
} catch { /* no overrides */ }

const isRead = ep => ep.readOnly === true || (ep.readOnly !== false && ['GET', 'HEAD'].includes(ep.method));
const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const wrapperOf = ep => { const b = ep.bodyExample; if (!isPlain(b)) return null; const k = Object.keys(b); return k.length === 1 && isPlain(b[k[0]]) ? k[0] : null; };
const fieldsOf = ep => {
  const w = wrapperOf(ep);
  const ex = isPlain(ep.bodyExample) ? (w ? ep.bodyExample[w] : ep.bodyExample) : {};
  const all = { ...ex };
  for (const k of ep.allParams || []) if (!(k in all)) all[k] = undefined;
  return all;
};

// Values seen anywhere in the catalog, to fill parameters of endpoints that have no example.
const known = {};
for (const ep of catalog.endpoints) for (const [k, v] of Object.entries(fieldsOf(ep))) {
  if (v !== undefined && v !== '' && v !== null && typeof v !== 'object' && !/NaN/.test(String(v))) known[k] ??= v;
}
const now = new Date();
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const TODAY = ymd(now), MONTH_AGO = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30));
const isFromDate = k => /^(f|from|start)_?date$|^from$|^date_?from$|^start$/i.test(k);
const isToDate = k => /^(t|to|end)_?date$|^to$|^date_?to$|^end$/i.test(k);
const isDate = k => isFromDate(k) || isToDate(k) || /date/i.test(k);
function guess(k, v) {
  if (v !== undefined && v !== '' && !/NaN/.test(String(v))) return v;
  if (isFromDate(k)) return MONTH_AGO;
  if (isToDate(k) || /date/i.test(k)) return TODAY;
  if (/year/i.test(k)) return String(now.getFullYear());
  if (/month/i.test(k)) return String(now.getMonth() + 1);
  if (k in known) return known[k];
  return v;
}

/** How much data came back: the size of the biggest list in the response. */
function measure(json) {
  if (json == null) return 0;
  if (Array.isArray(json)) return json.length;
  if (!isPlain(json)) return 1;
  let best = Object.keys(json).length ? 1 : 0;
  for (const v of Object.values(json)) if (Array.isArray(v)) best = Math.max(best, v.length);
  return best;
}

const cfg = Object.values(JSON.parse(readFileSync(join(dir, 'mcp-config.json'), 'utf8')).mcpServers)[0];
const client = new Client({ name: 'param-tester', version: '1.0.0' });
await client.connect(new StdioClientTransport({
  command: cfg.command, args: existsSync(cfg.args.at(-1)) ? cfg.args : [join(dir, 'server.js')],
  env: { ...process.env, ...cfg.env, ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('SITE_'))) },
  stderr: verbose ? 'inherit' : 'ignore',
}));
const tools = new Set((await client.listTools()).tools.map(t => t.name));

async function run(ep, params) {
  const flat = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined));
  const usesBody = !['GET', 'HEAD'].includes(ep.method);
  const callArgs = usesBody ? { body: flat } : { query: flat };
  const r = tools.has(ep.name)
    ? await client.callTool({ name: ep.name, arguments: callArgs })
    : await client.callTool({ name: 'call_endpoint', arguments: { name: ep.name, ...callArgs } });
  const text = r.content.map(c => c.text || '').join('\n');
  const status = Number(text.match(/^HTTP (\d+)/)?.[1]) || null;
  const body = text.replace(/^HTTP[^\n]*\n?/, '');
  let json; try { json = JSON.parse(body); } catch { json = undefined; }
  const n = json === undefined ? (body.trim() ? 1 : 0) : measure(json);
  return {
    ok: !r.isError, status, n, hash: createHash('md5').update(body).digest('hex').slice(0, 8),
    note: r.isError ? body.replace(/\s+/g, ' ').slice(0, 100) : '',
  };
}
const fmt = r => !r ? '' : !r.ok ? `error ${r.status ?? ''} ${r.note}`.trim() : r.n === 0 ? 'empty' : `${r.n} item${r.n === 1 ? '' : 's'}`;

const report = [];
const eps = catalog.endpoints.filter(e => isRead(e) && (!untested(e) || includeUntested || only?.has(e.name)) && (!only || only.has(e.name)));
const skippedUntested = catalog.endpoints.filter(e => isRead(e) && untested(e) && !includeUntested && !only?.has(e.name)).length;
if (skippedUntested) console.log(`Skipping ${skippedUntested} actions never seen in traffic (their effect is unknown). Add --include-untested to test them too.`);
console.log(`Testing ${eps.length} read endpoints (${catalog.endpoints.length - eps.length} write endpoints skipped)…\n`);
for (const ep of eps) {
  const fields = fieldsOf(ep);
  const example = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, guess(k, v)]));
  const variants = [['example', example], ['no params', {}]];
  for (const k of Object.keys(example)) if (example[k] !== undefined) {
    const v = { ...example }; delete v[k]; variants.push([`without ${k}`, v]);
  }
  if (Object.keys(example).some(isDate)) {
    const v = { ...example };
    for (const k of Object.keys(v)) { if (isFromDate(k)) v[k] = MONTH_AGO; else if (isToDate(k) || /date/i.test(k)) v[k] = TODAY; }
    variants.push(['last 30 days', v]);
  }
  const results = [];
  for (const [label, params] of variants) results.push({ label, params, ...(await run(ep, params)) });

  const base = results[0];
  const best = results.reduce((a, b) => (b.ok && b.n > (a.ok ? a.n : -1) ? b : a), base);
  const params = Object.entries(fields).map(([k, v]) => {
    const without = results.find(r => r.label === `without ${k}`);
    let effect = 'not tested (no value)';
    if (without) {
      if (!without.ok && base.ok) effect = /Missing required/.test(without.note) ? 'required (checked by the server)' : 'required (error without it)';
      else if (base.ok && base.n > 0 && without.ok && without.n === 0) effect = 'required (no data without it)';
      else if (without.hash !== base.hash) effect = 'changes the result';
      else effect = 'no effect seen';
    }
    return { name: k, example: example[k], fromCode: v === undefined, effect };
  });
  const verdict = base.ok && base.n > 0 ? 'data' : best.ok && best.n > 0 ? `data with "${best.label}"` : !base.ok ? 'error' : 'empty';
  report.push({ ep, results, params, verdict, best });
  console.log(`${verdict.startsWith('data') ? 'DATA ' : verdict === 'error' ? 'ERROR' : 'EMPTY'}  ${ep.name.padEnd(42)} ${results.map(r => `${r.label}: ${fmt(r)}`).join(' | ').slice(0, 160)}`);
}
await client.close();

// ---- PARAMETERS.md ----
const esc = s => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const count = p => report.filter(r => p(r.verdict)).length;
const md = [
  `# Parameters of every endpoint`, '',
  `Site: ${catalog.baseUrl}  `, `Tested: ${new Date().toISOString()}  `,
  `Read endpoints called: ${report.length}. With data: ${count(v => v.startsWith('data'))}, empty: ${count(v => v === 'empty')}, error: ${count(v => v === 'error')}.  `,
  `Write endpoints (not called here): ${catalog.endpoints.filter(e => !isRead(e)).length}. See the list at the end.`, '',
  'Effect column: **required**: the call fails or returns nothing without it; **changes the result**: a filter or option; **no effect seen**: same answer without it (it may still matter for other values). "from code" means the parameter name was found in the site\'s JavaScript, not in a recorded call.', '',
];
for (const { ep, results, params, verdict } of report) {
  md.push(`## \`${ep.name}\``, '', `${ep.method} \`${ep.path}\`${ep.operation ? ` · action \`${ep.operation}\`` : ''}${ep.pages?.length ? ` · page ${ep.pages.join(', ')}` : ''} · result: **${verdict}**`, '');
  if (ep.description || ep.summary) md.push(esc(ep.description || ep.summary), '');
  if (params.length) {
    md.push('| Parameter | Example | Effect |', '|---|---|---|');
    for (const p of params) md.push(`| \`${p.name}\`${p.fromCode ? ' (from code)' : ''} | ${p.example === undefined ? '' : '`' + esc(JSON.stringify(p.example)).slice(0, 60) + '`'} | ${p.effect} |`);
    md.push('');
  } else md.push('No parameters.', '');
  md.push('<details><summary>Calls</summary>', '', '| Variant | Result |', '|---|---|', ...results.map(r => `| ${esc(r.label)} | ${esc(fmt(r))} |`), '', '</details>', '');
}
md.push('## Write endpoints (not called by this test)', '', '| Tool | Action | Parameters |', '|---|---|---|',
  ...catalog.endpoints.filter(e => !isRead(e)).map(e => `| \`${e.name}\` | ${esc(e.operation || e.method + ' ' + e.path)} | ${esc(Object.keys(fieldsOf(e)).join(', '))} |`));
writeFileSync(join(dir, 'PARAMETERS.md'), md.join('\n'));
console.log(`\n${count(v => v.startsWith('data'))} with data, ${count(v => v === 'empty')} empty, ${count(v => v === 'error')} error`);
console.log(`Report: ${join(dir, 'PARAMETERS.md')}`);
process.exit(0);
