// Writes a self-contained MCP server folder plus ready-to-paste client configs.

import { mkdir, writeFile, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMutating, isWrite } from './normalize.js';
import { readme } from './readme.js';
import { loadCatalog, actionKind, httpMethodFor, exampleLines, exampleOutcome } from '../runtime/catalog.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SECRET_HEADER = /(auth|token|csrf|xsrf|key|session|cookie|signature|trace|request-id|datadog|sentry|^b3|traceparent|baggage)/i;

/** Work out how the site authenticates from the recorded traffic. */
export function detectAuth(records, { token, tokenHeader, tokenScheme } = {}) {
  const auth = { mode: 'cookie', header: 'Authorization', scheme: 'Bearer', token: null, csrfHeader: null };
  if (token) return { ...auth, mode: 'token', token, header: tokenHeader || 'Authorization', scheme: tokenScheme ?? 'Bearer' };

  const withHeaders = records.filter(r => r.requestHeaders);
  const latest = name => [...withHeaders].reverse().find(r => r.requestHeaders[name])?.requestHeaders[name];
  const authz = latest('authorization');
  if (authz) {
    const m = authz.match(/^(\w+)\s+(.+)$/);
    return { ...auth, mode: 'token', scheme: m ? m[1] : 'none', token: m ? m[2] : authz };
  }
  for (const h of ['x-api-key', 'api-key', 'apikey', 'x-auth-token', 'x-access-token', 'x-token']) {
    const v = latest(h);
    if (v) return { ...auth, mode: 'token', header: h, scheme: 'none', token: v };
  }
  const csrf = withHeaders.filter(r => isMutating(r.method)).flatMap(r => Object.keys(r.requestHeaders))
    .find(h => /csrf|xsrf/i.test(h));
  return { ...auth, csrfHeader: csrf || null };
}

