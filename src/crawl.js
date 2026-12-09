// Visits pages of the logged-in site so the app makes its API calls.
// Only follows plain GET links: never submits forms or clicks buttons, and
// skips logout/delete-style links, so crawling does not change data.

import { settle } from './login.js';
import { templatePath } from './normalize.js';

const SKIP = /(log_?out|sign_?out|logoff|delete|destroy|remove|unsubscribe|deactivate|disable|archive|revoke|reset|\.(pdf|zip|gz|png|jpe?g|gif|svg|csv|xlsx?|docx?|pptx?|ics|exe|dmg)(\?|$))/i;
const PER_TEMPLATE = 2; // /items/1 and /items/2 are enough to learn /items/{id}

function pageKey(u) {
  const hash = /^#!?\//.test(u.hash) ? u.hash : ''; // keep SPA hash routes
  return u.origin + u.pathname.replace(/\/+$/, '') + u.search + hash;
}

export async function crawl(page, { startUrls, maxPages = 30, exclude, log = () => {}, isAllowed }) {
  const origin = new URL(startUrls[0]).origin;
  const queue = [...startUrls];
  const seen = new Set();
  const perTemplate = new Map();
  let visited = 0;

  while (queue.length && visited < maxPages) {
    const raw = queue.shift();
    let u;
    try { u = new URL(raw); } catch { continue; }
    const key = pageKey(u);
    if (seen.has(key)) continue;
    seen.add(key);
    const tpl = templatePath(u.pathname).template;
    const n = perTemplate.get(tpl) || 0;
    if (n >= PER_TEMPLATE) continue;
    perTemplate.set(tpl, n + 1);

    visited++;
    log(`[${visited}/${maxPages}] ${u.href}`);
    try {
      await page.goto(u.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await settle(page, 8000);
      // Scroll to trigger lazy-loaded lists.
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => {});
      await settle(page, 3000);
    } catch (e) {
      log(`  skipped: ${e.message.split('\n')[0]}`);
      continue;
    }

    const links = await page.$$eval('a[href]', as => as
      .filter(a => !a.dataset.method && !a.dataset.turboMethod && !a.hasAttribute('download') && a.target !== '_blank')
      .map(a => a.href)).catch(() => []);
    for (const href of links) {
      let l;
      try { l = new URL(href); } catch { continue; }
      if (l.origin !== origin && !(isAllowed && isAllowed(l.hostname))) continue;
      if (SKIP.test(l.pathname + l.search) || (exclude && exclude.test(l.href))) continue;
      if (!seen.has(pageKey(l))) queue.push(l.href);
    }
  }
  return visited;
}
