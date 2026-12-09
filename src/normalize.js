// Turns raw recorded requests into a de-duplicated endpoint catalog:
//   GET /api/v3/work_packages/123  +  GET /api/v3/work_packages/456
//   ->  GET /api/v3/work_packages/{work_package_id}

const NOISE = /(socket\.io|sockjs|\/cable\b|hot-update|__webpack|\/sentry|\/collect\b|\/track(ing)?\b|\/beacon|\/analytics|\/telemetry|\/metrics\b|\/heartbeat|\/ping\b|\/health\b|\/livereload)/i;
// Never expose these as tools: logging out would break the session; login carries passwords.
const AUTH_PATHS = /(\/log_?out|\/sign_?out|\/logoff|\/login\b|\/sign_?in\b|\/signin\b|\/sessions?\b|\/oauth\/|\/auth\/(login|token)|\/saml|\/sso\b)/i;
const SENSITIVE_KEY = /(pass(word)?|passwd|secret|token|csrf|xsrf|authenticity|api[_-]?key|otp|credential|cookie|session)/i;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUM = /^\d+$/;
const HEX = /^[0-9a-f]{16,}$/i;
const OPAQUE = /^(?=.*\d)(?=.*[a-zA-Z])[A-Za-z0-9_-]{20,}$/;

const singular = w => w.replace(/ies$/, 'y').replace(/(ses|xes)$/, m => m.slice(0, -2)).replace(/s$/, '');
const snake = s => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();

export function isParamSegment(seg) {
  return NUM.test(seg) || UUID.test(seg) || HEX.test(seg) || OPAQUE.test(seg);
}

/** "/api/v3/work_packages/123/activities" -> { template, params: [{name, example}] } */
export function templatePath(pathname) {
  const segs = pathname.split('/');
  const params = [];
  const used = new Set();
  const out = segs.map((seg, i) => {
    if (!seg || !isParamSegment(decodeURIComponent(seg))) return seg;
    const prev = segs.slice(0, i).reverse().find(s => s && !isParamSegment(s));
    let name = prev ? `${snake(singular(prev))}_id` : 'id';
    if (/^v\d+$/.test(prev || '') || !name.replace(/_id$/, '')) name = 'id';
    let n = name, k = 2;
    while (used.has(n)) n = `${name}_${k++}`;
    used.add(n);
    params.push({ name: n, example: decodeURIComponent(seg) });
    return `{${n}}`;
  });
  return { template: out.join('/') || '/', params };
}

/** Key that matches "/a/{x}" with "/a/{y}" so OpenAPI and recorded endpoints merge. */
export const canonical = (method, origin, template) =>
  `${method} ${origin}${template.replace(/\{[^}]+\}/g, '{}').replace(/\/+$/, '')}`;

/** Replace secrets in an example value with "<redacted>". */
export function redact(v, depth = 0) {
  if (depth > 8 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(x => redact(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) =>
    [k, SENSITIVE_KEY.test(k) && typeof x !== 'object' ? '<redacted>' : redact(x, depth + 1)]));
}

/** Shrink a sample: arrays to 2 items, long strings cut, deep objects elided. */
export function shrink(v, depth = 0) {
  if (typeof v === 'string') return v.length > 200 ? v.slice(0, 200) + '…' : v;
  if (v === null || typeof v !== 'object') return v;
  if (depth >= 5) return Array.isArray(v) ? '[…]' : '{…}';
  if (Array.isArray(v)) {
    const a = v.slice(0, 2).map(x => shrink(x, depth + 1));
    if (v.length > 2) a.push(`… ${v.length - 2} more`);
    return a;
  }
  const entries = Object.entries(v);
  const o = Object.fromEntries(entries.slice(0, 40).map(([k, x]) => [k, shrink(x, depth + 1)]));
  if (entries.length > 40) o['…'] = `${entries.length - 40} more keys`;
  return o;
}

