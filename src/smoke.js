// Quick check after generating: start the new MCP server the way an agent would, list its
// tools, and make one read call. Only reads are called (a demo endpoint seen in real traffic).

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { join, dirname, resolve } from 'node:path';
import { exampleArgs } from '../runtime/catalog.js';

const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${what} took longer than ${ms / 1000} s`)), ms))]);

/** Returns { ok, startMs, tools, call: {name, status, ok, note} | null, error } */
export async function smokeTest(outDir, demo) {
  const started = Date.now();
  // Like an agent or the MCP Inspector: a minimal environment, no settings passed in.
  const client = new Client({ name: 'site2mcp-check', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(resolve(outDir), 'server.js').split('\\').join('/')], cwd: dirname(resolve(outDir)), env: getDefaultEnvironment(), stderr: 'ignore' });
  try {
    await withTimeout(client.connect(transport), 20000, 'Starting the server');
    const startMs = Date.now() - started;
    const { tools } = await withTimeout(client.listTools(), 10000, 'Listing tools');
    // Names every MCP client accepts (Claude, Cursor, VS Code, Inspector): one bad name can make a client drop the server.
    const seen = new Set(), invalid = [];
    for (const t of tools) {
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(t.name)) invalid.push(`tool name "${t.name}"`);
      if (seen.has(t.name)) invalid.push(`tool "${t.name}" twice`);
      seen.add(t.name);
      for (const k of Object.keys(t.inputSchema?.properties || {})) if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(k)) invalid.push(`${t.name}: field "${k}"`);
    }
    if (invalid.length) return { ok: false, error: `${invalid.length} tool name(s) MCP clients reject: ${invalid.slice(0, 3).join(', ')}` };
    let call = null;
    if (demo) {
      const names = new Set(tools.map(t => t.name));
      const args = exampleArgs(demo);
      const req = names.has(demo.name) ? { name: demo.name, arguments: callArgs(demo, args) }
        : names.has('call_endpoint') ? { name: 'call_endpoint', arguments: endpointArgs(demo, args) } : null;
      if (req) {
        const r = await withTimeout(client.callTool(req), 60000, `Calling ${demo.name}`);
        const text = r.content.map(c => c.text || '').join('\n');
        const status = Number(text.match(/^HTTP (\d+)/)?.[1]) || null;
        call = { name: demo.name, status, ok: !r.isError, note: r.isError ? text.replace(/\s+/g, ' ').slice(0, 120) : '' };
      }
    }
    return { ok: !call || call.ok, startMs, tools: tools.length, call };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    await client.close().catch(() => {});
  }
}

// Same split as the Swagger console: path values, query values, body fields.
function split(ep, args) {
  const p = new Set((ep.pathParams || []).map(x => x.name)), q = new Set((ep.queryParams || []).map(x => x.name));
  const path = {}, query = {}, body = {};
  for (const [k, v] of Object.entries(args)) (p.has(k) ? path : q.has(k) || ['GET', 'HEAD'].includes(ep.method) ? query : body)[k] = v;
  return { path, query, body };
}
const safeKey = n => n.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 64) || 'param';
export function callArgs(ep, args) {
  if (!(ep.pathParams || []).length && !(ep.queryParams || []).length) return args; // RPC-style tool: flat fields
  const { path, query, body } = split(ep, args);
  return { ...Object.fromEntries(Object.entries(path).map(([k, v]) => [safeKey(k), v])), ...(Object.keys(query).length ? { query } : {}), ...(Object.keys(body).length ? { body } : {}) };
}
export function endpointArgs(ep, args) {
  const { path, query, body } = split(ep, args);
  return { name: ep.name, path_params: path, ...(Object.keys(query).length ? { query } : {}), ...(Object.keys(body).length ? { body } : {}) };
}
