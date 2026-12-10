// Reads the site's JavaScript bundles to find every RPC action the front end can call,
// with its parameter names, including actions the crawl never triggered.
//
// Recognised pattern (FormData-based RPC, common in PHP backends):
//   f.append("params", JSON.stringify({fdate: a, tdate: b}));
//   f.append("type", "getData"); f.append("command", "getX");
// The dispatch field names come from the endpoints already seen in traffic.

const MAX_SCAN = 30_000_000;

function objectKeys(literal) {
  const keys = new Set();
  // Only top-level keys: walk the literal tracking brace depth.
  let depth = 0, token = '';
  for (let i = 0; i < literal.length; i++) {
    const ch = literal[i];
    if (ch === '{' || ch === '[' || ch === '(') { depth++; if (depth === 1) token = ''; continue; }
    if (ch === '}' || ch === ']' || ch === ')') { if (depth === 1) addKey(token, keys, true); depth--; token = ''; continue; }
    if (depth !== 1) continue;
    if (ch === ',') { addKey(token, keys, true); token = ''; continue; }
    if (ch === ':' && !token.includes(':')) { addKey(token, keys, false); token = ':'; continue; }
    token += ch;
  }
  return [...keys];
}
function addKey(token, keys, shorthandOnly) {
  const t = token.trim();
  if (shorthandOnly) { if (/^[A-Za-z_$][\w$]*$/.test(t)) keys.add(t); return; }
  const m = t.match(/^["']?([A-Za-z_$][\w$-]*)["']?$/);
  if (m) keys.add(m[1]);
}

/** Find the object literal a minified variable was last assigned before `pos`. */
function literalFor(src, expr, pos) {
  if (expr.trim().startsWith('{')) return expr;
  const v = expr.trim().replace(/[$]/g, '\\$');
  if (!/^[\w\\$]+$/.test(v)) return '';
  const before = src.slice(Math.max(0, pos - 4000), pos);
  const re = new RegExp(`(?<![\\w$.])${v}=\\{`, 'g');
  let m, last = -1;
  while ((m = re.exec(before))) last = m.index + m[0].length - 1;
  if (last < 0) return '';
  let depth = 0;
  for (let i = last; i < before.length; i++) {
    if (before[i] === '{') depth++;
    else if (before[i] === '}' && --depth === 0) return before.slice(last, i + 1);
  }
  return '';
}

/**
 * @param {string[]} sources  JavaScript source texts
 * @param {string[]} dispatchKeys  e.g. ["type", "command"] as seen in traffic
 * @returns {Array<{fixed: Record<string,string>, wrapper: string|null, keys: string[]}>}
 */
export function extractRpcCalls(sources, dispatchKeys) {
  if (!dispatchKeys?.length) return [];
  const last = dispatchKeys.at(-1); // the most specific key, e.g. "command"
  const found = new Map();
  for (const src0 of sources) {
    const src = src0.length > MAX_SCAN ? src0.slice(0, MAX_SCAN) : src0;
    const re = new RegExp(`([\\w$]+)\\.append\\(["']${last}["'],\\s*["']([\\w.:/-]+)["']\\)`, 'g');
    let m;
    while ((m = re.exec(src))) {
      const [, fd, value] = m;
      const fixed = { [last]: value };
      const win = src.slice(Math.max(0, m.index - 1500), m.index + 1500);
      const at = Math.min(1500, m.index);
      let complete = true;
      for (const k of dispatchKeys.slice(0, -1)) {
        const all = [...win.matchAll(new RegExp(`${fd.replace(/\$/g, '\\$')}\\.append\\(["']${k}["'],\\s*["']([\\w.:/-]+)["']\\)`, 'g'))];
        // nearest occurrence to the command, before it preferably
        const pick = all.filter(x => x.index < at).at(-1) || all.find(x => x.index > at);
        if (pick) fixed[k] = pick[1]; else complete = false;
      }
      if (!complete) continue;
      // The JSON-encoded wrapper field (e.g. "params") and its keys
      const jm = [...win.matchAll(new RegExp(`${fd.replace(/\$/g, '\\$')}\\.append\\(["']([\\w-]+)["'],\\s*JSON\\.stringify\\(([^)]{0,300}?)\\)\\)`, 'g'))]
        .sort((a, b) => Math.abs(a.index - at) - Math.abs(b.index - at))[0];
      const wrapper = jm ? jm[1] : null;
      const keys = jm ? objectKeys(literalFor(src, jm[2], m.index - 1500 + jm.index)) : [];
      const ordered = Object.fromEntries(dispatchKeys.map(k => [k, fixed[k]]));
      const id = JSON.stringify(ordered);
      const prev = found.get(id);
      if (prev) { for (const k of keys) if (!prev.keys.includes(k)) prev.keys.push(k); }
      else found.set(id, { fixed: ordered, wrapper, keys });
    }
  }
  return [...found.values()];
}

// ---------------------------------------------------------------------------------------------
// AJAX calls written in the site's own scripts (server-rendered sites: ASP.NET MVC, Rails, PHP…):
//   $.ajax({ url: '/User/FetchSearchUsers', type: 'POST', data: { PageIndex: 0, txtSearch: s } })
//   $.post('/Order/Save', { id: 1 })      $.get('/Order/Get', { id: 1 })      $.getJSON('/x/y')
//   fetch('/api/items', { method: 'POST', body: JSON.stringify({ a: 1 }) })
//   axios.post('/api/items', { a: 1 })   axios.get('/api/items', { params: { q: 1 } })
// Inline page scripts arrive as "/*site2mcp-page:/path*/" + code, so each call knows its page.

/** The balanced {...} or (...) starting at src[i], skipping strings and comments. */
function balanced(src, i, max = 20000) {
  const open = src[i], close = open === '{' ? '}' : open === '(' ? ')' : ']';
  let depth = 0;
  for (let j = i; j < Math.min(src.length, i + max); j++) {
    const ch = src[j];
    if (ch === '"' || ch === "'" || ch === '`') { // skip a string
      for (j++; j < src.length && src[j] !== ch; j++) if (src[j] === '\\') j++;
      continue;
    }
    if (ch === '/' && src[j + 1] === '/') { const e = src.indexOf('\n', j); j = e < 0 ? src.length : e; continue; }
    if (ch === '/' && src[j + 1] === '*') { const e = src.indexOf('*/', j + 2); j = e < 0 ? src.length : e + 1; continue; }
    if (ch === open) depth++;
    else if (ch === close && --depth === 0) return src.slice(i, j + 1);
  }
  return '';
}

/** First string literal at the start of `expr`: '/User/Fetch?x=' + id  ->  /User/Fetch */
function leadingUrl(expr) {
  const m = expr.trim().match(/^(["'`])([^"'`]*?)\1/) || expr.trim().match(/^(["'`])([^"'`$]*?)(?:\$\{|\?)/);
  if (!m) return null;
  const url = m[2].split('?')[0].split('#')[0];
  return /^(\/(?!\/)|https?:\/\/)[^\s<>]*$/.test(url) && url.length > 1 ? url : null;
}

/** Value of `key:` inside an object literal (top level), as source text. */
function prop(literal, key) {
  const re = new RegExp(`(?:^|[,{\\s])["']?${key}["']?\\s*:\\s*`, 'g');
  let m, depth = 0;
  while ((m = re.exec(literal))) {
    // only top level: count braces before the match
    depth = 0;
    for (let i = 0; i < m.index; i++) { const c = literal[i]; if (c === '{' || c === '[' || c === '(') depth++; else if (c === '}' || c === ']' || c === ')') depth--; }
    if (depth !== 1) continue;
    let start = m.index + m[0].length;
    const ch = literal[start];
    if (ch === '{' || ch === '(' || ch === '[') return balanced(literal, start);
    const end = literal.slice(start).search(/,\s*["']?[A-Za-z_$][\w$]*["']?\s*:|\}\s*$/);
    return literal.slice(start, end < 0 ? undefined : start + end).trim();
  }
  return null;
}

/** Keys of the data sent: an object literal, JSON.stringify({...}), or a variable assigned one. */
function dataKeys(src, expr, pos) {
  if (!expr) return [];
  let e = expr.trim();
  const js = e.match(/^JSON\.stringify\(\s*/);
  if (js) e = e.slice(js[0].length);
  if (e.startsWith('{')) return objectKeys(balanced(e, 0) || e);
  const v = e.match(/^[A-Za-z_$][\w$]*/)?.[0];
  if (!v) return [];
  const before = src.slice(Math.max(0, pos - 6000), pos);
  const re = new RegExp(`(?:^|[^\\w$.])${v.replace(/\$/g, '\\$')}\\s*=\\s*\\{`, 'g');
  let m, last = -1;
  while ((m = re.exec(before))) last = m.index + m[0].length - 1;
  const keys = last < 0 ? [] : objectKeys(balanced(before, last));
  // obj.Field = value; / formData.append('Field', …) after the declaration
  for (const a of before.slice(Math.max(0, last)).matchAll(new RegExp(`${v.replace(/\$/g, '\\$')}(?:\\.([A-Za-z_$][\\w$]*)\\s*=(?!=)|\\.append\\(\\s*["']([^"']+)["'])`, 'g'))) keys.push(a[1] || a[2]);
  return [...new Set(keys)];
}

/**
 * @param {string[]} sources  script texts (external files and inline page scripts)
 * @returns {Array<{url: string, method: string, keys: string[], bodyType: 'form'|'json'|null, page: string|null}>}
 */
export function extractAjaxCalls(sources) {
  const found = new Map();
  const add = (url, method, keys, bodyType, page) => {
    if (!url) return;
    method = (method || 'GET').toUpperCase();
    const k = `${method} ${url}`;
    const prev = found.get(k);
    if (prev) { prev.keys = [...new Set([...prev.keys, ...keys])]; prev.bodyType ??= bodyType; prev.page ??= page; return; }
    found.set(k, { url, method, keys: [...new Set(keys)], bodyType, page });
  };
  for (const src0 of sources) {
    if (!src0) continue;
    const src = src0.length > MAX_SCAN ? src0.slice(0, MAX_SCAN) : src0;
    const page = src.match(/^\/\*site2mcp-page:([^*]+)\*\//)?.[1] || null;
    // $.ajax({...}) / jQuery.ajax({...}) / $.ajax(url, {...})
    for (const m of src.matchAll(/(?:\$|jQuery)\.ajax\(\s*/g)) {
      const at = m.index + m[0].length;
      let opts, url;
      if (src[at] === '{') { opts = balanced(src, at); url = leadingUrl(prop(opts, 'url') || ''); }
      else { url = leadingUrl(src.slice(at, at + 300)); const brace = src.indexOf('{', at); opts = brace > 0 && brace - at < 300 ? balanced(src, brace) : ''; }
      if (!url || !opts) continue;
      const method = (prop(opts, 'type') || prop(opts, 'method') || '').replace(/["'`]/g, '') || 'GET';
      const data = prop(opts, 'data');
      const json = /JSON\.stringify/.test(data || '') || /application\/json/i.test(prop(opts, 'contentType') || '');
      add(url, /^(get|post|put|patch|delete)$/i.test(method) ? method : 'GET', dataKeys(src, data, m.index), data ? (json ? 'json' : 'form') : null, page);
    }
    // $.post / $.get / $.getJSON (url, data)
    for (const m of src.matchAll(/(?:\$|jQuery)\.(post|get|getJSON)\(\s*/g)) {
      const at = m.index + m[0].length;
      const url = leadingUrl(src.slice(at, at + 300));
      if (!url) continue;
      const rest = src.slice(at, at + 400);
      const comma = rest.search(/["'`]\s*(\+[^,]*)?,\s*/);
      const dataExpr = comma >= 0 ? rest.slice(rest.indexOf(',', comma) + 1).trim() : '';
      const keys = /^(\{|JSON\.stringify|[A-Za-z_$])/.test(dataExpr) && !/^function\b|^\(/.test(dataExpr) ? dataKeys(src, dataExpr.startsWith('{') ? balanced(dataExpr, 0) : dataExpr, m.index) : [];
      add(url, m[1] === 'post' ? 'POST' : 'GET', keys, m[1] === 'post' ? 'form' : null, page);
    }
    // fetch(url, { method, body })
    for (const m of src.matchAll(/\bfetch\(\s*/g)) {
      const at = m.index + m[0].length;
      const url = leadingUrl(src.slice(at, at + 300));
      if (!url) continue;
      const brace = src.indexOf('{', at);
      const close = src.indexOf(')', at);
      const opts = brace > 0 && (close < 0 || brace < close) && brace - at < 300 ? balanced(src, brace) : '';
      const method = (prop(opts, 'method') || '').replace(/["'`]/g, '') || 'GET';
      const body = prop(opts, 'body');
      add(url, /^(get|post|put|patch|delete)$/i.test(method) ? method : 'GET', dataKeys(src, body, m.index), body ? (/JSON\.stringify/.test(body) ? 'json' : 'form') : null, page);
    }
    // axios.get/post/put/patch/delete(url, data)
    for (const m of src.matchAll(/\baxios\.(get|post|put|patch|delete)\(\s*/g)) {
      const at = m.index + m[0].length;
      const url = leadingUrl(src.slice(at, at + 300));
      if (!url) continue;
      const brace = src.indexOf('{', at);
      const lit = brace > 0 && brace - at < 300 ? balanced(src, brace) : '';
      const keys = m[1] === 'get' || m[1] === 'delete' ? objectKeys(prop(lit, 'params') || '') : objectKeys(lit);
      add(url, m[1], keys, m[1] === 'get' || m[1] === 'delete' ? null : 'json', page);
    }
  }
  return [...found.values()];
}