/** Non-secret custom headers the app sends on most API calls (e.g. X-Requested-With). */
export function detectDefaultHeaders(records) {
  const api = records.filter(r => r.requestHeaders && (r.resourceType === 'xhr' || r.resourceType === 'fetch'));
  if (!api.length) return {};
  const counts = new Map();
  for (const r of api) for (const [k, v] of Object.entries(r.requestHeaders)) {
    if (!k.startsWith('x-') || SECRET_HEADER.test(k)) continue;
    const key = `${k}\n${v}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const out = {};
  for (const [key, n] of counts) {
    const [k, v] = key.split('\n');
    if (n / api.length >= 0.5 || k === 'x-requested-with') out[k.replace(/(^|-)([a-z])/g, (_, a, b) => a + b.toUpperCase())] = v;
  }
  return out;
}

export function endpointsMarkdown(name, baseUrl, endpoints) {
  const esc = s => String(s ?? '').replace(/\|/g, '\|').replace(/\n/g, ' ');
  const count = k => endpoints.filter(e => actionKind(e) === k).length;
  const lines = [
    `# ${name}: endpoints`, '',
    `Site: ${baseUrl}  `,
    `Endpoints: ${endpoints.length}: ${count('read')} read, ${count('create')} create, ${count('update')} update, ${count('delete')} delete, ${count('action')} other actions`, '',
    '**Action** is what the endpoint does. **Site method** is what the site sends: many sites send everything as POST to one URL and name the action in the body (shown under **Site action**). The API test console (`npm run api`) shows each endpoint with the method that matches its action: GET reads, POST creates, PUT/PATCH changes, DELETE deletes.', '',
    '| Tool | Action | Console | Site method | Path | Site action | Source | Seen | Query parameters |', '|---|---|---|---|---|---|---|---|---|',
    ...endpoints.map(e => `| \`${e.name}\` | ${actionKind(e)} | ${httpMethodFor(e)} | ${e.method} | \`${esc(e.path)}\` | ${esc(e.operation || '')} | ${e.source}${e.seenInTraffic ? '+traffic' : ''} | ${e.count || ''} | ${esc(e.queryParams.map(q => q.name).join(', ')).slice(0, 200)} |`),
    '', '## Request bodies', '',
  ];
  for (const e of endpoints.filter(x => isMutating(x.method))) {
    lines.push(`### \`${e.name}\` (${actionKind(e)}): ${e.method} \`${e.path}\`${e.operation ? ` (${e.operation})` : ''}`, '');
    if (e.summary) lines.push(e.summary, '');
    if (e.bodyExample != null) lines.push(`Body (${e.bodyType}):`, '', '```json', JSON.stringify(e.bodyExample, null, 2).slice(0, 3000), '```', '');
  }
  const withExamples = endpoints.filter(e => exampleLines(e, { args: false }).length && !e.examples[0].needs);
  if (withExamples.length) {
    const when = withExamples.flatMap(e => e.examples).find(x => x.checkedAt)?.checkedAt;
    lines.push('## Checked examples', '',
      `Read calls made when the project was generated${when ? ` (${when})` : ''}, through the MCP server itself. The first line of each is the request the site's own page sends (call the tool with no arguments); the others change one field to another value the site uses. Writes are never called.`, '');
    for (const e of withExamples) {
      lines.push(`### \`${e.name}\``, '');
      for (const x of e.examples.filter(x => x.checked && x.checked !== 'not-called')) {
        lines.push(`- ${esc(x.title)}${x.changes ? `: \`${esc(JSON.stringify({ [x.changes]: x.args[x.changes] }))}\`` : ''} ${exampleOutcome(x)}`);
      }
      lines.push('');
    }
  }
  const withForms = endpoints.filter(e => e.fieldInfo && Object.keys(e.fieldInfo).length);
  if (withForms.length) {
    lines.push('## Fields described by the site\'s forms', '',
      'What the site\'s own form says about each field: its label, the values its dropdown offers, and whether the form requires it.', '');
    for (const e of withForms) {
      lines.push(`### \`${e.name}\` (${actionKind(e)}): ${e.method} \`${e.path}\`${e.formPage ? `, form on \`${e.formPage}\`` : ''}`, '',
        '| Field | Label | Required | Allowed values |', '|---|---|---|---|');
      for (const [f, i] of Object.entries(e.fieldInfo)) {
        if (i.hidden && !i.options?.length) continue;
        const opts = (i.options || []).slice(0, 15).map(o => (o.label && o.label !== o.value ? `\`${o.value}\` ${o.label}` : `\`${o.value}\``)).join(', ') + ((i.options?.length || 0) > 15 ? ', …' : '');
        lines.push(`| \`${esc(f)}\` | ${esc(i.label || '')} | ${i.required ? 'yes' : ''} | ${esc(opts)} |`);
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}


/** {"host": "a=1; b=2"} for the site's hosts (and the login provider's), skipping expired cookies. */
export function inlineCookies(storageState, baseUrl, provider) {
  const site = new URL(baseUrl).hostname.split('.').slice(-2).join('.');
  const idp = provider?.strategy === 'oidc_silent' ? new URL(provider.authorizeUrl).hostname : null;
  const now = Date.now() / 1000;
  const byHost = {};
  for (const c of storageState?.cookies || []) {
    const host = c.domain.replace(/^\./, '');
    if (c.expires > 0 && c.expires < now) continue;
    if (!(host === site || host.endsWith('.' + site) || host === idp)) continue;
    byHost[host] = byHost[host] ? `${byHost[host]}; ${c.name}=${c.value}` : `${c.name}=${c.value}`;
  }
  return Object.keys(byHost).length ? JSON.stringify(byHost) : null;
}

export async function writeOutput(o) {
  const { outDir, name, baseUrl, endpoints, auth, defaultHeaders, storageState, login, openapiUrl, valueLabels, credentials, install, log, token } = o;
  await mkdir(join(outDir, '.auth'), { recursive: true });
  await copyFile(join(ROOT, 'runtime', 'server.js'), join(outDir, 'server.js'));
  await copyFile(join(ROOT, 'runtime', 'auth.js'), join(outDir, 'auth.js'));
  await copyFile(join(ROOT, 'src', 'login.js'), join(outDir, 'login.js'));
  await copyFile(join(ROOT, 'runtime', 'catalog.js'), join(outDir, 'catalog.js'));
  await copyFile(join(ROOT, 'runtime', 'decode.js'), join(outDir, 'decode.js'));
  await copyFile(join(ROOT, 'runtime', 'explain.js'), join(outDir, 'explain.js'));
  await copyFile(join(ROOT, 'runtime', 'forms.js'), join(outDir, 'forms.js'));
  await copyFile(join(ROOT, 'runtime', 'api.js'), join(outDir, 'api.js'));
  // Tools to try and test the project on its own: terminal tester, endpoint test, parameter test.
  for (const f of ['try.mjs', 'test-endpoints.mjs', 'test-params.mjs', 'check-connect.mjs']) await copyFile(join(ROOT, 'test', f), join(outDir, f));
  // npm run share: a copy without your login, to give to someone else.
  await copyFile(join(ROOT, 'runtime', 'share.mjs'), join(outDir, 'share.mjs'));
  await copyFile(join(ROOT, 'runtime', 'inspector.mjs'), join(outDir, 'inspector.mjs'));

  const catalog = {
    name, baseUrl, generatedAt: new Date().toISOString(), generator: 'site2mcp',
    openapi: openapiUrl || null,
    auth: { mode: auth.mode, header: auth.header, scheme: auth.scheme, csrfHeader: auth.csrfHeader },
    login, tokenProvider: token?.provider || null, defaultHeaders,
    ...(valueLabels && Object.keys(valueLabels).length ? { valueLabels } : {}),
    endpoints,
  };
  await writeFile(join(outDir, 'endpoints.json'), JSON.stringify(catalog, null, 2));
  // overrides.json holds your own tool names and descriptions: create it once, never overwrite it.
  const overridesFile = join(outDir, 'overrides.json');
  if (!existsSync(overridesFile)) {
    await writeFile(overridesFile, JSON.stringify({
      _help: 'Rename or describe tools here; this file survives re-generation. Match an endpoint by its action ' +
        '(e.g. "getData/getX"), "METHOD /path", or tool name. Fields: name, description, required (list), defaults (object), ' +
        'fields (object of field -> description), prefillFrom ({endpoint, idField}), bodyExample, readOnly, hidden. ' +
        '"instructions" is added to what the agent is told about this server.',
      instructions: '',
      endpoints: {},
    }, null, 2));
  }
  // Written after overrides.json exists, so tool names and actions match what agents see.
  await writeFile(join(outDir, 'ENDPOINTS.md'), endpointsMarkdown(name, baseUrl, loadCatalog(outDir, () => {}).catalog.endpoints));
  await writeFile(join(outDir, '.gitignore'), '# Your login and data from the site: keep these out of git\nnode_modules/\n.auth/\ncaptures/\nmcp-config.json\nvscode-mcp.json\nTEST-REPORT.md\nPARAMETERS.md\nrequests.log\n');

  const cookiesFile = join(outDir, '.auth', 'storage-state.json');
  if (storageState?.cookies?.length) await writeFile(cookiesFile, JSON.stringify(storageState, null, 2));

  const pkg = {
    name: `${name}-mcp`, version: '1.0.0', private: true, type: 'module', main: 'server.js',
    scripts: { start: 'node server.js', api: 'node api.js', try: 'node try.mjs .', test: 'node test-endpoints.mjs .', 'test:params': 'node test-params.mjs .', share: 'node share.mjs', inspector: 'node inspector.mjs', check: 'node check-connect.mjs' },
    dependencies: { '@modelcontextprotocol/sdk': '^1.32.2', zod: '^4.6.7', 'swagger-ui-dist': '^5.17.0' },
    // Playwright lets the server log in by itself with SITE_USERNAME/SITE_PASSWORD (also for whoever gets a shared copy).
    optionalDependencies: { playwright: '^1.57.0' },
  };
  await writeFile(join(outDir, 'package.json'), JSON.stringify(pkg, null, 2));

  // ---- client configs ----
  const serverPath = join(outDir, 'server.js').replace(/\\/g, '/');
  const envVars = { SITE_URL: baseUrl };
  if (auth.mode === 'token' && auth.token) {
    envVars.SITE_TOKEN = auth.token;
    if (auth.header.toLowerCase() !== 'authorization') envVars.SITE_AUTH_HEADER = auth.header;
    if (auth.scheme !== 'Bearer') envVars.SITE_AUTH_SCHEME = auth.scheme;
  }
  if (token?.secrets?.refreshToken) envVars.SITE_REFRESH_TOKEN = token.secrets.refreshToken;
  // Cookies go into the config itself, so it works on its own in any agent: the site's
  // cookies, plus the identity provider's login cookie when tokens are renewed silently.
  const inline = inlineCookies(storageState, baseUrl, token?.provider);
  if (inline) envVars.SITE_COOKIES = inline;
  if (credentials) { envVars.SITE_USERNAME = credentials.username; envVars.SITE_PASSWORD = credentials.password; }

  const config = { mcpServers: { [name]: { command: 'node', args: [serverPath], env: envVars } } };
  const vscode = { servers: { [name]: { type: 'stdio', command: 'node', args: [serverPath], env: envVars } } };
  await writeFile(join(outDir, 'mcp-config.json'), JSON.stringify(config, null, 2));
  await writeFile(join(outDir, 'vscode-mcp.json'), JSON.stringify(vscode, null, 2));

  await writeFile(join(outDir, 'README.md'), readme({ name, baseUrl, outDir, serverPath, envVars }));

  if (install) {
    log('Installing the generated server\'s dependencies…');
    const r = spawnSync('npm install --no-audit --no-fund --loglevel=error', { cwd: outDir, stdio: 'inherit', shell: true });
    if (r.status !== 0) log('npm install failed: run it yourself in ' + outDir);
  }
  return { config, vscode, serverPath, envVars };
}
