// Finds the endpoint that issued the API token during login and works out how
// the generated server can call it again to get a fresh token:
//   refresh_token  the token response had a refresh_token (OAuth)
//   credentials    a login API took the username/password and returned a token
//   oidc_silent    OAuth authorization code + PKCE (Auth0, Azure AD, Keycloak, Okta…):
//                  re-run /authorize with prompt=none using the identity provider's
//                  session cookies, then exchange the code. No browser needed.

const TOKEN_FIELDS = ['access_token', 'accessToken', 'token', 'jwt', 'id_token', 'idToken', 'authToken', 'auth_token',
  'data.token', 'data.access_token', 'data.accessToken', 'result.token', 'user.token'];
const DROP_AUTHORIZE = new Set(['state', 'nonce', 'code_challenge', 'code_challenge_method', 'prompt', 'response_mode', 'login_hint', 'max_age']);

const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

function findPath(obj, value, prefix = '', depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 4) return null;
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (v === value) return p;
    const deeper = findPath(v, value, p, depth + 1);
    if (deeper) return deeper;
  }
  return null;
}

function parseBody(postData, contentType) {
  if (/json/i.test(contentType) || /^\s*\{/.test(postData)) {
    try { return { type: 'json', value: JSON.parse(postData) }; } catch { /* fall through */ }
  }
  return { type: 'form', value: Object.fromEntries(new URLSearchParams(postData)) };
}

function templatize(v, username, password) {
  if (typeof v === 'string') return v === password ? '{{password}}' : v === username ? '{{username}}' : v;
  if (Array.isArray(v)) return v.map(x => templatize(x, username, password));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, templatize(x, username, password)]));
  return v;
}

const hasValue = (v, needle) => JSON.stringify(v).includes(JSON.stringify(needle).slice(1, -1));

/**
 * @returns {{provider: object, secrets: {refreshToken?: string}} | null}
 * provider goes into endpoints.json (no secrets); secrets go into the MCP config env.
 */
export function detectTokenProvider(recorder, { bearer, username, password } = {}) {
  const calls = [...(recorder.tokenCalls || [])].reverse();
  if (!calls.length) return null;
  // Prefer the call whose response contains the token the app actually sent.
  const matching = bearer ? calls.find(c => findPath(c.response, bearer)) : null;
  const call = matching || calls.find(c => TOKEN_FIELDS.some(f => typeof get(c.response, f) === 'string'));
  if (!call) return null;

  const tokenField = (bearer && findPath(call.response, bearer)) || TOKEN_FIELDS.find(f => typeof get(call.response, f) === 'string');
  const expiresField = ['expires_in', 'expiresIn', 'data.expires_in'].find(f => typeof get(call.response, f) === 'number');
  const body = parseBody(call.postData, call.requestContentType);
  const base = { tokenUrl: call.url.split('#')[0], tokenField, expiresField, bodyType: body.type };
  const clientId = body.value.client_id;

  const refresh = get(call.response, 'refresh_token') || get(call.response, 'refreshToken');
  if (typeof refresh === 'string') {
    return {
      provider: { ...base, strategy: 'refresh_token', clientId, extra: body.value.audience ? { audience: body.value.audience } : undefined,
        refreshField: get(call.response, 'refresh_token') ? 'refresh_token' : 'refreshToken' },
      secrets: { refreshToken: refresh },
    };
  }

  if (password && hasValue(body.value, password)) {
    return {
      provider: { ...base, strategy: 'credentials', bodyTemplate: templatize(body.value, username, password) },
      secrets: {},
    };
  }

  if (body.value.grant_type === 'authorization_code' && body.value.code_verifier) {
    const auth = [...(recorder.authorizeUrls || [])].reverse()
      .map(u => new URL(u)).find(u => !clientId || u.searchParams.get('client_id') === clientId);
    if (auth) {
      const params = {};
      for (const [k, v] of auth.searchParams) if (!DROP_AUTHORIZE.has(k)) params[k] = v;
      return {
        provider: { ...base, strategy: 'oidc_silent', authorizeUrl: auth.origin + auth.pathname, params,
          clientId: clientId || params.client_id, redirectUri: body.value.redirect_uri || params.redirect_uri },
        secrets: {},
      };
    }
  }
  return null;
}
