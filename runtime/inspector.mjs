#!/usr/bin/env node
// npm run inspector: opens the official MCP Inspector for this server.
// It passes the FULL path to server.js (with forward slashes, which the Inspector keeps),
// and this folder as the working directory. So it still works when the Inspector page
// remembers a folder, command or arguments from another project.
import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url)).split('\\').join('/');
const server = `${dir}/server.js`;

console.log(`
MCP Inspector for this server
  Transport : STDIO
  Command   : node
  Arguments : ${server}
  Working directory : ${dir}   (or leave it empty)
  Environment variables : none needed (the server reads mcp-config.json itself)

If the page shows other values (left over from another project), change them to these,
or open the link in a private/incognito window, which starts with no saved settings.
`);

const q = s => (/\s/.test(s) ? `"${s}"` : s);
const child = spawn(`npx -y @modelcontextprotocol/inspector --cwd ${q(dir)} node ${q(server)}`, {
  stdio: 'inherit', shell: true, cwd: dir,
});
child.on('exit', code => process.exit(code ?? 0));
