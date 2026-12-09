// Generic form login with Playwright.
// Used by the generator, and copied into every generated MCP server so it can
// log in again when the saved session expires.

const PASS_SEL = 'input[type=password]';
const USER_SELS = [
  'input[autocomplete=username]',
  'input[type=email]',
  'input[name=username i]', 'input[id=username i]',
  'input[name=login i]', 'input[id=login i]',
  'input[name*=user i]', 'input[id*=user i]',
  'input[name*=email i]', 'input[id*=email i]',
  'input[name*=login i]', 'input[id*=login i]',
  'input[type=text]',
  'input:not([type])',
];
const SUBMIT_SEL = [
  'button[type=submit]', 'input[type=submit]',
  'button:has-text("Sign in")', 'button:has-text("Log in")', 'button:has-text("Login")',
  'button:has-text("Next")', 'button:has-text("Continue")',
].join(', ');
const LOGIN_LINK_SEL = [
  'button:has-text("Sign in")', 'button:has-text("Log in")', 'button:has-text("Login")',
  'a:has-text("Sign in")', 'a:has-text("Log in")', 'a:has-text("Login")',
  'a[href*="login" i]', 'a[href*="signin" i]', 'a[href*="sign_in" i]',
].join(', ');

const vis = sel => `${sel} >> visible=true`;

export async function settle(page, timeout = 10000) {
  await page.waitForLoadState('domcontentloaded', { timeout }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout }).catch(() => {});
}

async function isVisible(scope, sel) {
  return (await scope.locator(vis(sel)).count()) > 0;
}

async function findUserField(scope) {
  for (const sel of USER_SELS) {
    const loc = scope.locator(vis(sel));
    if (await loc.count()) return loc.first();
  }
  return null;
}

async function submit(page, field, selectors) {
  const form = field.locator('xpath=ancestor::form[1]');
  const btnSel = selectors.submit || SUBMIT_SEL;
  const scoped = (await form.count()) ? form.locator(vis(btnSel)) : page.locator(vis(btnSel));
  if (await scoped.count()) await scoped.first().click();
  else await field.press('Enter');
}

/**
 * Log in through the site's login form.
 * @returns {Promise<{ok: boolean, url: string, message?: string}>}
 */
export async function login(page, { url, loginUrl, username, password, selectors = {}, timeout = 30000, log = () => {} }) {
  const passSel = selectors.pass || PASS_SEL;
  await page.goto(loginUrl || url, { waitUntil: 'domcontentloaded', timeout });
  await settle(page);

  // No login form on the start page: follow a "Sign in" link, then try /login.
  const hasForm = async () => (await isVisible(page, passSel)) ||
    (selectors.user ? await isVisible(page, selectors.user) : false);
  if (!(await hasForm()) && !loginUrl) {
    const link = page.locator(vis(LOGIN_LINK_SEL));
    if (await link.count()) {
      log('Clicking the sign-in link/button');
      await link.first().click().catch(() => {});
      await settle(page);
      // SSO providers (Auth0, Azure AD, Okta, Keycloak…) may take a moment to render the form.
      await page.locator(vis(passSel)).first().waitFor({ timeout: 10000 }).catch(() => {});
    }
    if (!(await hasForm())) {
      log('Trying /login');
      await page.goto(new URL('/login', url).href, { waitUntil: 'domcontentloaded', timeout }).catch(() => {});
      await settle(page);
    }
  }

  // Prefer the username field in the same form as the password field.
  const passLoc = page.locator(vis(passSel));
  let scope = page;
  if (await passLoc.count()) {
    const form = passLoc.first().locator('xpath=ancestor::form[1]');
    if (await form.count()) scope = form;
  }
  const userField = selectors.user ? page.locator(vis(selectors.user)).first() : await findUserField(scope);
  if (!userField && !(await passLoc.count())) {
    return { ok: false, url: page.url(), message: 'No login form found. Pass --login-url or the selector options, or use --manual-login.' };
  }

  if (userField) await userField.fill(username);

  // Two-step logins ask for the username first, then show the password field.
  if (!(await passLoc.count())) {
    log('Two-step login: submitting username first');
    await submit(page, userField, selectors);
    await page.locator(vis(passSel)).first().waitFor({ timeout }).catch(() => {});
  }
  const pass = page.locator(vis(passSel)).first();
  if (!(await pass.count())) return { ok: false, url: page.url(), message: 'Password field never appeared.' };
  await pass.fill(password);
  await submit(page, pass, selectors);

  await page.locator(vis(passSel)).first().waitFor({ state: 'detached', timeout }).catch(() => {});
  await settle(page);

  if (await isVisible(page, passSel)) {
    const err = await page.locator('.flash, .alert, .error, [role=alert], .errorExplanation, .notification')
      .allInnerTexts().catch(() => []);
    return { ok: false, url: page.url(), message: 'Still on the login page. ' + err.join(' ').trim().slice(0, 300) };
  }
  return { ok: true, url: page.url() };
}

/** Read a CSRF token from the page's <meta> tags (Rails, Laravel, Django templates, ...). */
export async function readCsrfMeta(page) {
  return page.evaluate(() => {
    const m = document.querySelector('meta[name="csrf-token"], meta[name="_csrf"], meta[name="csrf_token"], meta[name="X-CSRF-TOKEN"]');
    return m ? m.getAttribute('content') : null;
  }).catch(() => null);
}

/**
 * Standalone login used by generated servers to refresh an expired session.
 * Returns the Playwright storageState ({cookies, origins}) and, for apps that
 * call their API with a bearer token (Auth0, OAuth SPAs), the latest
 * Authorization header the app sent to its own site.
 */
export async function loginForStorageState({ url, loginUrl, username, password, selectors, headless = true }) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless });
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const site = new URL(url).hostname.split('.').slice(-2).join('.');
    let authorization = null;
    context.on('request', req => {
      const h = req.headers().authorization;
      try { if (h && new URL(req.url()).hostname.endsWith(site)) authorization = h; } catch { /* ignore */ }
    });
    const page = await context.newPage();
    const res = await login(page, { url, loginUrl, username, password, selectors });
    if (!res.ok) throw new Error('Re-login failed: ' + res.message);
    if (!authorization) { await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => {}); await settle(page); }
    const state = await context.storageState();
    return { ...state, authorization };
  } finally {
    await browser.close();
  }
}
