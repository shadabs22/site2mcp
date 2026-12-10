// Records API traffic (XHR/fetch, JSON documents and form submissions)
// from a Playwright browser context or from a HAR file exported by DevTools.

import { readFile } from 'node:fs/promises';

const STATIC_EXT = /\.(js|mjs|css|map|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|otf|eot|mp4|webm|mp3|wav)$/i;
const BODY_LIMIT = 20000;

/** Rough "same site": compares the last two labels of the host name. */
export function siteOf(hostname) {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname) || !hostname.includes('.')) return hostname;
  return hostname.split('.').slice(-2).join('.');
}

export class Recorder {
  constructor({ baseUrl, includeHosts = [] }) {
    this.site = siteOf(new URL(baseUrl).hostname);
    this.includeHosts = new Set(includeHosts);
    this.records = [];
    this.pending = new Set();
  }

  hostAllowed(hostname) {
    return siteOf(hostname) === this.site || this.includeHosts.has(hostname);
  }

  /** Should this request be kept as an API call? */
  wanted({ url, method, resourceType, responseContentType }) {
    let u;
    try { u = new URL(url); } catch { return false; }
    if (!/^https?:$/.test(u.protocol) || !this.hostAllowed(u.hostname)) return false;
    if (STATIC_EXT.test(u.pathname)) return false;
    if (resourceType === 'xhr' || resourceType === 'fetch') return true;
    if (resourceType === 'document' && method !== 'GET') return true; // classic form posts
    return /json/i.test(responseContentType || '');
  }

  attach(context) {
    // Auth flows can run on another host (Auth0, Azure AD, Keycloak…), so watch every host here.
    this.authorizeUrls = [];
    this.tokenCalls = [];
    context.on('request', req => {
      try {
        const u = new URL(req.url());
        if (/\/authori[sz]e\/?$/i.test(u.pathname) && u.searchParams.get('client_id') && u.searchParams.get('redirect_uri')) {
          this.authorizeUrls.push(req.url());
        }
      } catch { /* ignore */ }
    });
    // The site's own JavaScript: read later for actions the crawl didn't trigger.
    this.scripts = new Map();
    // HTML of pages and of HTML fragments loaded into them: their forms and dropdowns describe requests.
    this.pages = new Map();
    let scriptBytes = 0, pageBytes = 0;
    context.on('response', res => {
      const req = res.request();
      const ct = res.headers()['content-type'] || '';
      if (!/text\/html/i.test(ct) || pageBytes > 80e6 || res.status() >= 400) return;
      if (!['document', 'xhr', 'fetch'].includes(req.resourceType())) return;
      let u;
      try { u = new URL(req.url()); } catch { return; }
      if (!this.hostAllowed(u.hostname) || this.pages.has(u.pathname)) return;
      const p = res.text().then(t => { if (t.length < 5e6) { this.pages.set(u.pathname, t); pageBytes += t.length; } }).catch(() => {});
      this.pending.add(p);
      p.finally(() => this.pending.delete(p));
    });
    context.on('response', res => {
      const req = res.request();
      const type = req.resourceType();
      if ((type !== 'script' && type !== 'document') || scriptBytes > 60e6) return;
      let host;
      try { host = new URL(req.url()).hostname; } catch { return; }
      const key = type === 'document' ? `page:${req.url()}` : req.url();
      if (!this.hostAllowed(host) || this.scripts.has(key)) return;
      // Pages: only their inline <script> blocks (server-rendered sites keep their AJAX calls there),
      // marked with the page they came from.
      const p = res.text().then(t => {
        if (type === 'document') {
          const inline = [...t.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).join('\n;\n');
          if (!inline.trim()) return;
          t = `/*site2mcp-page:${new URL(req.url()).pathname}*/\n${inline}`;
        }
        this.scripts.set(key, t); scriptBytes += t.length;
      }).catch(() => {});
      this.pending.add(p);
      p.finally(() => this.pending.delete(p));
    });
    context.on('response', res => {
      const p = this.onTokenResponse(res).catch(() => {});
      this.pending.add(p);
      p.finally(() => this.pending.delete(p));
    });
    context.on('response', res => {
      const p = this.onResponse(res).catch(() => {});
      this.pending.add(p);
      p.finally(() => this.pending.delete(p));
    });
  }

  async flush() {
    await Promise.all([...this.pending]);
  }

  /** Remember POST calls whose JSON response carries a token (login APIs, OAuth token endpoints). */
  async onTokenResponse(res) {
    const req = res.request();
    if (req.method() !== 'POST' || res.status() >= 400) return;
    if (!/json/i.test(res.headers()['content-type'] || '')) return;
    const text = await res.text().catch(() => '');
    if (!/token|jwt/i.test(text) || text.length > 100000) return;
    let json;
    try { json = JSON.parse(text); } catch { return; }
    this.tokenCalls.push({
      url: req.url(),
      requestContentType: req.headers()['content-type'] || '',
      postData: req.postData() || '',
      response: json,
    });
  }

  async onResponse(res) {
    const req = res.request();
    const headers = res.headers();
    const responseContentType = headers['content-type'] || '';
    const rec = { url: req.url(), method: req.method(), resourceType: req.resourceType(), responseContentType };
    if (!this.wanted(rec)) return;
    let responseBody = null;
    // XHR/fetch bodies are kept whatever their type: some servers send JSON as text/html.
    const apiCall = rec.resourceType === 'xhr' || rec.resourceType === 'fetch';
    if ((apiCall || /json|text\/plain|xml|javascript/i.test(responseContentType)) && !/^(image|audio|video|font)\//i.test(responseContentType) && res.status() !== 204) {
      responseBody = await res.text().then(t => t.slice(0, BODY_LIMIT)).catch(() => null);
    }
    this.records.push({
      ...rec,
      status: res.status(),
      requestHeaders: await req.allHeaders().catch(() => req.headers()),
      postData: req.postData(),
      responseBody,
      page: (() => { try { return req.frame()?.url() || null; } catch { return null; } })(),
      source: 'network',
    });
  }

  /** Add records from a HAR file (DevTools → Network → Export HAR). */
  async addHar(file) {
    const har = JSON.parse(await readFile(file, 'utf8'));
    const cookies = new Map();
    let added = 0;
    for (const e of har.log?.entries || []) {
      const rq = e.request, rs = e.response;
      const headerObj = Object.fromEntries((rq.headers || []).map(h => [h.name.toLowerCase(), h.value]));
      const respCt = (rs.content?.mimeType || (rs.headers || []).find(h => /^content-type$/i.test(h.name))?.value || '');
      const rec = {
        url: rq.url,
        method: rq.method,
        resourceType: e._resourceType || (/json/i.test(respCt) ? 'fetch' : 'other'),
        responseContentType: respCt,
      };
      if (!this.wanted(rec)) continue;
      let body = rs.content?.text ?? null;
      if (body && rs.content?.encoding === 'base64') body = Buffer.from(body, 'base64').toString('utf8');
      this.records.push({
        ...rec,
        status: rs.status,
        requestHeaders: headerObj,
        postData: rq.postData?.text ?? null,
        responseBody: body ? body.slice(0, BODY_LIMIT) : null,
        source: 'har',
      });
      added++;
      const host = new URL(rq.url).hostname;
      for (const c of rq.cookies || []) cookies.set(`${host}\t${c.name}`, { name: c.name, value: c.value, domain: host, path: '/' });
    }
    return { added, cookies: [...cookies.values()] };
  }
}
