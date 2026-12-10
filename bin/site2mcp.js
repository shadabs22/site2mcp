#!/usr/bin/env node
// site2mcp: log in to a website, record its API endpoints, generate an MCP server.

import { parseArgs } from 'node:util';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { chromium } from 'playwright';
import { login, readCsrfMeta, settle } from '../src/login.js';
import { Recorder } from '../src/capture.js';
import { crawl } from '../src/crawl.js';
import { discoverOpenApi, openapiToEndpoints } from '../src/openapi.js';
import { probeIds } from '../src/probe.js';
import { smokeTest } from '../src/smoke.js';
import { checkExamples } from '../src/examples.js';
import { pickDemos, askExample, quickStart } from '../src/readme.js';
import { loadCatalog } from '../runtime/catalog.js';
import { recordsToEndpoints, mergeEndpoints, uniqueNames, isWrite, addBundleEndpoints, fillPathExamples, addAjaxEndpoints, applyForms } from '../src/normalize.js';
import { extractRpcCalls, extractAjaxCalls } from '../src/bundle.js';
import { readdirSync, existsSync } from 'node:fs';
import { detectAuth, detectDefaultHeaders, writeOutput } from '../src/generate.js';
import { detectTokenProvider } from '../src/tokens.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const HELP = `site2mcp: turn a website's API into an MCP server

Usage:
  node bin/site2mcp.js --url <site> --username <user> [options]

Login
  --url <url>              Site to analyse (required)
  --username <user>        Login name or email
  --password <pass>        Password. Safer: set SITE_PASSWORD, or leave out to be asked
  --login-url <url>        Login page, if the start page has no login form
  --user-selector <css>    CSS selector of the username field (if auto-detect fails)
  --pass-selector <css>    CSS selector of the password field
  --submit-selector <css>  CSS selector of the login button
  --manual-login           Open a browser window and log in yourself (SSO, MFA, captcha)
  --token <token>          Use this API token instead of the captured session
  --token-header <name>    Header for --token (default Authorization)
  --token-scheme <scheme>  Prefix for --token (default Bearer; "none" for raw)

Discovery
  --max-pages <n>          Pages to crawl after login (default 30; 0 = no crawl)
  --start <path>           Extra page to start crawling from (repeatable), e.g. /projects
  --exclude <regex>        Don't crawl URLs matching this
  --record                 After crawling, keep a browser open so you can click through
                           the actions you want (create, edit, delete…). Press Enter here when done
  --har <file>             Also import a HAR file exported from DevTools → Network (repeatable)
  --openapi <url|file>     OpenAPI/Swagger spec to import (otherwise common locations are tried)
  --no-openapi             Don't look for an OpenAPI spec
  --include-host <host>    Also record calls to this host (repeatable), e.g. api.other.com
  --headed                 Show the browser
  --insecure               Ignore TLS certificate errors

Output
  --name <name>            MCP server name (default: from the host name)
  --out <dir>              Output folder (default: ./output/<name>)
  --save-credentials       Put username/password in the MCP config so the server can log in
                           again when the session expires
  --no-install             Don't run npm install in the generated folder
  --no-bundle              Don't read the site's JavaScript for extra actions and parameters
  --no-examples            Don't call read endpoints at the end to check their example calls
  --no-probe               Don't call list endpoints (GET only) to find real example IDs
  --debug                  Write every recorded request to <out>/requests.log
