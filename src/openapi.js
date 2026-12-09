// Finds an OpenAPI / Swagger spec on the site (many apps publish one) and turns
// every operation into an endpoint. This catches POST/PUT/PATCH/DELETE actions
// that crawling alone never triggers.

import { readFile } from 'node:fs/promises';
import YAML from 'yaml';
import { toolName } from './normalize.js';

const CANDIDATES = [
  '/openapi.json', '/openapi.yaml', '/swagger.json', '/swagger.yaml',
  '/api/openapi.json', '/api/swagger.json', '/api/docs/openapi.json', '/api/v1/openapi.json',
  '/api/v3/spec.json', '/api/v3/spec.yml', '/api/v2/spec.json',
  '/v3/api-docs', '/v2/api-docs', '/api-docs', '/api-docs.json',
  '/swagger/v1/swagger.json', '/swagger/docs/v1', '/docs/openapi.json', '/openapi/v1.json',
];
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

function parseSpec(text) {
  let spec;
  try { spec = JSON.parse(text); } catch { try { spec = YAML.parse(text); } catch { return null; } }
  return spec && typeof spec === 'object' && (spec.openapi || spec.swagger) && spec.paths ? spec : null;
}

/** Try the given URLs/files, then the usual spec locations. `request` is a Playwright APIRequestContext. */
export async function discoverOpenApi(request, baseUrl, extra = [], log = () => {}) {
  for (const src of extra) {
    try {
      const text = /^https?:/i.test(src) ? await (await request.get(src)).text() : await readFile(src, 'utf8');
      const spec = parseSpec(text);
      if (spec) return { url: /^https?:/i.test(src) ? src : baseUrl, spec };
      log(`Not an OpenAPI document: ${src}`);
    } catch (e) { log(`Could not read ${src}: ${e.message}`); }
  }
  if (!request) return null;
  for (const p of CANDIDATES) {
    const url = new URL(p, baseUrl).href;
    try {
      const res = await request.get(url, { timeout: 15000, failOnStatusCode: false, maxRedirects: 0 });
      if (res.status() !== 200) continue;
      const spec = parseSpec(await res.text());
      if (spec) return { url, spec };
    } catch { /* try next */ }
  }
  return null;
}

function resolveRef(spec, obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || !obj.$ref || depth > 10) return obj;
  if (!obj.$ref.startsWith('#/')) return {};
  const target = obj.$ref.slice(2).split('/').reduce((o, k) => o?.[k.replace(/~1/g, '/').replace(/~0/g, '~')], spec);
  return resolveRef(spec, target, depth + 1) || {};
}

/** Some specs ship broken JSON in their examples (e.g. a stray quote in a filter): drop those. */
function validExample(v) {
  if (typeof v !== 'string' || !/^\s*[[{]/.test(v)) return v;
  try { JSON.parse(v); return v; } catch { return null; }
}

/** Build a small example value from a JSON schema. */
function exampleFromSchema(spec, schema, depth = 0) {
  schema = resolveRef(spec, schema);
  if (!schema || depth > 4) return null;
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;
  if (schema.enum) return schema.enum[0];
  const pick = schema.allOf || schema.oneOf || schema.anyOf;
  if (pick) {
    const parts = pick.map(s => exampleFromSchema(spec, s, depth + 1));
    return parts.every(p => p && typeof p === 'object' && !Array.isArray(p)) ? Object.assign({}, ...parts) : parts[0];
  }
  switch (schema.type) {
    case 'object': case undefined: {
      if (!schema.properties) return schema.type === 'object' ? {} : null;
      const o = {};
      for (const [k, v] of Object.entries(schema.properties).slice(0, 25)) {
        if (resolveRef(spec, v)?.readOnly) continue;
        o[k] = exampleFromSchema(spec, v, depth + 1);
      }
      return o;
    }
    case 'array': return [exampleFromSchema(spec, schema.items, depth + 1)];
    case 'integer': case 'number': return 0;
    case 'boolean': return false;
    case 'string': return schema.format === 'date' ? '2026-01-31' : schema.format === 'date-time' ? '2026-01-31T12:00:00Z' : 'string';
    default: return null;
  }
}

export function openapiToEndpoints({ spec, url: specUrl }, baseUrl) {
  // Base path: OpenAPI 3 servers[0].url, or Swagger 2 basePath.
  let prefix = '', origin = new URL(baseUrl).origin;
  const server = spec.servers?.[0]?.url;
  if (server && !server.includes('{')) {
    const u = new URL(server, specUrl);
    origin = u.origin; prefix = u.pathname.replace(/\/+$/, '');
  } else if (spec.basePath) prefix = spec.basePath.replace(/\/+$/, '');
  if (spec.host) origin = `${(spec.schemes || ['https'])[0]}://${spec.host}`;

  const out = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    const full = (path.startsWith(prefix + '/') ? '' : prefix) + path;
    for (const m of METHODS) {
      const op = item[m];
      if (!op) continue;
      const params = [...(item.parameters || []), ...(op.parameters || [])].map(p => resolveRef(spec, p));
      const pathParams = [...full.matchAll(/\{([^}]+)\}/g)].map(([, name]) => {
        const p = params.find(x => x.in === 'path' && x.name === name);
        return { name, description: p?.description?.slice(0, 200), example: p?.example ?? null };
      });
      const queryParams = params.filter(p => p.in === 'query').map(p => ({
        name: p.name,
        required: !!p.required,
        description: (p.description || '').replace(/\s+/g, ' ').slice(0, 300),
        // Only required parameters get a default example. The spec's examples for optional ones are
        // demo values for another server (filters on IDs that don't exist, old dates): keep them as hints.
        ...(() => { const ex = validExample(p.example ?? p.schema?.example ?? null); return p.required ? { example: ex } : { example: null, hint: ex }; })(),
      }));
      let bodyType = null, bodyExample = null;
      const content = resolveRef(spec, op.requestBody)?.content;
      if (content) {
        const ct = Object.keys(content).find(k => /json/i.test(k)) || Object.keys(content)[0];
        bodyType = /json/i.test(ct) ? 'json' : /form-urlencoded/i.test(ct) ? 'form' : /multipart/i.test(ct) ? 'multipart' : 'text';
        const c = content[ct] || {};
        bodyExample = c.example ?? Object.values(c.examples || {})[0]?.value ?? exampleFromSchema(spec, c.schema);
      } else {
        const bp = params.find(p => p.in === 'body');
        if (bp) { bodyType = 'json'; bodyExample = exampleFromSchema(spec, bp.schema); }
        else if (params.some(p => p.in === 'formData')) {
          bodyType = 'form';
          bodyExample = Object.fromEntries(params.filter(p => p.in === 'formData').map(p => [p.name, p.type || 'string']));
        }
      }
      out.push({
        name: toolName(m.toUpperCase(), full, op.operationId),
        method: m.toUpperCase(), origin, path: full,
        summary: (op.summary || op.description || '').replace(/\s+/g, ' ').slice(0, 300),
        tags: op.tags,
        source: 'openapi',
        pathParams, queryParams, bodyType, bodyExample,
        responseExample: null, statuses: [], count: 0,
        deprecated: op.deprecated || undefined,
      });
    }
  }
  return out;
}
