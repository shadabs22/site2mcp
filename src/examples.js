// Example calls for every endpoint, built when the project is generated and checked against the site.
//
// Reads: "as the site's page sends it", plus up to two variants that change one field to another value
// the site uses (a dropdown choice, or a value another page sent). Each is called once through the new
// MCP server itself, so login, decoding and the page's own request are exactly what an agent gets.
// The result is kept with the example: data (how many records), empty, failed, no permission, and for a
// variant whether the value changed the answer.
//
// Writes are never called: their example is built from the recorded request and the site's form, and
// lists the fields that still need a value. Reads found only in the site's JavaScript are not called
// either: what they do was never seen.

import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { exampleArgs, bodyFields, WRITES } from '../runtime/catalog.js';
import { answerShape } from '../runtime/explain.js';
import { callArgs, endpointArgs } from './smoke.js';
import { endpointsMarkdown } from './generate.js';

const SECRET = /(pass(word)?|pwd|secret|token|api_?key|otp|pin|cvv|card_?number)/i;
const PLUMBING = /^(x-requested-with|__requestverificationtoken)$/i;
const untested = ep => ep.source === 'bundle' && !ep.count && !ep._overridden; // same rule as npm test
// Path IDs that come from an API description (id=1) and not from the site: a 404 then means "no such
// record", not a broken endpoint (same rule as npm test).
const guessedId = ep => ep.pathParams?.length && !ep.seenInTraffic && !ep.examplesFromSite;
const key = ep => `${ep.method} ${ep.path} ${ep.fixedBody ? JSON.stringify(ep.fixedBody) : ''}`;
const show = v => (typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v));

/** Other values a field can take: real values the pages sent first, then the dropdown's choices. */
function alternatives(ep, f, current) {
  const out = [];
  const label = v => ep.fieldInfo?.[f]?.options?.find(o => String(o.value) === String(v))?.label;
  for (const s of ep.valuesSeen?.[f] || []) out.push({ value: s.value, label: label(s.value), seen: true });
  for (const o of ep.fieldInfo?.[f]?.options || []) if (o.value !== '' && !out.some(x => String(x.value) === String(o.value))) out.push({ value: o.value, label: o.label });
  return out.filter(x => String(x.value) !== String(current ?? ''));
}

/** The example calls of one endpoint (not yet checked). */
export function buildExamples(ep) {
  const base = Object.fromEntries(Object.entries(exampleArgs(ep)).filter(([k]) => !PLUMBING.test(k)));
  if (WRITES(ep)) {
    const args = { ...base };
    for (const f of Object.keys(bodyFields(ep))) {
      if (f in args || PLUMBING.test(f) || SECRET.test(f) || ep.fixedBody?.[f] !== undefined) continue;
      const i = ep.fieldInfo?.[f];
      const v = i?.value ?? i?.options?.find(o => o.selected)?.value ?? i?.options?.find(o => o.value !== '')?.value;
      if (v !== undefined && v !== '') args[f] = v;
    }
    const needs = Object.keys(bodyFields(ep)).filter(f => !(f in args) && !PLUMBING.test(f) && ep.fixedBody?.[f] === undefined);
    return [{ title: 'Example values (not called: it changes data)', args, needs, checked: 'not-called' }];
  }
  const out = [{ title: (ep.count || ep.seenInTraffic) && ep.bodyExample != null ? "As the site's page sends it" : 'With the example values', args: base }];
  // Variants: one field changed, preferring fields the site's pages really vary.
  const fields = [...new Set([...Object.keys(bodyFields(ep)), ...(ep.queryParams || []).map(q => q.name)])]
    .filter(f => !PLUMBING.test(f) && !SECRET.test(f) && !(ep.pathParams || []).some(p => p.name === f))
    .map(f => ({ f, alts: alternatives(ep, f, base[f]) }))
    .filter(x => x.alts.length)
    .sort((a, b) => (b.alts.some(x => x.seen) - a.alts.some(x => x.seen)) || (b.alts.length - a.alts.length));
  for (const { f, alts } of fields.slice(0, 2)) {
    const alt = alts[0];
    out.push({ title: `${f} = ${show(alt.value)}${alt.label && alt.label !== String(alt.value) ? ` (${alt.label})` : ''}`, args: { ...base, [f]: alt.value }, changes: f });
  }
  return out;
}

