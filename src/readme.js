// README.md for a generated project: how to start it, test 2–3 endpoints in Swagger
// (and with curl / PowerShell), then connect it to AI agents.

import { existsSync } from 'node:fs';
import { join, basename, relative, isAbsolute } from 'node:path';
import { loadCatalog, WRITES, groupOf, exampleArgs, actionKind, httpMethodFor, ACTION_LABEL } from '../runtime/catalog.js';

const isEmpty = r => {
  if (typeof r === 'string') { try { r = JSON.parse(r); } catch { return !r.trim(); } }
  if (r == null || r === '' || (Array.isArray(r) && !r.length)) return true;
  if (typeof r !== 'object' || Array.isArray(r)) return false;
  if (!Object.keys(r).length) return true;
  // An empty collection is no data: {"total": 0}, {"count": 0}, {"_embedded": {"elements": []}}, {"items": []}.
  if (r.total === 0 || r.count === 0) return true;
  const list = r._embedded?.elements ?? r.items ?? r.results ?? r.data;
  return Array.isArray(list) && !list.length;
};

/** The example for a demo: required values, path values and simple values; long optional filters are left out. */
function demoArgs(ep) {
  const required = new Set([...(ep.required || []), ...(ep.queryParams || []).filter(q => q.required).map(q => q.name)]);
  const optionalQuery = new Set((ep.queryParams || []).filter(q => !q.required).map(q => q.name));
  return Object.fromEntries(Object.entries(exampleArgs(ep)).filter(([k, v]) =>
    required.has(k) || !optionalQuery.has(k) || !((typeof v === 'string' && v.length > 40) || (v && typeof v === 'object'))));
}

