// Self-explaining answers: a few lines before the data that say what the answer holds.
//
//   35 records in "HTMLStr", each with: Role, User Name, First Name, Last Name, Email, Status.
//   All 35 records are here (TotalRecordCount = 35).
//   Codes: AssignedToSunshineStatus 1 = Assigned.
//
// - The main list is the longest list of records (up to 3 levels deep).
// - Paging: a total field (TotalRecordCount, total, count…) compared with the records shown, and the
//   request field to change for the next page (PageIndex, page, offset…).
// - Codes: values of fields whose name matches one of the site's dropdowns get that dropdown's label.
// - An answer too long to send is cut between records, never in the middle of one.
// The data itself is never changed, only shortened when it is too long.

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

/** The longest list of records in the answer: { path: ['HTMLStr'], list } or null. */
export function mainList(data) {
  let best = null;
  const walk = (v, path, depth) => {
    if (Array.isArray(v)) {
      if (v.length && v.some(isObj) && (!best || v.length > best.list.length)) best = { path, list: v };
      return;
    }
    if (isObj(v) && depth < 3) for (const [k, x] of Object.entries(v)) walk(x, [...path, k], depth + 1);
  };
  walk(data, [], 0);
  return best;
}

/** Field names of a list of records, in order of first appearance (records can differ). */
export function fieldsOf(list, max = 40) {
  const seen = new Set();
  for (const r of list.slice(0, 20)) if (isObj(r)) for (const k of Object.keys(r)) seen.add(k);
  return [...seen].slice(0, max);
}

/** What an answer looks like, for tool descriptions: { list: 'HTMLStr' | '', records, fields } or a single record's fields. */
export function answerShape(data) {
  const m = mainList(data);
  if (m) return { list: m.path.join('.'), records: m.list.length, fields: fieldsOf(m.list, 25) };
  if (isObj(data)) return { list: null, records: 1, fields: Object.keys(data).slice(0, 25) };
  return null;
}

const TOTAL = /^(total_?(record_?)?count|total_?records|total_?rows|total_?items|total_?count|total|record_?count|count|totalresults|total_?results|recordstotal|recordsfiltered)$/i;
const PAGE = /^(page_?index|page_?no|page_?num(ber)?|page|current_?page|offset|skip|start)$/i;
const SIZE = /^(page_?size|per_?page|limit|take|size|rows|length|max_?results)$/i;
const num = v => (typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : null);

/** Name for matching a field with a dropdown: lstArtApprovalStatus, ArtApprovalStatusId -> artapprovalstatus */
export const codeKey = name => String(name).split('.').pop().replace(/[^a-z0-9]/gi, '').toLowerCase().replace(/^(lst|ddl|cmb|sel|drp|cbo)(?=[a-z])/, '').replace(/(id|ids|code)$/, '') || null;

function totalOf(data, listPath) {
  // Look next to the list first, then at the top.
  const parents = [data];
  let p = data;
  for (const k of listPath.slice(0, -1)) { p = p?.[k]; if (isObj(p)) parents.unshift(p); }
  // Several can be present ({"count": 20, "total": 78}: count is this page): the largest is the total.
  for (const o of parents) {
    if (!isObj(o)) continue;
    const found = Object.entries(o).filter(([k, v]) => TOTAL.test(k.replace(/[^a-z_]/gi, '')) && num(v) !== null).map(([k, v]) => ({ field: k, total: num(v) }));
    if (found.length) return found.sort((a, b) => b.total - a.total)[0];
  }
  return null;
}

/** The request field to change for the next page, and its value. */
function nextPage(args, shown) {
  const flat = isObj(args) ? { ...args, ...(isObj(args.query) ? args.query : {}), ...(isObj(args.body) ? args.body : {}) } : {};
  const pageKey = Object.keys(flat).find(k => PAGE.test(k));
  if (!pageKey) return null;
  const cur = num(flat[pageKey]) ?? 0;
  const sizeKey = Object.keys(flat).find(k => SIZE.test(k));
  const size = num(flat[sizeKey]) ?? shown;
  // offset/skip/start count records on some sites and pages on others (OpenProject): name the fields, don't guess the value.
  if (/offset|skip|start/i.test(pageKey)) return { hint: `${pageKey}${sizeKey ? ` and ${sizeKey}` : ''}` };
  return `${pageKey}=${cur + 1}`;
}

/** Codes in the answer that the site's dropdowns name: "AssignedToSunshineStatus 1 = Assigned". */
function codes(list, labels) {
  if (!labels || !list?.length) return [];
  const out = [];
  for (const f of fieldsOf(list)) {
    const map = labels[codeKey(f)];
    if (!map) continue;
    const vals = [...new Set(list.map(r => r?.[f]).filter(v => v !== null && v !== undefined && v !== '').map(String))];
    const named = vals.filter(v => map[v] !== undefined && map[v].toLowerCase() !== v.toLowerCase()).slice(0, 12);
    if (named.length) out.push(`${f} ${named.map(v => `${v} = ${map[v]}`).join(', ')}`);
  }
  return out;
}

/**
 * Lines that explain an answer, and the answer shortened to fit maxChars if needed.
 * @param data the parsed (and decoded) answer
 * @param opts { args: the call's arguments (for paging), labels: {codeKey: {value: label}}, maxChars }
 * @returns {{ lines: string[], data }}
 */
export function explainAnswer(data, { args = {}, labels = null, maxChars = 40000 } = {}) {
  const lines = [];
  const m = mainList(data);
  if (!m) return { lines, data };
  const n = m.list.length;
  const fields = fieldsOf(m.list, 15);
  lines.push(`${n} record${n === 1 ? '' : 's'}${m.path.length ? ` in "${m.path.join('.')}"` : ''}, each with: ${fields.join(', ')}${fieldsOf(m.list).length > 15 ? ', …' : ''}.`);
  const t = totalOf(data, m.path);
  if (t && t.total > n) {
    const next = nextPage(args, n);
    lines.push(`This is one page: ${n} of ${t.total} records (${t.field}).${next?.hint ? ` For more, change ${next.hint}.` : next ? ` For the next page call again with ${next}.` : ' Use the paging fields (page, offset, page size…) for more.'}`);
  } else if (t && t.total === n) lines.push(`All ${n} records are here (${t.field} = ${t.total}).`);
  const c = codes(m.list, labels);
  if (c.length) lines.push(`Codes, as the site's dropdowns name them: ${c.join('; ')}.`);

  // Too long: keep whole records, as many as fit.
  let out = data;
  if (JSON.stringify(data, null, 1).length > maxChars && n > 1) {
    const set = keep => {
      const copy = structuredClone(data);
      let p = copy;
      if (!m.path.length) return copy.slice(0, keep);
      for (const k of m.path.slice(0, -1)) p = p[k];
      p[m.path.at(-1)] = p[m.path.at(-1)].slice(0, keep);
      return copy;
    };
    let lo = 1, hi = n - 1;
    while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (JSON.stringify(set(mid), null, 1).length <= maxChars - 200) lo = mid; else hi = mid - 1; }
    out = set(lo);
    lines.push(`The answer was too long: showing the first ${lo} of these ${n} records. Use filters or paging (a smaller page size) to get the rest.`);
  }
  return { lines, data: out };
}