/** Form fields often carry JSON ("params": "{\"id\":1}"): show them as objects. */
function jsonish(v) {
  if (typeof v !== 'string' || !/^\s*[{[]/.test(v)) return v;
  try { return JSON.parse(v); } catch { return v; }
}

function parseBody(postData, contentType = '') {
  if (postData == null || postData === '') return { type: null, value: null };
  if (/json/i.test(contentType) || /^\s*[{[]/.test(postData)) {
    try { return { type: 'json', value: JSON.parse(postData) }; } catch { /* fall through */ }
  }
  if (/x-www-form-urlencoded/i.test(contentType)) {
    const o = {};
    for (const [k, v] of new URLSearchParams(postData)) o[k] = jsonish(v);
    return { type: 'form', value: o };
  }
  if (/multipart/i.test(contentType)) {
    const o = {};
    for (const part of postData.split(/\r?\n?-{2,}[A-Za-z0-9'()+_,.\/:=?-]+(?:--)?\r?\n?/)) {
      const m = part.match(/name="([^"]+)"(?:; filename="([^"]*)")?[^]*?\r?\n\r?\n([^]*)$/);
      if (!m) continue;
      o[m[1]] = m[2] !== undefined ? '<file>' : jsonish(m[3].replace(/\r?\n$/, ''));
    }
    return { type: 'multipart', value: o };
  }
  return { type: 'text', value: postData.slice(0, 500) };
}

function parseResponse(body, ct) {
  if (!body) return null;
  if (/json/i.test(ct) || /^\s*[{[]/.test(body)) {
    try { return shrink(redact(JSON.parse(body))); } catch { /* truncated JSON */ }
  }
  return body.slice(0, 500);
}

/** Readable tool name: "GET /api/v3/work_packages/{id}" -> "get_work_packages_by_id". */
export function toolName(method, template, operationId) {
  if (operationId) return snake(operationId).slice(0, 60);
  const segs = template.split('/').filter(Boolean)
    .filter(s => !/^(api|rest|v\d+(\.\d+)?)$/i.test(s));
  const parts = [];
  segs.forEach((s, i) => {
    if (s.startsWith('{')) {
      if (i === segs.length - 1) { const p = s.slice(1, -1); parts.push(/(^|_)id$/.test(p) ? 'by_id' : 'by_' + snake(p)); }
    } else parts.push(snake(s.replace(/\.(json|xml)$/i, '')));
  });
  const base = [method.toLowerCase(), ...parts].join('_').replace(/_+/g, '_');
  return (base === method.toLowerCase() ? base + '_root' : base).slice(0, 60);
}

/** Make tool names unique and valid (^[a-zA-Z0-9_-]{1,64}$). */
export function uniqueNames(endpoints) {
  const seen = new Map();
  for (const ep of endpoints) {
    let n = ep.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60) || 'endpoint';
    if (seen.has(n)) { const k = seen.get(n) + 1; seen.set(n, k); n = `${n}_${k}`; }
    seen.set(n, seen.get(n) || 1);
    ep.name = n;
  }
  return endpoints;
}

// Body fields that say which action an RPC-style API should run, e.g.
// POST /api  {type: "getDashboard", command: "list", params: {...}}.
const DISPATCH_KEYS = ['operationName', 'type', 'command', 'cmd', 'action', 'method', 'op', 'operation', 'fn', 'func', 'function', 'task', 'route', 'endpoint', 'service', 'module', 'controller'];
const READ_VERB = /^(get|list|fetch|search|find|check|load|view|show|count|read|query|lookup|export|download|is|has|validate|preview|calc|compute)/i;
const LOGOUT_OP = /(log_?out|sign_?out|logoff)/i;
// "get…" names that may still do something (reset a password, send mail…): treated as writes.
const SIDE_EFFECT = /(password|reset|send|(?<!e)mail|notify|remind|otp|generate|sync|trigger|import|export|run|execute|save|mark)/i;
// Parameter names that suggest a call does something (sends mail, generates a report, notifies people),
// even when the action is named get…: e.g. getTimSpentReportDetails(onlyGenerateReport) sends messages.
const SIDE_EFFECT_PARAM = /(send|notify|remind|(?<!e)mail(?!_?(id|address)?$)|generate|trigger|otp|password)/i;

const BAD_VALUE = /NaN|Invalid date|\bundefined\b|\[object Object\]/;
const isEmptyResponse = r => r == null || r === '' || (Array.isArray(r) && !r.length) ||
  (typeof r === 'object' && !Array.isArray(r) && !Object.keys(r).length);

/** Add keys from b that a doesn't have (one level deep into objects). */
function mergeKeys(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) || Array.isArray(b)) return;
  for (const [k, x] of Object.entries(b)) {
    if (!(k in a)) a[k] = x;
    else if (x && typeof x === 'object' && !Array.isArray(x) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) {
      for (const [k2, x2] of Object.entries(x)) if (!(k2 in a[k])) a[k][k2] = x2;
    }
  }
}

function dispatchFields(body) {
  if (!body.value || typeof body.value !== 'object' || Array.isArray(body.value)) return null;
  const f = {};
  for (const k of DISPATCH_KEYS) {
    const v = body.value[k];
    if (typeof v === 'string' && v.length <= 60 && /^[\w.:\/-]+$/.test(v)) f[k] = v;
  }
  return Object.keys(f).length ? f : null;
}

/** Group recorded requests into endpoints. */
export function recordsToEndpoints(records, { keepAuthPaths = false } = {}) {
  // Pass 1: parse and find URLs that act as RPC dispatchers (same URL, different action fields).
  const items = [];
  const opsPerUrl = new Map();
  for (const r of records) {
    const u = new URL(r.url);
    if (NOISE.test(u.pathname)) continue;
    if (!keepAuthPaths && AUTH_PATHS.test(u.pathname)) continue;
    const method = r.method.toUpperCase();
    if (method === 'OPTIONS' || method === 'HEAD') continue;
    const { template, params } = templatePath(u.pathname);
    const ct = r.requestHeaders?.['content-type'] || '';
    const body = parseBody(r.postData, ct);
    const fields = dispatchFields(body);
    const base = `${method} ${u.origin}${template}`;
    if (fields) {
      if (!opsPerUrl.has(base)) opsPerUrl.set(base, new Set());
      opsPerUrl.get(base).add(JSON.stringify(fields));
    }
    items.push({ r, u, method, template, params, ct, body, fields, base });
  }

  // Pass 2: group. A dispatcher URL becomes one endpoint per action.
  const map = new Map();
  for (const { r, u, method, template, params, ct, body, fields, base } of items) {
    const isRpc = fields && (opsPerUrl.get(base)?.size > 1 || 'operationName' in fields);
    const fixed = isRpc ? fields : null;
    const opLabel = fixed ? Object.values(fixed).join('/') : null;
    if (opLabel && LOGOUT_OP.test(opLabel)) continue;
    const key = base + (opLabel ? '#' + opLabel : '');
    let ep = map.get(key);
    if (!ep) {
      const verb = fixed ? (fixed.command || fixed.action || fixed.operationName || Object.values(fixed).at(-1)) : '';
      ep = {
        name: fixed ? snake(Object.values(fixed).join('_')).slice(0, 60) : toolName(method, template),
        method, origin: u.origin, path: template,
        summary: fixed ? (fixed.operationName ? `GraphQL operation ${fixed.operationName}` : `Action ${Object.entries(fixed).map(([k, v]) => `${k}=${v}`).join(', ')}`) : '',
        source: r.source, operation: opLabel || undefined,
        fixedBody: fixed || undefined,
        readOnly: fixed ? READ_VERB.test(verb) && !SIDE_EFFECT.test(verb) : undefined,
        shortName: fixed ? snake(verb).slice(0, 60) : undefined,
        pathParams: params, queryParams: [], bodyType: body.type, bodyExample: null,
        requestContentType: ct && !/multipart/i.test(ct) ? ct.split(';')[0].trim() : undefined,
        responseExample: null, responseContentType: r.responseContentType || '', statuses: [], count: 0,
      };
      map.set(key, ep);
    }
    ep.count++;
    if (!ep.statuses.includes(r.status)) ep.statuses.push(r.status);
    for (const [k, v] of u.searchParams) {
      if (!ep.queryParams.find(q => q.name === k)) {
        ep.queryParams.push({ name: k, example: SENSITIVE_KEY.test(k) ? '<redacted>' : v.slice(0, 300) });
      }
    }
    if (r.page) {
      try {
        const p = new URL(r.page).pathname;
        ep.pages ??= [];
        if (!ep.pages.includes(p) && ep.pages.length < 5) ep.pages.push(p);
      } catch { /* ignore */ }
    }

    // Keep the example from the best call: succeeded, returned data, no broken values
    // (apps often fire a first call before their state is ready, e.g. dates of "NaN-aN-aN").
    const ok = r.status >= 200 && r.status < 300;
    let v = null;
    if (body.value != null) {
      let value = body.value;
      if (fixed && typeof value === 'object') value = Object.fromEntries(Object.entries(value).filter(([k]) => !(k in fixed)));
      v = shrink(redact(value));
    }
    const resp = parseResponse(r.responseBody, r.responseContentType || '');
    const score = (ok ? 4 : 0) + (isEmptyResponse(resp) ? 0 : 2) + (v != null && BAD_VALUE.test(JSON.stringify(v)) ? -5 : 1);
    if (score > (ep._score ?? -Infinity)) {
      const old = ep.bodyExample;
      if (v != null) { ep.bodyExample = v; ep.bodyType = body.type; }
      if (resp != null || ep.responseExample == null) ep.responseExample = resp;
      ep._score = score;
      if (old && v != null) mergeKeys(ep.bodyExample, old);
    } else if (v != null && !BAD_VALUE.test(JSON.stringify(v))) {
      if (ep.bodyExample == null) { ep.bodyExample = v; ep.bodyType = body.type; } else mergeKeys(ep.bodyExample, v);
    }
  }
  const eps = [...map.values()].filter(ep => !ep.statuses.every(s => s === 404 || s >= 500));
  // RPC actions: use just the command name ("get_employees") when it is unique.
  const shortCount = new Map();
  for (const ep of eps) if (ep.shortName) shortCount.set(ep.shortName, (shortCount.get(ep.shortName) || 0) + 1);
  for (const ep of eps) if (ep.shortName && shortCount.get(ep.shortName) === 1) ep.name = ep.shortName;
  return eps.map(({ _score, shortName, ...ep }) => ep);
}

const WRITE_TYPE = /(add|update|remove|delete|insert|save|set|create|edit|upload|approve|reject|apply|submit)/i;

/**
 * Add what the JavaScript bundles reveal to RPC endpoints:
 * all parameter names ("allParams") for known actions, and new endpoints for actions
 * the crawl didn't trigger (source "bundle", same URL as the dispatcher seen in traffic).
 */
export function addBundleEndpoints(endpoints, extractFn) {
  const dispatchers = new Map();
  for (const ep of endpoints) {
    if (!ep.fixedBody || 'operationName' in ep.fixedBody) continue;
    const key = `${ep.method} ${ep.origin}${ep.path} ${Object.keys(ep.fixedBody).join(',')}`;
    if (!dispatchers.has(key)) dispatchers.set(key, ep);
  }
  let added = 0, enriched = 0;
  for (const base of dispatchers.values()) {
    const keys = Object.keys(base.fixedBody);
    for (const call of extractFn(keys)) {
      const id = JSON.stringify(call.fixed);
      const ep = endpoints.find(e => e.fixedBody && JSON.stringify(Object.fromEntries(keys.map(k => [k, e.fixedBody[k]]))) === id &&
        e.method === base.method && e.origin === base.origin && e.path === base.path);
      if (ep) {
        if (call.keys.length) { ep.allParams = [...new Set([...(ep.allParams || []), ...call.keys])]; enriched++; }
        continue;
      }
      const label = Object.values(call.fixed).join('/');
      if (LOGOUT_OP.test(label)) continue;
      const verb = call.fixed[keys.at(-1)];
      endpoints.push({
        name: snake(verb).slice(0, 60), method: base.method, origin: base.origin, path: base.path,
        summary: `Action ${Object.entries(call.fixed).map(([k, v]) => `${k}=${v}`).join(', ')} (found in the site's JavaScript; not seen in traffic yet)`,
        source: 'bundle', operation: label, fixedBody: call.fixed,
        readOnly: READ_VERB.test(verb) && !SIDE_EFFECT.test(verb) && !call.keys.some(k => SIDE_EFFECT_PARAM.test(k)) && !Object.values(call.fixed).some(v => WRITE_TYPE.test(v) && !READ_VERB.test(v)),
        pathParams: [], queryParams: [], bodyType: base.bodyType, requestContentType: base.requestContentType,
        bodyExample: call.wrapper ? { [call.wrapper]: Object.fromEntries(call.keys.map(k => [k, ''])) } : null,
        allParams: call.keys, responseExample: null, responseContentType: base.responseContentType, statuses: [], count: 0,
      });
      added++;
    }
  }
  // Short unique names for the new endpoints; join all action values when the short name is taken.
  const taken = new Set();
  for (const e of endpoints) if (e.source !== 'bundle') taken.add(e.name);
  for (const e of endpoints.filter(x => x.source === 'bundle')) {
    if (taken.has(e.name)) e.name = snake(Object.values(e.fixedBody).join('_')).slice(0, 60);
    taken.add(e.name);
  }
  return { added, enriched };
}

/** Merge recorded endpoints into OpenAPI ones (OpenAPI wins for schema, traffic adds examples). */
export function mergeEndpoints(openapiEps, networkEps) {
  const byKey = new Map(openapiEps.map(e => [canonical(e.method, e.origin, e.path), e]));
  const out = [...openapiEps];
  for (const n of networkEps) {
    const o = n.operation ? null : byKey.get(canonical(n.method, n.origin, n.path));
    if (!o) { out.push(n); continue; }
    o.seenInTraffic = true;
    o.count = n.count;
    o.statuses = n.statuses;
    o.bodyExample ??= n.bodyExample;
    o.responseExample ??= n.responseExample;
    // Values the site really used beat the spec's made-up examples (id=1 rarely exists).
    for (const q of n.queryParams) {
      const ex = o.queryParams.find(x => x.name === q.name);
      if (ex) ex.example = q.example ?? ex.example; else o.queryParams.push(q);
    }
    o.pathParams.forEach((p, i) => { p.example = n.pathParams[i]?.example ?? p.example; });
  }
  return out;
}

/**
 * Real path-parameter values for endpoints the crawl never called. Looks for concrete URLs of the
 * same shape among the recorded requests and inside their responses (REST/HAL/JSON:API answers
 * link to their items, e.g. "href": "/api/v3/projects/5"), so examples use IDs that exist.
 */
export function fillPathExamples(endpoints, records) {
  const seen = new Map(); // path -> times seen
  const add = p => { if (p && !p.includes('{')) seen.set(p, (seen.get(p) || 0) + 1); };
  for (const r of records) {
    try { add(new URL(r.url).pathname); } catch { /* not a URL */ }
    for (const m of (r.responseBody || '').matchAll(/"((?:https?:\/\/[^"/]+)?\/[A-Za-z0-9_\-./%~:@]+)"/g)) {
      try { add(new URL(m[1], 'http://x').pathname); } catch { /* skip */ }
    }
  }
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let filled = 0;
  for (const ep of endpoints) {
    if (!ep.pathParams?.length || ep.seenInTraffic || ep.source === 'network' || ep.examplesFromSite) continue;
    const rx = new RegExp('^' + ep.path.split(/(\{[^}]+\})/).map(part => part.startsWith('{') ? '([^/]+)' : esc(part)).join('') + '/?$');
    const numeric = ep.pathParams.map(p => typeof p.example === 'number' || /^\d+$/.test(String(p.example ?? '')));
    let best = null, bestScore = -1;
    for (const [path, n] of seen) {
      const m = path.match(rx);
      if (!m) continue;
      const vals = m.slice(1).map(decodeURIComponent);
      // A numeric ID only takes a number (not "form" from /meetings/form); then the most common wins.
      if (vals.some((v, i) => numeric[i] && !/^\d+$/.test(v))) continue;
      const score = n;
      if (score > bestScore) { best = vals; bestScore = score; }
    }
    if (!best) continue;
    ep.pathParams.forEach((p, i) => { p.example = /^\d+$/.test(best[i]) && typeof p.example === 'number' ? Number(best[i]) : best[i]; });
    ep.examplesFromSite = true;
    filled++;
  }
  return filled;
}

export const isMutating = m => !['GET', 'HEAD', 'OPTIONS'].includes(m);
/** Does this endpoint change data? RPC actions named get…/list… don't, even over POST. */
export const isWrite = ep => (ep.readOnly === true ? false : isMutating(ep.method));