/** What the answer looks like, in words. */
function expectText(r) {
  if (typeof r === 'string') {
    try { r = JSON.parse(r); } catch {
      // A sample cut off mid-way: still say what it starts with.
      const keys = [...r.slice(0, 2000).matchAll(/^\s{0,2}[{,]?\s*"([^"]+)"\s*:/gm)].map(m => m[1]);
      return /^\s*\[/.test(r) ? 'a list' : /^\s*\{/.test(r) ? `an object${keys.length ? ` with ${[...new Set(keys)].slice(0, 6).map(k => `\`${k}\``).join(', ')}` : ''}` : 'text';
    }
  }
  if (Array.isArray(r)) {
    const first = r.find(x => x && typeof x === 'object' && !Array.isArray(x));
    return `a list${first ? ` of items with ${Object.keys(first).slice(0, 6).map(k => `\`${k}\``).join(', ')}` : ''}`;
  }
  if (r && typeof r === 'object') return `an object with ${Object.keys(r).slice(0, 8).map(k => `\`${k}\``).join(', ')}`;
  return 'text';
}

/** 2–3 read endpoints that answered with data (your named ones first), plus one write endpoint. */
export function pickDemos(endpoints) {
  const paths = new Set(endpoints.map(e => e.path));
  // A main resource has a list and a detail endpoint (/projects and /projects/{id}).
  const isResource = ep => !ep.pathParams?.length && [...paths].some(p => p.startsWith(ep.path + '/{') && !p.slice(ep.path.length + 1).includes('/'));
  const complexity = ep => Object.values(demoArgs(ep)).filter(v => (typeof v === 'string' && v.length > 40) || (v && typeof v === 'object')).length;
  // How central a resource is: how many endpoint paths go through it (/projects/{id}/…, /work_packages/{id}/…).
  const centrality = ep => { const seg = ep.path.split('/').filter(Boolean).at(-1); return seg ? [...paths].filter(p => p.includes(`/${seg}/`)).length : 0; };
  const score = ep => (ep._overridden ? 20 : 0) + (isResource(ep) ? 6 : 0) + Math.min(ep.count || 0, 5) / 2 + Math.log2(1 + centrality(ep))
    + (ep.seenInTraffic || ep.source === 'network' || ep.source === 'har' ? 3 : 0) - complexity(ep) * 3
    + (/^(fetch|search|list|get_all|find)/.test(ep.name) ? 2 : 0)
    - ep.path.split('/').length / 4 - (/schema|form|context|capabilit|config|menu|count/i.test(ep.path + ep.name) ? 4 : 0);
  const reads = endpoints
    .filter(ep => !WRITES(ep) && !ep.page && ep.source !== 'bundle' && !isEmpty(ep.responseExample) && !/login|auth|token/i.test(ep.name))
    .sort((a, b) => score(b) - score(a));
  const realId = ep => ep.pathParams?.length && (ep.seenInTraffic || ep.examplesFromSite || ep.source !== 'openapi');
  const picked = [];
  // Two lists from different parts of the site, then one detail call with a real ID (shows path values).
  for (const ep of reads) {
    if (picked.length >= 2) break;
    if (!ep.pathParams?.length && !picked.some(p => groupOf(p) === groupOf(ep) && reads.length > 3)) picked.push(ep);
  }
  const detail = reads.find(ep => realId(ep) && !picked.includes(ep) && picked.some(p => ep.path.startsWith(p.path + '/{')))
    || reads.find(ep => realId(ep) && !picked.includes(ep));
  if (detail) picked.push(detail);
  for (const ep of reads) if (picked.length < 3 && !picked.includes(ep)) picked.push(ep);
  const write = endpoints.filter(ep => WRITES(ep) && ep.source !== 'bundle').sort((a, b) => score(b) - score(a))[0];
  return { reads: picked, write };
}

function demoSection(ep, i, port) {
  const args = demoArgs(ep);
  const kind = actionKind(ep), write = kind !== 'read';
  const method = httpMethodFor(ep);
  const inQuery = ['GET', 'DELETE'].includes(method);
  // Path values go into the URL, like in the console: /api/view_project/20
  const pathNames = new Set((ep.pathParams || []).map(p => p.name));
  const pathPart = (ep.pathParams || []).map(p => '/' + encodeURIComponent(String(args[p.name] ?? `{${p.name}}`))).join('');
  const rest = Object.fromEntries(Object.entries(args).filter(([k]) => !pathNames.has(k)));
  const queryNames = new Set((ep.queryParams || []).map(q => q.name));
  const queryArgs = inQuery ? rest : Object.fromEntries(Object.entries(rest).filter(([k]) => queryNames.has(k)));
  const bodyArgs = inQuery ? {} : Object.fromEntries(Object.entries(rest).filter(([k]) => !queryNames.has(k)));
  const qs = new URLSearchParams(Object.entries({ ...queryArgs, ...(write ? { confirm: 'true' } : {}) }).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)])).toString();
  const url = `http://localhost:${port}/api/${ep.name}${pathPart}${qs ? '?' + qs : ''}`;
  const json = Object.keys(bodyArgs).length ? JSON.stringify(bodyArgs) : '';
  const fillIn = [
    ...(ep.pathParams || []).map(p => `\`${p.name}\` = \`${args[p.name]}\``),
    ...Object.entries(inQuery ? rest : queryArgs).map(([k, v]) => `\`${k}\` = \`${typeof v === 'object' ? JSON.stringify(v) : v}\``),
  ];
  return [
    `### ${i}. \`${ep.name}\`: ${ACTION_LABEL[kind].split(' (')[0].toLowerCase()}`,
    '',
    (ep.description || ep.summary || '').split('\n')[0],
    '',
    `Site call: \`${ep.method} ${ep.path}\`${ep.fixedBody ? ` with ${Object.entries(ep.fixedBody).map(([k, v]) => `\`${k}=${v}\``).join(', ')}` : ''}${ep.method !== method ? `. The console shows it as **${method}** because it ${ACTION_LABEL[kind].split(' (')[0].toLowerCase()}.` : '.'}`,
    '',
    '**In Swagger:**',
    '',
    `1. Open the **${write ? '✏️ ' : ''}${groupOf(ep)}** section and click **${method} /api/${ep.name}${(ep.pathParams || []).map(p => `/{${p.name}}`).join('')}**.`,
    `2. Click **Try it out**.${fillIn.length ? ` The fields are already filled in: ${fillIn.join(', ')}.` : ''}${json ? ' The request body is already filled with an example:' : ''}`,
    ...(json ? ['', '   ```json', `   ${JSON.stringify(bodyArgs, null, 1).replace(/\n\s*/g, ' ')}`, '   ```'] : []),
    write ? '3. Set **confirm** to `true`. Only do this if you really want to change data on the site.' : '3. Change values if you like (for example another date).',
    `4. Click **Execute**. Expected: \`"ok": true\`, \`"http_status": 200\`, and in \`data\` ${expectText(ep.responseExample)}.`,
    '',
    '**Or from a terminal** (with `npm run api` running):',
    '',
    '```bash',
    `curl -s -X ${method} "${url}"${json ? ` -H "Content-Type: application/json" -d '${json}'` : ''}`,
    '```',
    '',
    '```powershell',
    `Invoke-RestMethod -Method ${method[0] + method.slice(1).toLowerCase()} -Uri "${url}"${json ? ` -ContentType 'application/json' -Body '${json}'` : ''}`,
    '```',
    '',
  ].join('\n');
}

/** Where this project keeps your login and personal data, and how to give it to someone else. */
function secretsSection(envVars = {}, outDir) {
  const has = k => envVars[k] != null && envVars[k] !== '';
  const keys = ['SITE_USERNAME', 'SITE_PASSWORD', 'SITE_TOKEN', 'SITE_REFRESH_TOKEN', 'SITE_COOKIES'].filter(has).map(k => `\`${k}\``);
  const rows = [
    keys.length ? `| \`mcp-config.json\`, \`vscode-mcp.json\` | ${keys.join(', ')} in the \`env\` block | Your login |` : null,
    existsSync(join(outDir, '.auth')) ? '| `.auth/` | `storage-state.json` (cookies), `token.json` (token) | Your session |' : null,
    existsSync(join(outDir, 'captures')) ? '| `captures/` | Recorded requests (HAR files) | Your data and session from the recording |' : null,
    '| `endpoints.json` | `responseExample` of each endpoint, and example values | Sample answers from the site: your data, maybe colleagues\' (emails, IDs) |',
    '| `overrides.json` | `defaults` | Values you set yourself, such as your employee or user ID |',
    '| `TEST-REPORT.md`, `PARAMETERS.md` | Test results | Parts of answers from the site |',
  ].filter(Boolean);
  return [
    '## Before you share this project',
    '',
    'This folder holds **your login and some of your data**. Before you give it to anyone, run:',
    '',
    '```bash',
    'npm run share',
    '```',
    '',
    `It makes a clean copy next to this folder (\`${basename(outDir)}-share\`):`,
    '',
    '- the login in `mcp-config.json` / `vscode-mcp.json` becomes `<your username>` / `<your password>`, token and cookies are removed;',
    '- `.auth/`, `captures/`, `node_modules/`, test reports and the sample answers in `endpoints.json` are left out;',
    '- your password, token, cookies and username are replaced with `<redacted>` in every other file;',
    '- then it lists what may still be yours (for example your IDs in `overrides.json`) so you can check it.',
    '',
    'Or clean it by hand. This is where everything is:',
    '',
    '| File | What | Why it matters |',
    '|---|---|---|',
    ...rows,
    '',
    '**Whoever gets the copy** runs `npm install` and `npx playwright install chromium` (once), puts their own login into `mcp-config.json` (`SITE_USERNAME`, `SITE_PASSWORD`) and the folder\'s full path into `args`, then `npm run api`. The server logs in by itself on the first call.',
    '',
    '`.gitignore` already keeps the login files, `captures/` and test reports out of git.',
    '',
  ].join('\n');
}

/**
 * The commands to run the project, as one block to copy: shown at the top of the project's README
 * and in the summary site2mcp prints when it finishes. The cd path is relative to the folder
 * site2mcp was run from (e.g. output\\my-site), or the full path when that is shorter to get right.
 */
export function quickStart(outDir, port = 3333) {
  const win = process.platform === 'win32';
  const rel = relative(process.cwd(), outDir);
  const where = !rel || rel.startsWith('..') || isAbsolute(rel) ? outDir : rel;
  const path = win ? where.split('/').join('\\') : where.split('\\').join('/');
  return [
    `cd ${/\s/.test(path) ? `"${path}"` : path}`,
    `npm run api        # Swagger page at http://localhost:${port}/docs`,
    'npm test           # calls every read endpoint, writes TEST-REPORT.md',
    'npm run inspector  # MCP Inspector (connecting can take 10–15 min; keep the page open and wait)',
  ];
}

export function readme({ name, baseUrl, outDir, serverPath, envVars, port = 3333 }) {
  const { catalog } = loadCatalog(outDir, () => {});
  const eps = catalog.endpoints;
  const { reads, write } = pickDemos(eps);
  const nRead = eps.filter(e => !WRITES(e)).length;

  return [
    `# ${name}`,
    '',
    `MCP server for **${baseUrl}**, generated by site2mcp. It knows ${eps.length} endpoints (${nRead} read, ${eps.length - nRead} write) and works with Claude, Cline, Cursor, VS Code, Gemini CLI and other MCP clients.`,
    '',
    'This folder also has an **API test console (Swagger UI)**: every endpoint with example values, so you can try them in the browser before connecting an AI agent.',
    '',
    '## Quick start',
    '',
    'Run these from the site2mcp folder. `npm run api` and `npm run inspector` keep running until you press **Ctrl+C**, so start each in its own terminal (after the `cd`).',
    '',
    '```powershell',
    ...quickStart(outDir, port),
    '```',
    '',
    'The sections below explain each step.',
    '',
    '## 1. Install',
    '',
    'Node.js 20 or later. In this folder:',
    '',
    '```bash',
    'npm install',
    '```',
    '',
    '## 2. Start the API test console',
    '',
    '```bash',
    'npm run api',
    '```',
    '',
    `Then open **http://localhost:${port}/docs**. Another port: \`PORT=3334 npm run api\` (PowerShell: \`$env:PORT=3334; npm run api\`).`,
    '',
    'What you see:',
    '',
    '- One section per page of the site. Sections marked ✏️ change data.',
    '- The method says what an endpoint does: **GET** reads, **POST** creates (or runs an action), **PUT/PATCH** changes, **DELETE** deletes. Each endpoint also shows the real call the site makes (many sites send everything as POST to one URL, with the action named in the body).',
    '- Each endpoint has a description, its parameters with example values, and a sample answer.',
    '- **Try it out** → **Execute** calls the real site with your saved login. The answer is in `data`; `http_status` is what the site returned.',
    '- Endpoints that change data only run with `confirm=true`.',
    '- The filter box at the top finds endpoints by name.',
    '',
    'The console talks to the site through this MCP server, so what works here works for AI agents. It only listens on your own computer (127.0.0.1). Stop it with **Ctrl+C**.',
    '',
    '## 3. Test these endpoints first',
    '',
    'These answered with data when the site was scanned. Dates below are from the day this file was made; the console fills in recent dates for you.',
    '',
    ...(reads.length ? reads.map((ep, i) => demoSection(ep, i + 1, port)) : ['No endpoint returned data during the scan. Open the console and try the endpoints in `ENDPOINTS.md`.', '']),
    ...(write ? [
      '### Optional: an endpoint that changes data',
      '',
      `\`${write.name}\`: ${(write.description || write.summary || '').split('\n')[0]}`,
      '',
      `It is in a ✏️ section of the console. It needs \`confirm=true\` and **really changes data on ${new URL(baseUrl).hostname}**, so use test values you can undo.`,
      '',
    ] : []),
    'If a call fails:',
    '',
    '- `http_status` 401, or "Not logged in": the login expired. Run site2mcp again, or put `SITE_USERNAME`/`SITE_PASSWORD` in `mcp-config.json` so the server logs in by itself.',
    '- `http_status` 500, or `data` is empty/null: usually a missing or wrong parameter. Compare with the example in the console and with `PARAMETERS.md` (if you ran the parameter test).',
    '- "Missing required argument(s)": fill in the fields it names.',
    '',
    '## 4. Try tools in the terminal (optional)',
    '',
    '```bash',
    'npm run try',
    '```',
    '',
    `Type \`list\`, then a tool name (for example \`${reads[0]?.name || 'current_date'}\`), and answer the prompts.`,
    '',
    '## 5. Test all endpoints at once (optional)',
    '',
    '```bash',
    'npm test                 # calls every read endpoint with its example values → TEST-REPORT.md',
    'npm run test:params      # tries parameter combinations per read endpoint → PARAMETERS.md',
    '```',
    '',
    '`PARAMETERS.md` lists every parameter of every endpoint: required, changes the result, or no effect seen. Endpoints that change data are skipped unless you run `npm test -- --include-writes` (this really changes data on the site). Add `-- --only name1,name2` to test just a few.',
    '',
    'Actions found only in the site JavaScript (never seen running) are skipped too: what they really do is unknown, and some `get…` actions send mail or messages. Test one on purpose with `-- --only <name>`, or all with `-- --include-untested`.',
    '',
    '## 6. Check it with the MCP Inspector (optional)',
    '',
    'The MCP Inspector is the official test page for MCP servers: it shows the tools exactly as an AI agent sees them.',
    '',
    '```bash',
    'npm run inspector',
    '```',
    '',
    'A browser page opens with **Transport: STDIO**, **Command: `node`** and **Arguments:** the full path to this project\'s `server.js` already filled in. The terminal prints the exact values. Click **Connect**, then **Tools → List Tools**, pick a tool, fill in the fields and click **Run Tool**.',
    '',
    '> **"Connection timed out" right away?** The Inspector page remembers the command, arguments, working directory and environment variables from the last server you opened, possibly another project. Check that they match what the terminal printed, or open the link in a **private/incognito window**, which starts with no saved settings.',
    '',
    '> ⏳ **Be patient when connecting.** Sometimes the Inspector takes **10–15 minutes** before it says *Connected*. After you click **Connect**, keep the page open and wait. Don\'t click Connect again or restart it over and over: each restart begins the wait again. If it still isn\'t connected after about 15 minutes, close the tab, stop it with Ctrl+C, run `npm run inspector` again and use the new link.',
    '',
    '- Don\'t add environment variables in the Inspector: the server reads your login from `mcp-config.json` itself.',
    '- If you type the path yourself, use forward slashes (`D:/folder/server.js`). The Inspector drops backslashes, so the server never starts and you get "Connection timed out".',
    '- If a call that logs in again takes long, raise **Configuration → Request Timeout** (for example to 120000).',
    '',
    '## 7. Connect it to your AI agent',
    '',
    'The agent starts the server itself; you don\'t run it. Add this entry, then restart the agent (or its MCP servers):',
    '',
    '**Claude Code**',
    '',
    '```bash',
    `claude mcp add ${name} --scope user -- node "${serverPath}"`,
    '```',
    '',
    '**Claude Desktop, Cline, Cursor, Windsurf, Gemini CLI**: in their MCP settings file (Claude Desktop: `claude_desktop_config.json`, Cline: `cline_mcp_settings.json`, Cursor: `~/.cursor/mcp.json`), under `"mcpServers"`:',
    '',
    '```json',
    `"${name}": { "command": "node", "args": ["${serverPath}"] }`,
    '```',
    '',
    '**VS Code**: in `.vscode/mcp.json`, under `"servers"`:',
    '',
    '```json',
    `"${name}": { "type": "stdio", "command": "node", "args": ["${serverPath}"] }`,
    '```',
    '',
    'No `env` block is needed: the server reads your login from `mcp-config.json` in this folder. (`mcp-config.json` and `vscode-mcp.json` are also complete configs with the login inline, if an agent needs that; settings passed by the agent win.)',
    '',
    reads[0] ? `Then ask, for example: "${askExample(reads[0])}".` : '',
    '',
    secretsSection(envVars, outDir),
    '## Files',
    '',
    '| File | What it is |',
    '|---|---|',
    '| `api.js` | The API test console (Swagger UI): `npm run api` |',
    '| `server.js` | The MCP server that agents start |',
    '| `try.mjs`, `test-endpoints.mjs`, `test-params.mjs` | Terminal tester and test scripts (`npm run try`, `npm test`, `npm run test:params`) |',
    '| `endpoints.json` | All endpoints. Rewritten when the site is scanned again |',
    '| `overrides.json` | Your own tool names, descriptions, required fields and defaults. Never overwritten |',
    '| `ENDPOINTS.md` | Readable list of every endpoint |',
    '| `mcp-config.json`, `vscode-mcp.json` | Configs for AI agents. **Contain your login**: see "Before you share this project" |',
    '| `share.mjs` | Makes a copy without your login: `npm run share` |',
    '| `npm run inspector` | Opens the MCP Inspector for this server |',
    '| `npm run check` | Checks that the server connects and that every tool is accepted by MCP clients (run it first when an agent or the Inspector can\'t connect) |',
    '| `.auth/` | Saved login (token, cookies), kept fresh by the server. **Do not share** |',
    '| `captures/` | Recorded site actions, imported again on every scan |',
    '',
    '## Settings',
    '',
    'Set in the `env` block of the MCP config (or your shell for `npm run api`):',
    '',
    '| Variable | Meaning |',
    '|---|---|',
    '| `SITE_READONLY=true` | Hide every endpoint that changes data |',
    '| `SITE_USERNAME`, `SITE_PASSWORD` | Log in again automatically when the session ends |',
    '| `SITE_UNTESTED_WRITES=true` | Also offer write actions that were found in the site\'s code but never tried |',
    '| `SITE_TOOL_MODE` | `each`, `compact` or `auto` |',
    '| `PORT` | Port of the API test console (default 3333) |',
    '',
  ].join('\n');
}

/** A first question to ask the agent, e.g. "Use list_work_packages to show work packages". */
export function askExample(ep) {
  if (!ep) return '';
  const what = (ep.description || ep.summary || '').split(/[.:(\n]/)[0]
    .replace(/^\s*(lists?|gets?|views?|shows?|returns?|retrieves?|fetch(es)?|reads?)\s+(all\s+|the\s+|a\s+|an\s+)?/i, '')
    .replace(/^[A-Z](?![A-Z])/, c => c.toLowerCase()).trim().slice(0, 80).trim();
  return what && !/^action /i.test(what) ? `Use ${ep.name} to show ${what}` : `Call ${ep.name} and summarise the result`;
}
