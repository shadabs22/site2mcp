// Real example IDs for detail endpoints the crawl never reached.
//
// An OpenAPI spec's examples (id=1, id=42) rarely exist on a real server, so a call with them
// fails with 404. For GET /things/{id} this calls the list endpoint GET /things once, with the
// saved login, and takes an ID from its answer. Nested paths (/meetings/{id}/items/{item_id})
// are filled round by round. Only GET list endpoints are called: nothing that writes.

import { fillPathExamples } from './normalize.js';

const RISKY = /(download|export|open|sync|refresh|send|notify|generate|trigger|run|execute)/i;

export async function probeIds(endpoints, { storageState, auth, defaultHeaders = {}, log = () => {}, max = 80 }) {
  const headers = { Accept: 'application/json', ...defaultHeaders };
  if (auth?.mode === 'token' && auth.token) headers[auth.header] = auth.scheme && auth.scheme !== 'none' ? `${auth.scheme} ${auth.token}` : auth.token;
  const cookieFor = origin => {
    const host = new URL(origin).hostname;
    return (storageState?.cookies || [])
      .filter(c => { const d = c.domain.replace(/^\./, ''); return host === d || host.endsWith('.' + d); })
      .map(c => `${c.name}=${c.value}`).join('; ');
  };

  const lists = new Map(endpoints
    .filter(e => e.method === 'GET' && e.readOnly !== false && !e.page && !RISKY.test(e.path) && !RISKY.test(e.name))
    .map(e => [e.origin + e.path, e]));
  const filled = e => !e.pathParams?.length || e.seenInTraffic || e.source === 'network' || e.examplesFromSite;
  const fetched = new Set();
  let calls = 0, total = 0;

  for (let round = 0; round < 3 && calls < max; round++) {
    const records = [];
    for (const ep of endpoints) {
      if (filled(ep) || calls >= max) continue;
      const parentPath = ep.path.slice(0, ep.path.lastIndexOf('{')).replace(/\/$/, '');
      const parent = lists.get(ep.origin + parentPath);
      if (!parent || parent === ep || !filled(parent)) continue;
      const path = parent.path.replace(/\{([^}]+)\}/g, (_, n) => encodeURIComponent(parent.pathParams.find(p => p.name === n)?.example ?? ''));
      const url = parent.origin + path;
      if (fetched.has(url)) continue;
      fetched.add(url);
      calls++;
      try {
        const cookie = cookieFor(parent.origin);
        const res = await fetch(url, { headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}) }, redirect: 'manual', signal: AbortSignal.timeout(10000) });
        if (res.ok) records.push({ url, responseBody: (await res.text()).slice(0, 200000) });
      } catch { /* unreachable: keep the spec's example */ }
    }
    if (!records.length) break;
    total += fillPathExamples(endpoints, records);
  }
  if (calls) log(`Example IDs: called ${calls} list endpoints (GET only) and found real IDs for ${total} more endpoints`);
  return total;
}
