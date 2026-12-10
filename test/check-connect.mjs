#!/usr/bin/env node
// Checks that a generated MCP server connects and that every tool is accepted by the strictest
// MCP clients (Claude, Cursor, VS Code, the MCP Inspector).
// Usage: node check-connect.mjs [project folder]      (default: this folder)
// Exit code 0 = all good, 1 = a problem that would stop or break a client connection.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = resolve(process.argv[2] || here);
const server = join(dir, 'server.js').split('\\').join('/');
if (!existsSync(server)) { console.error(`No server.js in ${dir}`); process.exit(1); }

const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;      // Claude API / most clients
const PROP_KEY = /^[a-zA-Z0-9_.-]{1,64}$/;      // Claude API input_schema property keys
const problems = [], warnings = [];
const t0 = Date.now();
const secs = () => ((Date.now() - t0) / 1000).toFixed(1);

// Start it the way an agent does: full path, from a different working folder, no extra env.
const transport = new StdioClientTransport({ command: process.execPath, args: [server], cwd: dirname(dir), env: getDefaultEnvironment(), stderr: 'pipe' });
let stderr = '';
transport.stderr?.on('data', d => { stderr += d; });
const client = new Client({ name: 'site2mcp-check', version: '1.0.0' });
let badLine = null;
client.onerror = e => { badLine = badLine || String(e?.message || e); };

const timer = setTimeout(() => {
  console.error(`✗ No answer within 20 s. Server log:\n${stderr.slice(-2000)}`);
  process.exit(1);
}, 20000);

try {
  await client.connect(transport);
} catch (e) {
  clearTimeout(timer);
  console.error(`✗ Could not connect: ${e.message}\nServer log:\n${stderr.slice(-2000)}`);
  process.exit(1);
}
const connectS = secs();
const { tools } = await client.listTools();
clearTimeout(timer);

const seen = new Set();
for (const t of tools) {
  if (!TOOL_NAME.test(t.name)) problems.push(`tool name "${t.name}" has characters or a length clients reject`);
  if (seen.has(t.name)) problems.push(`tool name "${t.name}" is used twice`);
  seen.add(t.name);
  if (t.inputSchema?.type !== 'object') problems.push(`${t.name}: inputSchema is not an object schema`);
  for (const k of Object.keys(t.inputSchema?.properties || {})) {
    if (!PROP_KEY.test(k)) problems.push(`${t.name}: field "${k}" has characters clients reject`);
  }
  if (t.name.length > 50) warnings.push(`${t.name}: ${t.name.length} characters; Cursor shortens tools when server name + tool name > 60`);
  if (!t.description) warnings.push(`${t.name}: no description`);
}
if (badLine) problems.push(`the server wrote something that is not MCP to stdout: ${badLine}`);
await client.close();

console.log(`${problems.length ? '✗' : '✓'} connected in ${connectS} s, ${tools.length} tools${problems.length ? `, ${problems.length} problem(s)` : ', all accepted by MCP clients'}`);
for (const p of problems) console.log(`  ✗ ${p}`);
if (process.argv.includes('--verbose')) for (const w of warnings) console.log(`  ! ${w}`);
else if (warnings.length) console.log(`  (${warnings.length} note(s); add --verbose to see them)`);
process.exit(problems.length ? 1 : 0);
