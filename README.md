<h1 align="center"><img src="docs/site2mcp-wordmark.svg" alt="site2mcp" height="72"></h1>

<h3 align="center">Turn any website into an MCP server for your AI agent</h3>

<p align="center">
  <img src="docs/site2mcp-title.gif" alt="site2mcp: any website you can log in to, turned into tools your AI agent can use" width="860">
</p>

Turn any website you can log in to into an **MCP server** for AI agents (Claude, Cline, Cursor, VS Code Copilot, Gemini CLI…).

![site2mcp in action: one command builds the MCP server, the agent connects, answers questions from the site and adds a task after asking](docs/site2mcp-demo.gif)

*One command turns the site into an MCP server. Your AI agent can then read your data ("how many hours did I log this week?") and act for you ("add a task"), asking before it changes anything.*

```bash
npm install
node bin/site2mcp.js --url https://your-site.com --username you@example.com --save-credentials
```

One command logs in, finds the site's API and builds a ready-to-run project. The project includes:
- the MCP server;
- a Swagger test page;
- tests for every endpoint;
- a README for that site;
- the line to add to your AI agent.

**➡ Step-by-step instructions: [GETTING-STARTED.md](GETTING-STARTED.md)**

## How it works

1. **Logs in** with a hidden browser (Playwright). It finds the login form itself and handles two-step logins. `--manual-login` covers SSO, MFA and captchas, and `--token` uses an API token.
2. **Finds the endpoints** from four sources:
   - the API calls the site makes while site2mcp opens its pages. Reading only: it never clicks buttons, submits forms or follows delete or logout links;
   - the site's JavaScript, for actions the pages didn't trigger and their parameter names;
   - the site's **OpenAPI/Swagger** description, if it publishes one;
   - actions you record yourself (`--record`) or a HAR file from your browser (`--har`).
3. **Works out what each endpoint does**: read, create, update, delete or other action. It does this even when the site sends everything as `POST` to one address with the action named in the body.
4. **Finds real example values**, such as IDs that exist on the site, so that examples and tests work.
5. **Works out the login**:
   - bearer token, API key, or session cookies with CSRF token;
   - how to renew the token: refresh token, a login API, or a silent OAuth/OIDC login (Auth0, Azure AD, Keycloak, Okta).
6. **Builds and checks the project:** writes it to `output/<name>/`, starts it like an agent would, and makes one real read call.

## What you get

```
output/<name>/
├── README.md          how to run, test and connect this project, with the first endpoints to try
├── ENDPOINTS.md       every endpoint, what it does, its parameters
├── overrides.json     your own tool names, descriptions, required fields, defaults (never overwritten)
├── server.js          the MCP server (the agent starts it: node server.js)
├── api.js             Swagger test page
├── mcp-config.json    settings, including your login (private)
└── …
```

Commands inside the project:

| Command | What it does |
|---|---|
| `npm run api` | Swagger test page at http://localhost:3333/docs: GET reads, POST creates, PUT/PATCH changes, DELETE deletes |
| `npm test` | Calls every read endpoint, writes `TEST-REPORT.md` |
| `npm run test:params` | Tries parameter combinations, writes `PARAMETERS.md` |
| `npm run inspector` | Opens the official MCP Inspector |
| `npm run check` | Checks the server connects and every tool is accepted by MCP clients |
| `npm run try` | Try tools in the terminal |
| `npm run share` | Copy without your login, to give to someone |

> ⏳ **MCP Inspector: be patient.** Sometimes it takes **10–15 minutes** before the Inspector says *Connected*. After you click **Connect**, keep the page open and wait. Don't click Connect again or restart it over and over: each restart begins the wait again. Only if it still isn't connected after about 15 minutes, follow the Inspector steps in [Troubleshooting](GETTING-STARTED.md#troubleshooting).

Connecting an agent takes one entry; there is no `env` block, because the server reads its login from `mcp-config.json`:

```bash
claude mcp add <name> --scope user -- node "/full/path/to/output/<name>/server.js"
```

```json
"<name>": { "command": "node", "args": ["/full/path/to/output/<name>/server.js"] }
```

## Tools the agent gets

- **One tool per endpoint** for up to 60 endpoints: the ones seen on the site's pages and the ones you named in `overrides.json`. Each tool has:
  - fields with types;
  - required fields marked;
  - a description that starts with what the tool does ("Action: Reads data…");
  - MCP hints (read-only or destructive).
- **The rest** through `list_endpoints` (search; filter by action), `describe_endpoint` and `call_endpoint`.
- Always available:
  - **`current_date`**, for "today" and "this week";
  - **`http_request`**, for any path on the site;
  - **`generate_token`**, when the site uses tokens.
- **Safety:**
  - The agent is told to ask before anything that changes data.
  - Write actions found only in the site's JavaScript are hidden until you allow them.
  - `SITE_READONLY=true` hides every tool that changes data.

## Logins and tokens

The server keeps itself logged in:
- it renews tokens before they expire and after a `401`;
- with `--save-credentials`, it logs in again when the whole session ends.

New tokens and cookies are saved in `.auth/`.

| Renewal method | When it's used |
|---|---|
| `refresh_token` | The site issued a refresh token |
| `credentials` | A login API takes the username and password and returns a token |
| `oidc_silent` | OAuth code + PKCE (Auth0, Azure AD, Keycloak, Okta…): renews silently with the provider's login cookie, no browser |
| browser login | Fallback, with `SITE_USERNAME` / `SITE_PASSWORD` |

## Server settings

In the `env` block of `mcp-config.json`, or in the agent's config, which wins:

| Setting | Meaning |
|---|---|
| `SITE_URL` | Base URL (point it at a staging site to reuse the same tools) |
| `SITE_USERNAME`, `SITE_PASSWORD` | Log in again automatically |
| `SITE_TOKEN`, `SITE_AUTH_HEADER`, `SITE_AUTH_SCHEME` | Token login (default `Authorization: Bearer <token>`) |
| `SITE_COOKIES`, `SITE_REFRESH_TOKEN` | Session cookies and refresh token (written by the generator) |
| `SITE_READONLY=true` | Hide every tool that changes data |
| `SITE_UNTESTED_WRITES=true` | Also offer write actions never seen running |
| `SITE_TOOL_MODE` | `each`, `compact` or `auto` |
| `SITE_MAX_RESPONSE_CHARS` | Cut long answers (default 40000) |

## Good to know

- **Your permissions:** everything runs as the account you logged in with.
- **Recording is real:** in `--record` mode, actions you take in the browser really happen on the site.
- **A project is personal:** it holds your login and sample data from the site. Use `npm run share` before giving it to anyone.
- **Never tools:** login and logout endpoints are not turned into tools.
- **All options:** `node bin/site2mcp.js --help`, or the table at the end of [GETTING-STARTED.md](GETTING-STARTED.md).
