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
