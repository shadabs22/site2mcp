// Smoke test: start a generated MCP server and call its tools.
// Usage: node test/mcp-client.mjs <output-dir> [toolName jsonArgs]...
// SITE_* variables set in your shell override the ones in mcp-config.json.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const [dir, ...calls] = process.argv.slice(2);
const cfg = Object.values(JSON.parse(readFileSync(join(dir, 'mcp-config.json'), 'utf8')).mcpServers)[0];
const client = new Client({ name: 'smoke-test', version: '1.0.0' });
await client.connect(new StdioClientTransport({ command: cfg.command, args: existsSync(cfg.args.at(-1)) ? cfg.args : [join(dir, 'server.js')], env: { ...process.env, ...cfg.env, ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('SITE_'))) }, stderr: 'inherit' }));
const { tools } = await client.listTools();
console.log('TOOLS:', tools.map(t => t.name).join(', '));
for (let i = 0; i < calls.length; i += 2) {
  if (calls[i] === '@fetch') { await fetch(calls[i + 1]); console.log('fetched', calls[i + 1]); continue; }
  const r = await client.callTool({ name: calls[i], arguments: JSON.parse(calls[i + 1] || '{}') });
  console.log(`\n> ${calls[i]} ${calls[i + 1] || ''}${r.isError ? '  [ERROR]' : ''}\n` + r.content.map(c => c.text ?? `[${c.type}]`).join('\n').slice(0, 600));
}
await client.close();
