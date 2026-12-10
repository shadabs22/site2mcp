// Calls every tool of a generated MCP server through a real MCP client, using the
// example values recorded in endpoints.json, and reports which ones work.
//
// Usage: node test/test-endpoints.mjs <output-dir> [--include-writes] [--only name1,name2] [--verbose]
//
// Actions never seen in real traffic are skipped unless --include-untested is given.
// Write tools (create/update/delete) are skipped unless --include-writes is given,
// because they really change data on the site.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const args = process.argv.slice(2);
const dir = resolve(args.find(a => !a.startsWith('--')) || '');
const includeWrites = args.includes('--include-writes');
const verbose = args.includes('--verbose');

// Actions found only in the site's JavaScript were never seen running, so what they do is unknown
// (a get… action may still send mail). They are skipped unless --include-untested is given.
const includeUntested = args.includes('--include-untested');
const untested = ep => ep.source === 'bundle' && !ep.count && !ep._overridden;
const only = (() => { const i = args.indexOf('--only'); return i >= 0 ? new Set(args[i + 1].split(',')) : null; })();
if (!args.length || !dir) { console.error('Usage: node test/test-endpoints.mjs <output-dir> [--include-writes] [--only a,b] [--verbose]'); process.exit(1); }

const catalog = JSON.parse(readFileSync(join(dir, 'endpoints.json'), 'utf8'));
// Apply overrides.json the same way server.js does (renamed tools, better examples, hidden tools).
try {
  const ov = JSON.parse(readFileSync(join(dir, 'overrides.json'), 'utf8'));
  for (const [key, o] of Object.entries(ov.endpoints || {})) {
    const ep = catalog.endpoints.find(e => e.operation === key || `${e.method} ${e.path}` === key || e.name === key);
    if (ep && !key.startsWith('_')) Object.assign(ep, o, { _overridden: true });
  }
  catalog.endpoints = catalog.endpoints.filter(e => !e.hidden);
} catch { /* no overrides.json */ }
const cfg = Object.values(JSON.parse(readFileSync(join(dir, 'mcp-config.json'), 'utf8')).mcpServers)[0];
const isWrite = ep => (ep.readOnly === true ? false : ep.readOnly === false ? true : !['GET', 'HEAD', 'OPTIONS'].includes(ep.method)); // same rule as the server (catalog.js WRITES)
const safeKey = n => n.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 64) || 'param';

const client = new Client({ name: 'endpoint-tester', version: '1.0.0' });
await client.connect(new StdioClientTransport({
  command: cfg.command, args: existsSync(cfg.args.at(-1)) ? cfg.args : [join(dir, 'server.js')],
  env: { ...process.env, ...cfg.env, ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('SITE_'))) },
  stderr: verbose ? 'inherit' : 'ignore',
}));
const { tools } = await client.listTools();
const toolNames = new Set(tools.map(t => t.name));
const compact = toolNames.has('call_endpoint');
console.log(`Server has ${tools.length} tools (${compact ? 'compact' : 'one per endpoint'} mode). Testing ${catalog.endpoints.length} endpoints…\n`);

const results = [];
for (const ep of catalog.endpoints) {
  if (only && !only.has(ep.name)) continue;
  if (isWrite(ep) && !includeWrites) { results.push({ name: ep.name, result: 'SKIPPED', note: 'writes data (use --include-writes)' }); continue; }
  if (untested(ep) && !includeUntested) { results.push({ name: ep.name, result: 'SKIPPED', note: 'never seen in traffic, effect unknown (use --include-untested)' }); continue; }

  const pathParams = Object.fromEntries((ep.pathParams || []).map(p => [p.name, p.example ?? '1']));
  const query = Object.fromEntries((ep.queryParams || []).filter(q => q.example != null && q.example !== '<redacted>').map(q => [q.name, q.example]));
  const body = ep.bodyExample && typeof ep.bodyExample === 'object' ? ep.bodyExample : undefined;
  const toolArgs = compact
    ? { name: ep.name, path_params: pathParams, query, ...(body ? { body } : {}) }
    : { ...Object.fromEntries(Object.entries(pathParams).map(([k, v]) => [safeKey(k), v])), ...(Object.keys(query).length ? { query } : {}), ...(body ? { body } : {}) };

  const started = Date.now();
  let r;
  // A per-call limit, so one endpoint that never answers can't stop the whole run.
  try { r = await client.callTool({ name: compact ? 'call_endpoint' : ep.name, arguments: toolArgs }, undefined, { timeout: 120000 }); }
  catch (e) { results.push({ name: ep.name, result: 'FAIL', status: '-', ms: Date.now() - started, note: e.message.slice(0, 120) }); continue; }
  const text = r.content.map(c => c.text || '').join('\n');
  const status = Number(text.match(/^HTTP (\d+)/)?.[1]) || '-';
  const bodyText = text.replace(/^HTTP[^\n]*\n?/, '');
  const empty = !bodyText.trim() || /^(null|\[\]|\{\}|""|false|0)$/.test(bodyText.trim());
  results.push({
    name: ep.name,
    // Not every error is a broken endpoint: a made-up example ID that doesn't exist on this site, or
    // an account without permission, are reported apart from real failures.
    result: !r.isError ? (empty ? 'EMPTY' : 'PASS')
      : status === 404 && ep.pathParams?.length && !ep.seenInTraffic && !ep.examplesFromSite ? 'NO-ID'
      : status === 403 ? 'DENIED' : 'FAIL',
    status, ms: Date.now() - started, size: bodyText.length,
    note: r.isError && status === 404 && ep.pathParams?.length && !ep.seenInTraffic && !ep.examplesFromSite ? 'no real ID found on this site (the list is empty or was not reached); the example ID does not exist'
      : r.isError && status === 403 ? 'your account has no permission for this'
      : r.isError ? bodyText.replace(/\s+/g, ' ').slice(0, 120) : empty ? 'no data returned' : bodyText.replace(/\s+/g, ' ').slice(0, 80),
  });
  const last = results.at(-1);
  console.log(`${last.result.padEnd(7)} ${String(status).padEnd(4)} ${String(last.ms).padStart(5)}ms  ${ep.name}${last.result !== 'PASS' ? '  ← ' + last.note : ''}`);
}
await client.close();

const count = k => results.filter(r => r.result === k).length;
console.log(`\n${count('PASS')} passed, ${count('EMPTY')} empty, ${count('FAIL')} failed, ${count('NO-ID')} no real ID (nothing to look up), ${count('DENIED')} no permission, ${count('SKIPPED')} skipped`);

const md = ['# Endpoint test report', '', `Server: ${catalog.baseUrl}  `, `Run: ${new Date().toISOString()}`, '',
  `${count('PASS')} passed, ${count('EMPTY')} empty, ${count('FAIL')} failed, ${count('NO-ID')} no real ID (nothing to look up), ${count('DENIED')} no permission, ${count('SKIPPED')} skipped`, '',
  '| Result | HTTP | Time | Tool | Note |', '|---|---|---|---|---|',
  ...results.map(r => `| ${r.result} | ${r.status ?? ''} | ${r.ms != null ? r.ms + ' ms' : ''} | \`${r.name}\` | ${(r.note || '').replace(/\|/g, '\\|')} |`)].join('\n');
writeFileSync(join(dir, 'TEST-REPORT.md'), md);
console.log(`Report: ${join(dir, 'TEST-REPORT.md')}`);
process.exit(count('FAIL') ? 1 : 0);