/** What an answer holds: HTTP status, number of records, and a fingerprint to compare answers. */
function grade(r) {
  const text = r.content.map(c => c.text || '').join('\n');
  const status = Number(text.match(/^HTTP (\d+)/)?.[1]) || null;
  // The data starts after the header lines (HTTP status, decoding note, explanation): at the first { or [ line.
  const lines = text.split('\n');
  const at = lines.findIndex(l => /^[[{]/.test(l));
  const body = (at >= 0 ? lines.slice(at) : lines.slice(1)).join('\n').trim();
  let records = null, shape = null;
  try {
    const v = JSON.parse(body);
    shape = answerShape(v);
    // The longest list in the answer (up to 3 levels deep): {"data": {"rows": [...]}} counts its rows.
    const longest = (x, depth) => {
      if (Array.isArray(x)) return Math.max(x.length, ...(depth ? x.slice(0, 3).map(y => longest(y, depth - 1)) : [-1]));
      if (x && typeof x === 'object' && depth) return Math.max(-1, ...Object.values(x).map(y => longest(y, depth - 1)));
      return -1;
    };
    const n = longest(v, 3);
    records = n >= 0 ? n : v && typeof v === 'object' ? (Object.keys(v).length ? 1 : 0) : v === null || v === '' || v === false ? 0 : 1;
  } catch { records = body ? 1 : 0; }
  const checked = r.isError ? (status === 403 ? 'denied' : 'failed') : records === 0 ? 'empty' : 'ok';
  return { checked, status, records, shape, note: r.isError ? body.replace(/\s+/g, ' ').slice(0, 160) : undefined, print: createHash('sha1').update(body).digest('hex') };
}

/**
 * Build every endpoint's examples, call the reads through the generated server, and store the
 * results in endpoints.json ("examples"). Returns counts for the summary line.
 */
export async function checkExamples(outDir, { maxCalls = 80, log = () => {} } = {}) {
  const file = join(outDir, 'endpoints.json');
  const catalog = JSON.parse(readFileSync(file, 'utf8'));
  const counts = { built: 0, called: 0, ok: 0, empty: 0, failed: 0, denied: 0, 'no-id': 0, changed: 0, skipped: 0 };
  const client = new Client({ name: 'site2mcp-examples', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(resolve(outDir), 'server.js').split('\\').join('/')], cwd: dirname(resolve(outDir)), env: getDefaultEnvironment(), stderr: 'ignore' });
  let tools = new Set();
  try {
    await client.connect(transport);
    tools = new Set((await client.listTools()).tools.map(t => t.name));
  } catch (e) {
    log(`Examples: built, but not checked (the server did not start: ${e.message})`);
  }
  // The server may rename a tool (see safeToolNames): find each endpoint's tool by method, path and action.
  const { loadCatalog } = await import('../runtime/catalog.js');
  // Examples are built from the endpoint as the server sees it: overrides.json applied (name, example values, hidden).
  const served = new Map(loadCatalog(outDir, () => {}).catalog.endpoints.map(e => [key(e), e]));

  // Real values first (seen in traffic, real IDs), guessed IDs last: the call limit goes where it tells most.
  const order = [...catalog.endpoints].sort((a, b) => (guessedId(served.get(key(a)) || a) ? 1 : 0) - (guessedId(served.get(key(b)) || b) ? 1 : 0));
  for (const stored of order) {
    const ep = served.get(key(stored));
    if (!ep) { delete stored.examples; continue; } // hidden in overrides.json
    const examples = buildExamples(ep);
    stored.examples = examples;
    delete stored.answer;
    counts.built += examples.length;
    const name = ep.name;
    const callable = tools.size && !WRITES(ep) && !ep.page && !untested(ep);
    let basePrint = null;
    for (const ex of examples) {
      if (ex.checked === 'not-called') continue;
      if (!callable || counts.called >= maxCalls) {
        ex.checked = 'not-called';
        ex.reason = !tools.size ? 'the server did not start' : untested(ep) ? 'found only in the site\'s JavaScript, never seen running' : ep.page ? 'returns a whole HTML page' : 'call limit reached during generation';
        counts.skipped++;
        continue;
      }
      const req = tools.has(name) ? { name, arguments: callArgs(ep, ex.args) } : tools.has('call_endpoint') ? { name: 'call_endpoint', arguments: endpointArgs(ep, ex.args) } : null;
      if (!req) { ex.checked = 'not-called'; ex.reason = 'no tool for it'; counts.skipped++; continue; }
      counts.called++;
      let g;
      try { g = grade(await client.callTool(req, undefined, { timeout: 30000 })); }
      catch (e) { g = { checked: 'failed', status: null, records: null, note: e.message.slice(0, 160) }; }
      if (g.checked === 'failed' && g.status === 404 && guessedId(ep)) { g.checked = 'no-id'; g.note = 'the example ID does not exist on this site (no real ID was found during the scan)'; }
      Object.assign(ex, { checked: g.checked, status: g.status, records: g.records, ...(g.note ? { note: g.note } : {}), checkedAt: new Date().toISOString().slice(0, 10) });
      counts[g.checked]++;
      if (!ex.changes) {
        basePrint = g.print;
        // What the answer looks like, for the tool description (instead of a raw response sample).
        if (g.checked === 'ok' && g.shape) stored.answer = { ...g.shape, checkedAt: ex.checkedAt };
      }
      else if (basePrint && g.print && g.checked === 'ok') { ex.changesAnswer = g.print !== basePrint; if (ex.changesAnswer) counts.changed++; }
    }
  }
  await client.close().catch(() => {});
  writeFileSync(file, JSON.stringify(catalog, null, 2));
  // ENDPOINTS.md was written before the checks: write it again with their results.
  const served2 = loadCatalog(outDir, () => {}).catalog;
  writeFileSync(join(outDir, 'ENDPOINTS.md'), endpointsMarkdown(served2.name, served2.baseUrl, served2.endpoints));
  log(`Examples: ${counts.built} built; ${counts.called} read calls checked: ${counts.ok} with data, ${counts.empty} empty, ${counts.failed} failed, ${counts.denied} no permission` + (counts['no-id'] ? `, ${counts['no-id']} with a guessed ID that does not exist` : '') +
    (counts.changed ? `; ${counts.changed} variants changed the answer` : '') + (counts.skipped ? `; ${counts.skipped} reads not called (never seen running, or over the call limit)` : '') + '; writes are never called');
  return counts;
}
