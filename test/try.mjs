// Interactive tester: starts a generated MCP server and lets you call its tools from the terminal.
//
// Usage: node test/try.mjs [output-dir]        (default: the only folder in output/)
//
// Commands:
//   list [word]            tools, optionally filtered by a word
//   <tool>                 call a tool; you are asked for each argument
//   <tool> {json}          call a tool with these arguments, e.g. get_my_entries {"fdate":"2026-12-09","tdate":"2026-12-09"}
//   info <tool>            the tool's description and arguments
//   raw on|off             show full responses (default: first 3000 characters)
//   help, quit

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import readline from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

let dir = process.argv[2];
if (!dir) {
  const outs = existsSync('output') ? readdirSync('output').filter(d => existsSync(join('output', d, 'mcp-config.json'))) : [];
  if (outs.length !== 1) { console.error(`Usage: node test/try.mjs output/<name>${outs.length ? `   (found: ${outs.join(', ')})` : ''}`); process.exit(1); }
  dir = join('output', outs[0]);
}
dir = resolve(dir);
const cfg = Object.values(JSON.parse(readFileSync(join(dir, 'mcp-config.json'), 'utf8')).mcpServers)[0];

const c = { dim: s => `\x1b[2m${s}\x1b[0m`, bold: s => `\x1b[1m${s}\x1b[0m`, green: s => `\x1b[32m${s}\x1b[0m`, red: s => `\x1b[31m${s}\x1b[0m`, cyan: s => `\x1b[36m${s}\x1b[0m`, yellow: s => `\x1b[33m${s}\x1b[0m` };

console.log(c.dim(`Starting ${existsSync(cfg.args.at(-1)) ? cfg.args.at(-1) : join(dir, 'server.js')} …`));
const client = new Client({ name: 'site2mcp-try', version: '1.0.0' });
await client.connect(new StdioClientTransport({
  command: cfg.command, args: existsSync(cfg.args.at(-1)) ? cfg.args : [join(dir, 'server.js')],
  env: { ...process.env, ...cfg.env, ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('SITE_'))) },
  stderr: 'ignore',
}));
const { tools } = await client.listTools();
const byName = new Map(tools.map(t => [t.name, t]));
let raw = false;

const writeHint = t => (t.annotations?.readOnlyHint === false ? c.yellow(' [changes data]') : '');
function list(word) {
  const w = (word || '').toLowerCase();
  const hits = tools.filter(t => !w || t.name.includes(w) || (t.description || '').toLowerCase().includes(w));
  for (const t of hits) console.log(`  ${c.cyan(t.name.padEnd(40))}${writeHint(t)} ${c.dim((t.description || '').split('\n')[0].slice(0, 80))}`);
  console.log(c.dim(`  ${hits.length} of ${tools.length} tools`));
}
function info(name) {
  const t = byName.get(name);
  if (!t) return console.log(c.red(`No tool "${name}". Try: list ${name}`));
  console.log(c.bold(t.name) + writeHint(t) + '\n' + (t.description || ''));
  const props = t.inputSchema?.properties || {};
  if (!Object.keys(props).length) return console.log(c.dim('No arguments.'));
  console.log(c.bold('\nArguments:'));
  for (const [k, p] of Object.entries(props)) console.log(`  ${c.cyan(k)}${(t.inputSchema.required || []).includes(k) ? c.red(' *') : ''}  ${c.dim(p.description || '')}`);
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
const lines = rl[Symbol.asyncIterator]();
const ask = async q => { process.stdout.write(q); const r = await lines.next(); if (r.done) return null; if (!process.stdin.isTTY) console.log(r.value); return r.value; };
const parse = v => { const s = v.trim(); if (!s) return undefined; try { return JSON.parse(s); } catch { return s; } };

async function call(name, json) {
  const t = byName.get(name);
  if (!t) return console.log(c.red(`No tool "${name}". Type "list" to see the tools.`));
  let args = {};
  if (json) {
    try { args = JSON.parse(json); } catch (e) { return console.log(c.red('Arguments are not valid JSON: ' + e.message)); }
  } else {
    const all = Object.entries(t.inputSchema?.properties || {});
    const isReq = ([k, p]) => (t.inputSchema.required || []).includes(k) || /^REQUIRED/.test(p.description || '');
    // Required arguments first; the raw body/query fields only when the tool has no proper arguments.
    const proper = all.filter(([k]) => k !== 'body' && k !== 'query');
    const props = [...all.filter(isReq), ...(proper.length ? proper : all).filter(e => !isReq(e))];
    if (props.length) console.log(c.dim('Enter a value for each argument, or press Enter to skip (defaults are used). JSON is allowed, e.g. {"a":1}.'));
    for (const [k, p] of props) {
      const req = isReq([k, p]);
      const v = await ask(`  ${c.cyan(k)}${req ? c.red('*') : ''} ${c.dim((p.description || '').slice(0, 110))}\n  > `);
      if (v === null) return;
      const val = parse(v);
      if (val !== undefined) args[k] = val;
    }
  }
  if (t.annotations?.readOnlyHint === false && !['generate_token', 'http_request', 'call_endpoint'].includes(name)) {
    const ok = await ask(c.yellow(`"${name}" changes data on the site. Run it? (yes/no) `));
    if (!/^y(es)?$/i.test(ok || '')) return console.log('Cancelled.');
  }
  console.log(c.dim(`→ ${name} ${JSON.stringify(args)}`));
  const started = Date.now();
  try {
    const r = await client.callTool({ name, arguments: args });
    const text = r.content.map(x => x.text ?? `[${x.type}]`).join('\n');
    const head = text.split('\n')[0];
    const body = text.slice(head.length + 1);
    console.log((r.isError ? c.red('✗ ') : c.green('✓ ')) + head + c.dim(`  (${Date.now() - started} ms)`));
    let out = body || (head.startsWith('HTTP') ? '' : '');
    try { out = JSON.stringify(JSON.parse(body), null, 2); } catch { /* keep text */ }
    if (!head.startsWith('HTTP')) out = text;
    console.log(raw || out.length <= 3000 ? out : out.slice(0, 3000) + c.dim(`\n… ${out.length - 3000} more characters (type "raw on" to see everything)`));
  } catch (e) { console.log(c.red('✗ ' + e.message)); }
}

console.log(`${c.green('Connected.')} ${tools.length} tools. Type ${c.bold('list')}, a tool name, ${c.bold('info <tool>')}, or ${c.bold('help')}.\n`);
while (true) {
  const line = await ask(c.bold('mcp> '));
  if (line === null) break;
  const [cmd, ...rest] = line.trim().split(/\s+/);
  const arg = line.trim().slice(cmd.length).trim();
  if (!cmd) continue;
  if (/^(quit|exit|q)$/i.test(cmd)) break;
  else if (cmd === 'help') console.log('  list [word] | <tool> | <tool> {json} | info <tool> | raw on|off | quit');
  else if (cmd === 'list') list(rest[0]);
  else if (cmd === 'info') info(rest[0]);
  else if (cmd === 'raw') { raw = rest[0] !== 'off'; console.log(`Full responses ${raw ? 'on' : 'off'}.`); }
  else await call(cmd, arg || null);
}
rl.close();
await client.close();