`;

const { values: a } = parseArgs({
  options: {
    url: { type: 'string' }, username: { type: 'string' }, password: { type: 'string' },
    'login-url': { type: 'string' }, 'user-selector': { type: 'string' }, 'pass-selector': { type: 'string' }, 'submit-selector': { type: 'string' },
    'manual-login': { type: 'boolean' }, token: { type: 'string' }, 'token-header': { type: 'string' }, 'token-scheme': { type: 'string' },
    'max-pages': { type: 'string' }, start: { type: 'string', multiple: true }, exclude: { type: 'string' },
    record: { type: 'boolean' }, har: { type: 'string', multiple: true }, openapi: { type: 'string', multiple: true },
    'no-openapi': { type: 'boolean' }, 'include-host': { type: 'string', multiple: true },
    headed: { type: 'boolean' }, insecure: { type: 'boolean' },
    name: { type: 'string' }, out: { type: 'string' }, 'save-credentials': { type: 'boolean' }, 'no-install': { type: 'boolean' }, 'no-bundle': { type: 'boolean' }, 'no-probe': { type: 'boolean' }, 'no-examples': { type: 'boolean' },
    debug: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

const log = (...m) => console.error(...m);

function ask(question, { hidden = false } = {}) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  if (hidden) rl._writeToOutput = s => { if (s.includes(question)) process.stderr.write(s); };
  return new Promise(res => rl.question(question, ans => { rl.close(); if (hidden) process.stderr.write('\n'); res(ans); }));
}

/** Wait for Enter in the terminal, or for the browser window to be closed. */
function waitForUser(message, browser) {
  log(message);
  return new Promise(res => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    const done = () => { rl.close(); res(); };
    rl.once('line', done);
    browser.once('disconnected', done);
  });
}

async function main() {
  if (a.help || !a.url) { console.log(HELP); process.exit(a.help ? 0 : 1); }
  const baseUrl = new URL(a.url).href.replace(/\/+$/, '');
  const host = new URL(baseUrl).hostname;
  const name = (a.name || host.replace(/^www\./, '')).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const outDir = resolve(a.out || join(ROOT, 'output', name));
  const maxPages = a['max-pages'] !== undefined ? Number(a['max-pages']) : 30;
  const selectors = { user: a['user-selector'], pass: a['pass-selector'], submit: a['submit-selector'] };
  const needBrowser = !!(a.username || a['manual-login'] || a.record || maxPages > 0 || !a.har?.length);

  let password = a.password || process.env.SITE_PASSWORD;
  if (a.username && !password && !a['manual-login']) password = await ask(`Password for ${a.username}: `, { hidden: true });

  const recorder = new Recorder({ baseUrl, includeHosts: a['include-host'] || [] });
  let storageState = null, openapi = null, csrfMeta = null;

  // HAR files saved in <out>/captures are imported on every run, so recorded actions are kept.
  const capturesDir = join(outDir, 'captures');
  const savedHars = existsSync(capturesDir) ? readdirSync(capturesDir).filter(f => f.endsWith('.har')).map(f => join(capturesDir, f)) : [];
  for (const f of [...(a.har || []), ...savedHars]) {
    const { added, cookies } = await recorder.addHar(resolve(f));
    log(`HAR ${f}: ${added} API requests`);
    if (cookies.length && !needBrowser) storageState = { cookies, origins: [] };
  }

  if (needBrowser) {
    const headed = !!(a.headed || a['manual-login'] || a.record);
    const browser = await chromium.launch({ headless: !headed });
    const context = await browser.newContext({ ignoreHTTPSErrors: !!a.insecure, viewport: { width: 1366, height: 900 } });
    recorder.attach(context);
    const page = await context.newPage();

    try {
      if (a['manual-login']) {
        await page.goto(a['login-url'] || baseUrl, { waitUntil: 'domcontentloaded' });
        await waitForUser('\nLog in in the browser window, then press Enter here.', browser);
      } else if (a.username) {
        log(`Logging in to ${baseUrl} as ${a.username}…`);
        const res = await login(page, { url: baseUrl, loginUrl: a['login-url'], username: a.username, password, selectors, log: m => log('  ' + m) });
        if (!res.ok) {
          log(`Login failed: ${res.message}\nTry --headed to watch, the --*-selector options, or --manual-login.`);
          await browser.close();
          process.exit(2);
        }
        log(`Logged in. Now at ${res.url}`);
      } else {
        await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
        await settle(page);
      }
      csrfMeta = await readCsrfMeta(page);

      if (!a['no-openapi']) {
        log('Looking for an OpenAPI/Swagger spec…');
        openapi = await discoverOpenApi(context.request, baseUrl, a.openapi || [], log);
        log(openapi ? `  found ${openapi.url}` : '  none found');
      }

      if (maxPages > 0) {
        log(`Crawling up to ${maxPages} pages…`);
        const starts = [page.url(), baseUrl, ...(a.start || []).map(s => new URL(s, baseUrl).href)];
        const n = await crawl(page, {
          startUrls: starts, maxPages, log: m => log('  ' + m),
          exclude: a.exclude ? new RegExp(a.exclude, 'i') : null,
          isAllowed: h => recorder.hostAllowed(h),
        });
        log(`Crawled ${n} pages, ${recorder.records.length} API requests so far.`);
      }

      if (a.record) {
        await page.goto(baseUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
        await waitForUser(
          '\nRECORD MODE: use the site in the browser window. Every API call is recorded, including\n' +
          'creates, edits and deletes, which really happen on the site. Press Enter here (or close the window) when done.', browser);
      }
      await recorder.flush();
      if (browser.isConnected()) storageState = await context.storageState();
    } finally {
      if (browser.isConnected()) await browser.close();
    }
  } else if (a.openapi?.length && !a['no-openapi']) {
    openapi = await discoverOpenApi(null, baseUrl, a.openapi, log);
  }

  if (a.debug) {
    const { mkdir, writeFile } = await import('node:fs/promises');
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, 'requests.log'), recorder.records.map(r =>
      `${r.status} ${r.method} ${r.resourceType} ${r.url.split('?')[0]} ${r.responseContentType}
    query: ${[...new URL(r.url).searchParams.keys()].join(',')}
    content-type: ${r.requestHeaders?.['content-type'] || ''}
    body: ${(r.postData || '').slice(0, 300).replace(/\s+/g, ' ')}`).join('\n'));
    log(`Wrote ${recorder.records.length} requests to ${join(outDir, 'requests.log')}`);
  }

  // ---- build the catalog ----
  const networkEps = recordsToEndpoints(recorder.records);
  let bundleInfo = null;
  if (!a['no-bundle'] && recorder.scripts?.size) {
    const sources = [...recorder.scripts.values()];
    bundleInfo = addBundleEndpoints(networkEps, keys => extractRpcCalls(sources, keys));
    // AJAX calls in the pages' own scripts ($.ajax, $.post, fetch, axios): common on server-rendered sites.
    const ajax = addAjaxEndpoints(networkEps, extractAjaxCalls(sources), new URL(baseUrl).origin);
    bundleInfo.added += ajax.added; bundleInfo.enriched += ajax.enriched;
    if (bundleInfo.added || bundleInfo.enriched) log(`JavaScript: ${bundleInfo.added} more actions, parameter lists for ${bundleInfo.enriched} known ones`);
  }
  // Forms and dropdowns of the pages: fields, labels, required fields and allowed values, without calling anything.
  let valueLabels = null;
  if (recorder.pages?.size) {
    const f = applyForms(networkEps, recorder.pages, new URL(baseUrl).origin);
    if (f.forms) log(`Forms: ${f.forms} forms and ${f.dropdowns} dropdowns read; fields described for ${f.linked - f.added} endpoints, ${f.added} more found`);
    valueLabels = f.valueLabels;
  }
  const specEps = openapi ? openapiToEndpoints(openapi, baseUrl) : [];
  const endpoints = uniqueNames(mergeEndpoints(specEps, networkEps))
    .sort((x, y) => x.path.localeCompare(y.path) || x.method.localeCompare(y.method));
  const realIds = fillPathExamples(endpoints, recorder.records);
  if (realIds) log(`Example IDs: real values from the site for ${realIds} endpoints`);
  if (!endpoints.length) {
    log('\nNo API endpoints found. Try --record and click through the site, --start <path>, or --har.');
    process.exit(3);
  }

  const auth = detectAuth(recorder.records, { token: a.token, tokenHeader: a['token-header'], tokenScheme: a['token-scheme'] });
  if (auth.mode === 'cookie' && csrfMeta && !auth.csrfHeader) auth.csrfHeader = 'X-CSRF-Token';
  const defaultHeaders = detectDefaultHeaders(recorder.records);
  if (!a['no-probe']) await probeIds(endpoints, { storageState, auth, defaultHeaders, log });
  const credentials = a['save-credentials'] && a.username && password ? { username: a.username, password } : null;

  const token = detectTokenProvider(recorder, {
    bearer: auth.mode === 'token' ? auth.token : null, username: a.username, password,
  });

  const { config, serverPath } = await writeOutput({
    outDir, name, baseUrl, endpoints, auth,
    defaultHeaders,
    storageState: auth.mode === 'cookie' || storageState?.cookies?.length ? storageState : null,
    login: { loginUrl: a['login-url'] || null, selectors: Object.fromEntries(Object.entries(selectors).filter(([, v]) => v)) },
    openapiUrl: openapi?.url, valueLabels, credentials, install: !a['no-install'], log, token,
  });

  const reads = endpoints.filter(e => !isWrite(e)).length;
  const { catalog: finalCatalog } = loadCatalog(outDir, () => {});
  const { reads: demos } = pickDemos(finalCatalog.endpoints);
  const fwd = p => p.split(String.fromCharCode(92)).join('/');
  const line = (label, text) => `  ${label.padEnd(11)} ${text}`;

  // Quick live check: the server starts like an agent would start it, and answers a read call.
  let check = null;
  if (existsSync(join(outDir, 'node_modules', '@modelcontextprotocol'))) {
    log('Checking the new MCP server…');
    check = await smokeTest(outDir, demos[0]);
    // Example calls for every endpoint; the reads are called once to see what they return.
    if (check.ok !== false && !a['no-examples']) {
      log('Checking example calls (reads only)…');
      try { await checkExamples(outDir, { log }); } catch (e) { log(`Examples: not checked (${e.message})`); }
    }
  }
  const checkText = !check ? 'skipped (run npm install in the folder first)'
    : check.error ? `✗ ${check.error}`
    : `✓ starts in ${(check.startMs / 1000).toFixed(1)} s   ✓ ${check.tools} tools` + (check.call
      ? (check.call.ok ? `   ✓ ${check.call.name} answered (HTTP ${check.call.status})` : `   ✗ ${check.call.name}: ${check.call.note}`) : '');

  const bySource = k => finalCatalog.endpoints.filter(k).length;
  const sources = [
    openapi ? `${specEps.length} from the site's API description` : '',
    `${bySource(e => e.source !== 'bundle' && e.source !== 'openapi')} from traffic`,
    bySource(e => e.source === 'bundle' && e.foundIn !== 'form') ? `${bySource(e => e.source === 'bundle' && e.foundIn !== 'form')} from the site's JavaScript` : '',
    bySource(e => e.foundIn === 'form') ? `${bySource(e => e.foundIn === 'form')} from the site's forms` : '',
  ].filter(Boolean).join(', ');
  const loginText = (auth.mode === 'token' ? `token (${auth.scheme !== 'none' ? auth.scheme : auth.header})` : 'session cookies')
    + (token ? ', renewed automatically' : '') + (credentials ? ', logs in again by itself' : auth.mode === 'cookie' ? ' (they expire: re-run with --save-credentials to stay logged in)' : '');
  const entry = `"${name}": { "command": "node", "args": ["${fwd(serverPath)}"] }`;
  const ask = demos[0] ? `"${askExample(demos[0])}"` : '';

  log(`
${check?.ok === false ? '⚠' : '✓'} MCP server ready: ${name}

${line('Site', baseUrl)}
${line('Endpoints', `${finalCatalog.endpoints.length}: ${['read', 'create', 'update', 'delete', 'action'].map(k => `${finalCatalog.endpoints.filter(e => e.action === k).length} ${k === 'action' ? 'other actions' : k}`).join(', ')}`)}
${line('', `found: ${sources}`)}
${line('Login', loginText)}
${line('Folder', outDir)}
${line('Check', checkText)}

Quick start: copy and run (npm run api and npm run inspector keep running: use one terminal each)
${quickStart(outDir).map(l => '     ' + l).join('\n')}

1. Try it in your browser (Swagger)
     cd "${outDir}"
     npm run api            then open http://localhost:3333/docs
${demos.length ? `   Start with ${demos.map(d => d.name).join(', ')}: steps in README.md, section 3.\n` : ''}
2. Test it
     npm test               calls every read endpoint, writes TEST-REPORT.md
     npm run inspector      opens the MCP Inspector in your browser (click Connect)
     npm run try            try the tools in the terminal

3. Connect your AI agent, then restart it
   Claude Code:
     claude mcp add ${name} --scope user -- node "${fwd(serverPath)}"
   Claude Desktop, Cline, Cursor, Windsurf, Gemini CLI: add under "mcpServers":
     ${entry}
   VS Code (.vscode/mcp.json): add under "servers":
     "${name}": { "type": "stdio", "command": "node", "args": ["${fwd(serverPath)}"] }
   No "env" block needed: the server reads your login from mcp-config.json.${ask ? `\n   Then ask your agent: ${ask}` : ''}

Your login is in mcp-config.json and .auth/ in that folder. To give the project to someone: npm run share
README.md explains all of this; ENDPOINTS.md lists every endpoint.
`);
}

main().catch(e => { log(e.stack || e.message); process.exit(1); });
