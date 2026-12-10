// Reads the HTML forms and dropdowns of the site's pages: a form is the request its action expects.
//   <form action="/User/UpdateTmUser" data-ajax-method="POST">
//     <label for="tmUser.Email">Email</label><input name="tmUser.Email" data-val-required="…">
//     <select name="tmUser.isActive"><option value="1">Active</option>…</select>
// gives, without calling anything: the endpoint, every field, its label and type, which fields
// the site requires (HTML "required" and ASP.NET/jQuery validation "data-val-*"), and the
// allowed values of every dropdown with their meaning.

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
const text = s => String(s || '')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&(#?\w+);/g, (m, e) => ENT[e.toLowerCase()] ?? (e.startsWith('#') ? String.fromCharCode(Number(e.slice(1))) : m))
  .replace(/[\x00-\x1f\x7f]/g, ' ')
  .replace(/\s+/g, ' ').trim();
const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
};
const has = (tag, name) => new RegExp(`\\s${name}(\\s|=|>|/)`, 'i').test(tag);

/** "The tsRoleInfo field is required." -> "tsRoleInfo" */
const labelFromMessage = m => m?.match(/^The (.+?) field is required/i)?.[1];

const PROMPT = /^[-\s]*(--|select|choose|pick|please|sort by)/i;

function optionsOf(selectHtml) {
  const out = [];
  for (const m of selectHtml.matchAll(/<option\b([^>]*)>([\s\S]*?)(?=<\/option>|<option\b|<\/select>|$)/gi)) {
    const value = attr(`<x ${m[1]}>`, 'value') ?? text(m[2]);
    const label = text(m[2]);
    if (value === undefined) continue;
    // "-- Select --", "Sort By", "Choose a role": the empty first choice is a prompt, not a value.
    if ((value === '' || value === '0' || value === '-1') && (!label || PROMPT.test(label))) continue;
    const o = { value, label };
    if (/\sselected\b/i.test(m[1])) o.selected = true;
    out.push(o);
  }
  return out;
}

function fieldType(tag, kind) {
  if (kind === 'select') return has(tag, 'multiple') ? 'multiselect' : 'select';
  if (kind === 'textarea') return 'text';
  const t = (attr(tag, 'type') || 'text').toLowerCase();
  if (attr(tag, 'data-val-number') || attr(tag, 'data-val-range')) return 'number';
  if (attr(tag, 'data-val-email')) return 'email';
  return t;
}

/** The <label> just before a field (within 500 characters, no other field in between): forms often don't link them with for="". */
function nearLabel(html, at) {
  const before = html.slice(Math.max(0, at - 500), at);
  const m = [...before.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/gi)].at(-1);
  if (!m) return null;
  const after = before.slice(m.index + m[0].length);
  if (/<(input|select|textarea)\b/i.test(after)) return null;
  const t = text(m[1]);
  return t && t.length <= 60 ? t : null;
}

/** Fields (named inputs, selects, textareas) in a piece of HTML, with labels and validation rules. */
function fieldsIn(html, labels) {
  const fields = new Map();
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');
  for (const m of clean.matchAll(/<(input|textarea)\b([^>]*)>|<(select)\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
    const kind = (m[1] || m[3]).toLowerCase();
    const tag = `<${kind}${m[2] ?? m[4]}>`;
    const name = attr(tag, 'name');
    if (!name) continue;
    const type = fieldType(tag, kind);
    if (['submit', 'button', 'reset', 'image', 'file'].includes(type)) continue;
    const id = attr(tag, 'id');
    const requiredMessage = attr(tag, 'data-val-required');
    const f = fields.get(name) || { name, type };
    // Radio buttons and checkbox groups: one field, its values become the options.
    if (type === 'radio' || (type === 'checkbox' && fields.has(name))) {
      f.type = type;
      f.options ??= [];
      const v = attr(tag, 'value') ?? 'on';
      if (!f.options.some(o => o.value === v)) f.options.push({ value: v, label: (id && labels.get(id)) || v });
    }
    if (kind === 'select') {
      const opts = optionsOf(m[5] || '');
      if (opts.length) f.options = opts.slice(0, 60);
      if (f.type === 'multiselect') f.multiple = true;
    }
    const label = (id && labels.get(id)) || nearLabel(clean, m.index) || attr(tag, 'aria-label') || attr(tag, 'placeholder') || attr(tag, 'title') || labelFromMessage(requiredMessage);
    if (label && !f.label) f.label = text(label).replace(/\s*[*:]\s*$/, '');
    if (has(tag, 'required') || requiredMessage) { f.required = true; if (requiredMessage) f.requiredMessage = requiredMessage; }
    const value = attr(tag, 'value');
    if (value !== undefined && value !== '' && !/password/i.test(type) && f.value === undefined && type !== 'checkbox' && type !== 'radio') f.value = value;
    if (type === 'checkbox' && !f.options) f.value = value ?? 'true';
    const max = attr(tag, 'maxlength') || attr(tag, 'data-val-length-max');
    if (max) f.maxLength = Number(max);
    const lo = attr(tag, 'min') ?? attr(tag, 'data-val-range-min'), hi = attr(tag, 'max') ?? attr(tag, 'data-val-range-max');
    if (lo !== undefined) f.min = lo;
    if (hi !== undefined) f.max = hi;
    const pattern = attr(tag, 'pattern') || attr(tag, 'data-val-regex-pattern');
    if (pattern) f.pattern = pattern;
    if (type === 'hidden') f.hidden = true;
    fields.set(name, f);
  }
  return [...fields.values()];
}

/**
 * Forms and dropdowns of one page.
 * @param {string} html   the page (or an HTML fragment the site loaded into it)
 * @param {string} page   its path, e.g. "/User/AddUser"
 * @returns {{ forms: Array<{action: string|null, method: string, id?: string, name?: string, multipart: boolean, page: string, fields: object[]}>, selects: Array<{name: string, id?: string, page: string, options: object[]}> }}
 */
export function extractForms(html, page) {
  const src = String(html || '');
  const labels = new Map();
  for (const m of src.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/gi)) {
    const f = attr(`<x ${m[1]}>`, 'for');
    const t = text(m[2]);
    if (f && t && !labels.has(f)) labels.set(f, t);
  }
  const forms = [];
  for (const m of src.matchAll(/<form\b([^>]*)>([\s\S]*?)(?:<\/form>|(?=<form\b)|$)/gi)) {
    const tag = `<form${m[1]}>`;
    const action = attr(tag, 'data-ajax-url') || attr(tag, 'action') || null;
    const method = (attr(tag, 'data-ajax-method') || attr(tag, 'method') || 'GET').toUpperCase();
    const fields = fieldsIn(m[2], labels);
    if (!fields.length) continue;
    forms.push({
      action: action && !/^(javascript:|#)/i.test(action) ? action.replace(/&amp;/g, '&') : null,
      method, id: attr(tag, 'id'), name: attr(tag, 'name'),
      multipart: /multipart/i.test(attr(tag, 'enctype') || ''), page, fields,
    });
  }
  const selects = [];
  for (const m of src.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
    const tag = `<select${m[1]}>`;
    const name = attr(tag, 'name'), id = attr(tag, 'id');
    const options = optionsOf(m[2]);
    if ((name || id) && options.length >= 2) selects.push({ name: name || id, id, page, options: options.slice(0, 60) });
  }
  return { forms, selects };
}
