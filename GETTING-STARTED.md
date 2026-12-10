<h1 align="center"><img src="docs/site2mcp-wordmark.svg" alt="site2mcp" height="72"></h1>

<h3 align="center">Turn any website into an MCP server for your AI agent</h3>

<p align="center">
  <img src="docs/site2mcp-title.gif" alt="site2mcp: any website you can log in to, turned into tools your AI agent can use" width="860">
</p>

## site2mcp user guide: from website to AI agent in 7 steps

site2mcp turns a website you can log in to into an **MCP server**, so AI agents (Claude, Cline, Cursor, VS Code Copilot, Gemini CLI…) can read and use the site for you.

You give it the site's address and your login. It logs in, finds the site's API, and builds a ready-to-run project with:

- an **MCP server** for your AI agent,
- a **Swagger test page** to try every endpoint in your browser,
- **tests** that call every endpoint and report what works,
- a **README** written for that site, with the first endpoints to try.

![site2mcp in action: generate the MCP server, connect the agent, ask a question, let it act](docs/site2mcp-demo.gif)

*The whole flow in 30 seconds: **generate** the server with one command, **connect** it to your agent, **ask** about your data, and let the agent **act**. It asks before changing anything.*

This guide takes you from nothing to an agent using the site, in seven steps.

> **About the examples:** they use a made-up site, **`https://www.abcd.com`**, a task and timesheet app where you log in as `you@abcd.com`. Replace these with your own site, login and tool names. For `www.abcd.com`, site2mcp creates a project called **`abcd-com`**: it drops `www.` and turns dots into dashes.

| Step | What you do | Time |
|---|---|---|
| [1. Install](#1-install-site2mcp-once) | Install site2mcp | 2 min, once |
| [2. Generate](#2-generate-the-mcp-project) | One command: logs in and builds the project | 1–3 min |
| [3. Look around](#3-whats-in-the-project) | See what was created | 2 min |
| [4. Try it in Swagger](#4-try-it-in-your-browser-swagger) | Call real endpoints from your browser | 5 min |
| [5. Test it](#5-test-it) | Test every endpoint; check it with the MCP Inspector | 5 min |
| [6. Connect your agent](#6-connect-your-ai-agent) | Add one line to your agent | 2 min |
| [7. Use and improve](#7-use-it-and-improve-it) | Ask questions; give tools clear names | as needed |

---

## Before you start

- **Node.js 20 or later.** Check with `node -v`. Get it from [nodejs.org](https://nodejs.org). The MCP Inspector (step 5) needs Node 22 or later.
- **An account on the site.** The MCP server works with your permissions: it can see and do what you can see and do on the site.
- **The site's address**, e.g. `https://www.abcd.com`.

> **Good to know:** generating only **reads** the site. site2mcp opens pages and records the calls the site makes. It never clicks buttons, submits forms or follows delete or logout links. Nothing is changed unless you choose to record actions yourself (`--record`, step 2).

---

## 1. Install site2mcp (once)

Open a terminal (PowerShell on Windows) in the `site2mcp` folder:

```bash
cd site2mcp
npm install
```

This also downloads the Chromium browser that site2mcp uses to log in. Check that it works:

```bash
node bin/site2mcp.js --help
```

---

## 2. Generate the MCP project

### The command

```bash
node bin/site2mcp.js --url https://www.abcd.com --username you@abcd.com --save-credentials
```

- `--url`: the site, ideally the page you see after logging in (e.g. `https://www.abcd.com/dashboard`).
- `--username`: your login name or email.
- `--save-credentials`: **recommended.** The server can then log in again by itself when the session ends. Without it, you'll have to run this command again every time the login expires.

The command above has no password: site2mcp asks for it when it starts (see below).

### Where to put your password

Choose **one** of these ways:

**A. Type it when asked (simplest and safest).** Run the command without a password. site2mcp asks for it, and nothing is shown while you type:

```
> node bin/site2mcp.js --url https://www.abcd.com --username you@abcd.com --save-credentials
Password for you@abcd.com: ********
```

**B. In an environment variable.** Use this for scripts, or if typing doesn't work in your terminal:

```powershell
# PowerShell (Windows)
$env:SITE_PASSWORD = 'MyP@ss#123'
node bin/site2mcp.js --url https://www.abcd.com --username you@abcd.com --save-credentials
```

```bash
# bash (Mac, Linux, Git Bash)
SITE_PASSWORD='MyP@ss#123' node bin/site2mcp.js --url https://www.abcd.com --username you@abcd.com --save-credentials
```

**C. In the command itself.** This is easy, but the password stays in your terminal history:

```bash
node bin/site2mcp.js --url https://www.abcd.com --username you@abcd.com --password 'MyP@ss#123' --save-credentials
```

> Always put the password in **single quotes** `'…'`, so characters like `#`, `$`, `!` or `&` are kept as they are.

**After generating**, with `--save-credentials`, the password is stored in the project's **`mcp-config.json`**. The server uses it to log in again by itself. **To change it later**, for example after you change your password on the site, edit `SITE_PASSWORD` there:

```json
{
  "mcpServers": {
    "abcd-com": {
      "command": "node",
      "args": ["D:/…/site2mcp/output/abcd-com/server.js"],
      "env": {
        "SITE_URL": "https://www.abcd.com",
        "SITE_USERNAME": "you@abcd.com",
        "SITE_PASSWORD": "MyP@ss#123"
      }
    }
  }
}
```

Your file may contain more settings in `env` (`SITE_TOKEN`, `SITE_COOKIES`…); leave those as they are. After editing, restart your agent, or the Swagger page if it's running. The same file is used by `npm run api`, `npm test`, the MCP Inspector and your agent.

> 🔒 `mcp-config.json` now holds your password. Don't share the project folder as it is: see [Your login and sharing a project](#your-login-and-sharing-a-project).

### Pick the command for your kind of login

| Your situation | Command |
|---|---|
| Normal username + password form | `node bin/site2mcp.js --url https://www.abcd.com --username you@abcd.com --save-credentials` |
| Login is on a separate page | add `--login-url https://www.abcd.com/login` |
| "Sign in with Microsoft/Google", SSO, two-factor (MFA), captcha | `node bin/site2mcp.js --url https://www.abcd.com --manual-login`: a browser window opens; log in yourself, then press Enter in the terminal |
| The site gives you an API token | `node bin/site2mcp.js --url https://www.abcd.com --token <token>` (add `--token-scheme Basic` or `--token-header X-Api-Key` if needed) |
| You want to watch what it does | add `--headed` |
| Login form not recognised | add `--user-selector "#email" --pass-selector "#password" --submit-selector "button[type=submit]"` |

### What happens

1. **Logs in** in a hidden browser.
2. **Opens up to 30 pages** of the site and records every API call they make.
3. **Reads the site's JavaScript** to find actions the pages didn't trigger, with their parameter names.
4. **Imports the site's API description** (OpenAPI/Swagger) if it publishes one.
5. **Finds real example values**, such as IDs that exist, so that tests and examples work.
6. **Builds the project** in `output/abcd-com/` and installs it.
7. **Checks it:** starts the new server like an agent would and makes one real read call.

### The result

When it finishes you see a summary like this:

```
✓ MCP server ready: abcd-com

  Site        https://www.abcd.com
  Endpoints   120: 70 read, 18 create, 20 update, 10 delete, 2 other actions
              found: 40 from traffic, 80 from the site's JavaScript
  Login       token (Bearer), renewed automatically, logs in again by itself
  Folder      D:\…\site2mcp\output\abcd-com
  Check       ✓ starts in 0.6 s   ✓ 45 tools   ✓ list_tasks answered (HTTP 200)

1. Try it in your browser (Swagger)
2. Test it
3. Connect your AI agent, then restart it
   …
```

**Check the "Check" line.** Three ✓ marks mean the project works. If you see ✗, see [Troubleshooting](#troubleshooting).

The summary also prints the exact commands for steps 4–6, with the right folder and paths filled in. Keep the terminal open, or find the same steps in the project's `README.md`.

### Optional: record actions such as "add task" or "apply leave"

Opening pages only shows how the site **reads** data. To teach it how the site **creates, edits or deletes** things, run the command again with `--record`:

```bash
node bin/site2mcp.js --url https://www.abcd.com --username you@abcd.com --save-credentials --record
```

A browser window opens. Do each action once (e.g. add a task, edit it, delete it), then press Enter in the terminal.

> ⚠️ These actions **really happen** on the site. Use a test item you can delete afterwards.

Recordings are saved in `output/abcd-com/captures/` and reused on every later run, so you only do this once. You can also export a HAR file from your browser (DevTools → Network → Export HAR) and pass it with `--har file.har`.

---

## 3. What's in the project

```
output/abcd-com/
├── README.md          ← start here: how to run, test and connect THIS project
├── ENDPOINTS.md       every endpoint: what it does (read/create/update/delete), its parameters
├── overrides.json     your own tool names, descriptions, required fields, defaults (never overwritten)
├── server.js          the MCP server your agent starts
├── api.js             the Swagger test page (npm run api)
├── mcp-config.json    settings, including your login and password   ← private
├── vscode-mcp.json    the same, in VS Code's format                 ← private
├── .auth/             saved session and token, kept fresh           ← private
├── captures/          actions you recorded with --record            ← private
├── endpoints.json     the endpoint list (rewritten on every run: edit overrides.json instead)
└── try.mjs, test-*.mjs, share.mjs, …   tools behind the npm commands below
```

All commands are run **inside the project folder** (`cd output/abcd-com`):

| Command | What it does |
|---|---|
| `npm run api` | Swagger test page at http://localhost:3333/docs |
| `npm test` | Calls every read endpoint and writes `TEST-REPORT.md` |
| `npm run test:params` | Tries parameter combinations and writes `PARAMETERS.md` |
| `npm run inspector` | Opens the official MCP Inspector |
| `npm run check` | Checks that the server connects and that every tool is accepted by MCP clients |
| `npm run try` | Try tools by typing in the terminal |
| `npm run share` | Makes a copy without your login, to give to someone |

---

## 4. Try it in your browser (Swagger)

```bash
cd output/abcd-com
npm run api
```

Open **http://localhost:3333/docs**. Port 3333 busy? Use `$env:PORT=3334; npm run api` (PowerShell) or `PORT=3334 npm run api` (bash).

### Read the page

- **One section per page of the site.** Sections marked ✏️ contain endpoints that change data.
- **The method shows what an endpoint does:**

  | Method | Meaning |
  |---|---|
  | **GET** | reads data, changes nothing |
  | **POST** | creates something (or runs another action, such as sending a report) |
  | **PUT / PATCH** | changes something |
  | **DELETE** | deletes something |

- **Each endpoint also shows the site's real call.** Many sites send everything as `POST` to one address and name the action inside the request, e.g. `POST /api/` with `type=getData, command=getTasks`. site2mcp reads those names, so the page shows a read as GET, `addTask` as POST, `updateTask` as PUT and `deleteTask` as DELETE.
- **The filter box** at the top finds endpoints by name.

### Call an endpoint

1. Click an endpoint, for example **GET /api/list_tasks**.
2. Click **Try it out**. The fields are already filled with example values, with recent dates.
3. Change values if you like, then click **Execute**.
4. The answer has `"ok": true`, `"http_status": 200` and, in `data`, what the site returned.

The project's `README.md` (section 3) lists **2–3 endpoints that returned data when the site was scanned**. Start with those: it gives the exact values, what to expect, and the same call for the terminal, e.g.:

```powershell
Invoke-RestMethod -Uri "http://localhost:3333/api/list_tasks?from_date=2026-12-01&to_date=2026-12-09"
```

```bash
curl "http://localhost:3333/api/list_tasks?from_date=2026-12-01&to_date=2026-12-09"
```

### Safety

- **Writes need confirmation:** endpoints that change data only run when you set **confirm** to `true`. Without it you get an error and nothing happens.
- **Same server as your agent:** the page uses the same MCP server and login your agent will use. What works here works for the agent.
- **Only on your computer:** the page is not reachable from other machines.

Stop it with **Ctrl+C**.

---

## 5. Test it

### Test every endpoint at once

```bash
npm test
```

Every **read** endpoint is called with its example values. The result goes to `TEST-REPORT.md`:

```
PASS    200    155ms  list_tasks
EMPTY   200    163ms  get_notifications  ← no data returned
…
42 passed, 4 empty, 0 failed, 3 no real ID (nothing to look up), 1 no permission, 70 skipped
```

| Result | Meaning | Action |
|---|---|---|
| **PASS** | Returned data | none |
| **EMPTY** | Worked, but nothing to show for these values (e.g. no notifications) | usually none |
| **NO-ID** | Looks up one item, but no item of that kind exists on this site (e.g. no meetings) | none |
| **DENIED** | Your account isn't allowed to do this | none |
| **FAIL** | A real problem | read the note; `401` means the login expired |
| **SKIPPED** | Changes data, or was never seen running on the site | see below |

**Why some endpoints are skipped:**
- **Endpoints that change data** are skipped. Run `npm test -- --include-writes` only if you really want to create, change and delete things.
- **Actions found only in the site's JavaScript** are skipped too. They were never seen running, so what they really do is unknown. Even an action named `get…` can send emails or messages. Test one on purpose with `npm test -- --only <name>`.

More options: `npm test -- --only list_tasks,get_task` tests just those. Add `--verbose` to see the server's log.

**Every parameter of every endpoint:**

```bash
npm run test:params
```

This writes `PARAMETERS.md`: each parameter with an example and its effect (required, changes the result, or no effect seen). It only calls read endpoints.

### Check it with the MCP Inspector

The [MCP Inspector](https://github.com/modelcontextprotocol/inspector) is the official test tool for MCP servers. It shows the tools exactly as an AI agent sees them.

```bash
npm run inspector
```

1. A browser page opens. If it doesn't, copy the link from the terminal, **including** the `?MCP_…TOKEN=…` part.
2. The connection is already filled in: **STDIO**, command `node`, and as arguments the **full path** to the project's `server.js`. The terminal prints the exact values. **Don't add environment variables**: the server reads your login and password from `mcp-config.json` itself.
   > The Inspector page **remembers** the command, arguments, working directory and environment variables of the last server you opened. If they belong to another project, it shows "Connection timed out". Make them match what the terminal printed, or open the link in a **private/incognito window**, which starts with no saved settings.
3. Click **Connect** and wait until it says *Connected*. This is often quick, but **sometimes it takes 10–15 minutes** (see the note below).
4. Click **Tools** at the top. The tools have readable titles, such as **List tasks (read)** or **Add task (create)**.
5. Click a tool and fill in its fields. Required ones are marked. Then click **Run Tool**. Example: `list_tasks` with `from_date` = `2026-12-01` and `to_date` = `2026-12-09`.
6. The answer shows below the form, starting with `HTTP 200 OK`. Every message is also listed in the **Protocol** panel on the right.

> ⏳ **Be patient when connecting.** Sometimes the Inspector needs **10–15 minutes** before it says *Connected*. After you click **Connect**, keep the page open and wait. Don't click Connect again, close the tab or restart `npm run inspector` over and over: each restart begins the wait again. Only if it still isn't connected after about 15 minutes, follow the steps in [Troubleshooting](#troubleshooting).

### Try tools in the terminal

```bash
npm run try
```

```
mcp> list task               ← tools with "task" in the name or description
mcp> info list_tasks         ← what it does and its fields
mcp> list_tasks              ← asks for each field (required first), then calls it
mcp> get_task {"task_id":"1042"}   ← or give all fields as JSON
mcp> quit
```

Tools that change data ask "Run it? (yes/no)" first.

---

## 6. Connect your AI agent

Your agent starts the server itself; you don't run it. It only needs **`node`** and the **full path to `server.js`**. The end of step 2 printed these lines with your path, and so does the project's `README.md` (section 7). Use forward slashes in the path, even on Windows.

**Claude Code** (one command):

```bash
claude mcp add abcd-com --scope user -- node "D:/tools/site2mcp/output/abcd-com/server.js"
```

Check it with `claude mcp list`.

**Claude Desktop, Cline, Cursor, Windsurf, Gemini CLI**: add this entry inside `"mcpServers"` in the agent's settings file:

```json
"abcd-com": { "command": "node", "args": ["D:/tools/site2mcp/output/abcd-com/server.js"] }
```

| Agent | Settings file |
|---|---|
| Cline (VS Code) | Cline panel → MCP Servers → Configure (`cline_mcp_settings.json`) |
| Claude Desktop | `%APPDATA%\Claude\claude_desktop_config.json` (Windows), `~/Library/Application Support/Claude/claude_desktop_config.json` (Mac) |
| Cursor | `~/.cursor/mcp.json` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` |
| Gemini CLI | `~/.gemini/settings.json` |

If the file already lists other servers, add the entry next to them; don't replace the file. A complete file then looks like:

```json
{
  "mcpServers": {
    "some-other-server": { "command": "…" },
    "abcd-com": { "command": "node", "args": ["D:/tools/site2mcp/output/abcd-com/server.js"] }
  }
}
```

**VS Code (Copilot)**: in `.vscode/mcp.json`, inside `"servers"`:

```json
"abcd-com": { "type": "stdio", "command": "node", "args": ["D:/tools/site2mcp/output/abcd-com/server.js"] }
```

**Then restart the agent**, or reload its MCP servers. The tools appear in its tool list.

> **No password or `env` block is needed here:** the server reads your login and password from the `mcp-config.json` next to it. If you prefer to keep the password in the agent's own settings instead, add an `env` block to the entry, e.g. `"env": { "SITE_USERNAME": "you@abcd.com", "SITE_PASSWORD": "MyP@ss#123" }`. Settings in the agent's `env` win over `mcp-config.json`.

---

## 7. Use it, and improve it

### Ask your agent

Ask in plain language. The agent picks the tool and fills in the fields:

- "Show my tasks for today."
- "How many hours did I log per project this month?"
- "What are the holidays in 2026?"
- "Add a task for today, 10:00–11:00, project Apollo: code review." (The agent should ask you before changing anything.)

Every server also has a **`current_date`** tool, so "today" and "this week" are worked out correctly.

### What the agent can do

- **Own tools:** up to 60 endpoints get a tool of their own: the ones seen on the site's pages, plus the ones you named in `overrides.json`.
- **The rest, through three tools:** `list_endpoints` (search; filter by `action`: read, create, update, delete), `describe_endpoint` (fields and examples) and `call_endpoint`.
- **Not shown:** actions found only in the site's JavaScript that would change data. Show them all with `"SITE_UNTESTED_WRITES": "true"` (see [Settings](#settings)), or one by naming it in `overrides.json`.
- **Answers as plain data:** many sites answer with JSON inside a string, base64, or ready-made HTML table rows and cards. The server turns that into records, with the column names of the site's own page (e.g. `"Order Number": "0812202602", "Customer Name": "Client Co."`) and the IDs hidden in the page markup (e.g. `"EditUser": 6326`). Any tool returns the answer exactly as the site sent it with `raw: true`.
- **Answers that explain themselves:** a few lines before the data say what it holds, e.g. `10 records in "HTMLStr", each with: Role, User Name, Email…`, `This is one page: 10 of 35 records. For the next page call again with PageIndex=1.`, and what codes mean, as the site's own dropdowns name them (`Status 8 = Art Approval Needed`). An answer too long to send is cut between whole records, and says how many it shows. When an answer is a whole page (a settings page, an edit form), you get the values its forms show, by label (`"Subject (EmailSetting.Subject)": "Order <<order number>> approved"`), instead of the page text; passwords are never shown. `raw: true` gives the page itself.
- **Reads work without arguments:** a read tool sends the same request the site's own page sends, so calling it with no arguments returns what that page shows. The agent only changes the filters it needs. Tool descriptions list the values each page uses, e.g. `lstArtApprovalStatus`: `"1"` = Received, `"3"` = Assigned.

### Give tools clear names (`overrides.json`)

Tools are named after the site's own API, and those names aren't always clear. For example, the "My Tasks" page of `www.abcd.com` might use an action called `getData/getDashboardSearch`, which becomes a tool named `get_data_get_dashboard_search`. To fix that:

1. Find the endpoint in `ENDPOINTS.md`. The **Site action** and **page** columns show where the site uses it.
2. Describe it in `overrides.json` in the project folder (`output/abcd-com/overrides.json`):

```json
{
  "instructions": "This is the ABCD task app. 'Tasks' and 'entries' mean the same thing.",
  "endpoints": {
    "getData/getDashboardSearch": {
      "name": "list_tasks",
      "description": "My tasks for a date range. For today, call current_date first and pass from_date = to_date = today.",
      "required": ["from_date", "to_date"],
      "fields": { "from_date": "From date, YYYY-MM-DD", "to_date": "To date, YYYY-MM-DD" },
      "defaults": { "status": "all" }
    }
  }
}
```

3. Restart the MCP server in your agent, and `npm run api` if it's running.

Match an endpoint by its site action (`getData/getX`), by `"METHOD /path"` (e.g. `"GET /api/v1/tasks"`), or by its tool name.

| Field | What it does |
|---|---|
| `name` | Tool name |
| `title` | Title shown in tool lists (default: the name in words plus the action, e.g. "List tasks (read)") |
| `description` | What the agent is told about the tool |
| `required` | Fields a call must have. They are marked in the Inspector and refused when missing |
| `fields` | Help text per field |
| `defaults` | Values used when none are given, e.g. your own `user_id` |
| `prefillFrom` | For updates: `{"endpoint": "getData/getTask", "idField": "task_id"}` loads the current record first, so changing one field keeps the others |
| `action` | Correct what it does: `read`, `create`, `update`, `delete` or `action` |
| `readOnly` | `true` if it only reads, `false` if it changes data |
| `hidden` | `true` removes it completely |
| `bodyExample` | A working example request |

`"instructions"` at the top is added to what every agent is told about the server. `overrides.json` is **never overwritten** when you generate again.

---

## Keeping it working

- **Logins renew themselves.**
  - **Tokens** are renewed before they expire and saved in `.auth/`.
  - **Whole sessions:** with `--save-credentials`, the server logs in again by itself when the session ends, using `SITE_USERNAME` and `SITE_PASSWORD` from `mcp-config.json`.
- **The site changed, or you want new screens:** run the step 2 command again. Your `overrides.json` and `captures/` are kept. Then restart the agent.
- **You changed your password on the site:** update `SITE_PASSWORD` in `output/abcd-com/mcp-config.json` (see [Where to put your password](#where-to-put-your-password)), then restart the agent. Or run step 2 again.
- **Moving to another computer:** copy the project folder, run `npm install` inside it, and update the path in your agent's config.

### Settings

Set these in the `env` block of `mcp-config.json` (or your agent's config):

| Setting | Effect |
|---|---|
| `"SITE_USERNAME"`, `"SITE_PASSWORD"` | Your login, used to log in again when the session ends |
| `"SITE_READONLY": "true"` | Hide every tool that changes data: the agent can only read |
| `"SITE_UNTESTED_WRITES": "true"` | Also offer write actions found only in the site's JavaScript (never seen running) |
| `"SITE_TOOL_MODE": "each"` / `"compact"` | One tool per endpoint, or only the three search/describe/call tools (default: a mix) |
| `"SITE_MAX_RESPONSE_CHARS": "40000"` | Cut answers longer than this, so the agent isn't flooded |
| `"SITE_DECODE": "false"` | Return answers exactly as the site sends them, instead of decoded into plain data |
| `"SITE_EXPLAIN": "false"` | Leave out the lines before each answer that say what it holds (how many records, which fields, whether there are more pages, what codes mean) |

---

## Your login and sharing a project

A project is **personal**: it works as **you**. Your login and some data from the site are stored in it:

| Where | What |
|---|---|
| `mcp-config.json`, `vscode-mcp.json` | your username, **password**, token and cookies (in the `env` block) |
| `.auth/` | your saved session |
| `captures/` | your recorded actions |
| `endpoints.json`, `ENDPOINTS.md` | sample answers from the site (your data, maybe colleagues' emails and IDs) |
| `overrides.json` | your own values, such as your user ID |
| `TEST-REPORT.md`, `PARAMETERS.md` | parts of answers from the site |

`.gitignore` keeps the private files out of git.

**To give a project to someone else**, don't send the folder. Run this inside it:

```bash
npm run share
```

It makes a clean copy next to the project, called `abcd-com-share`:

- **Configs:** your login becomes `<your username>` / `<your password>`, and the token and cookies are removed.
- **Left out:** `.auth/`, `captures/`, test reports and sample answers.
- **Every other file:** your password, token, cookies and username are replaced with `<redacted>`.
- **What to check:** it lists what may still be yours, e.g. `overrides.json → defaults.user_id = "1042"`. Change or remove those.

The other person:

1. Runs `npm install`, then `npx playwright install chromium` (once).
2. Opens `mcp-config.json` and replaces the placeholders with their own login:
   ```json
   "SITE_USERNAME": "<your username>",   →   "SITE_USERNAME": "colleague@abcd.com",
   "SITE_PASSWORD": "<your password>"    →   "SITE_PASSWORD": "their-password"
   ```
3. Runs `npm run api`.

The server logs in by itself on the first call. While the placeholders are still there, it says so: "SITE_PASSWORD is still a placeholder".

---

## Troubleshooting

| Problem | What to do |
|---|---|
| `Login failed` / `No login form found` | Add `--headed` to watch. If the site uses SSO, MFA or a captcha, use `--manual-login` and log in yourself. If the form isn't recognised, give `--user-selector`, `--pass-selector` and `--submit-selector` |
| Login fails, but the password is right | Put it in single quotes (`'MyP@ss#123'`): without quotes, the terminal changes characters like `#`, `$` and `!` |
| Very few endpoints found | Add `--max-pages 60` or `--start /some/page`, or record with `--record` and click through the site. `--debug` writes every request it saw to `requests.log` |
| "Check" line shows ✗ | Run `npm install` in the project folder, then `npm test -- --verbose` to see the server's messages |
| `401` / "Not logged in" | The login expired. Check `SITE_USERNAME` and `SITE_PASSWORD` in `mcp-config.json`, or run step 2 again with `--save-credentials` |
| "SITE_PASSWORD is still a placeholder" | Put your real password into `mcp-config.json` (see [Where to put your password](#where-to-put-your-password)) |
| An agent or the Inspector can't connect | Run `npm run check` in the project folder. If it shows ✓, the server is fine: the problem is in the agent's settings (path to `server.js`, forward slashes) or in the Inspector page (see the next rows). If it shows ✗, it tells you what's wrong |
| Agent doesn't show the tools | Check that the path to `server.js` is right (forward slashes) and that `npm install` ran in the project folder. Restart the agent |
| Agent picks the wrong tool, or can't find one | Give the tool a clear name and description in `overrides.json` (step 7) |
| A tool returns HTTP 500 or empty data | Usually a missing or wrong value. Compare with the example in Swagger and in `PARAMETERS.md` |
| "Missing required argument(s): …" | Fill in the fields it names |
| MCP Inspector stays on "Connecting…" | Wait. Sometimes it takes **10–15 minutes** to connect. Don't click Connect again or restart: that starts the wait over. If it still isn't connected after about 15 minutes, follow the next row |
| MCP Inspector: "Connection timed out after 30000 ms" | **1.** Stop it (Ctrl+C), close the old tab, run `npm run inspector` again and open the **new** link in a **private/incognito window**: an old tab can't reconnect, and the page may remember settings from another project. Check that Arguments shows this project's `server.js`. **2.** Command must be `node`, arguments `server.js`; if you type a full path, use forward slashes (the Inspector drops backslashes). **3.** Don't add environment variables or use `--config`. **4.** Still slow? Raise the request timeout in the Inspector's settings (⚙), e.g. to `60000` |
| Swagger page: "Port 3333 is in use" | `$env:PORT=3334; npm run api` (PowerShell) or `PORT=3334 npm run api` (bash) |

---

## All generator options

Run `node bin/site2mcp.js --help` for this list.

| Option | Meaning |
|---|---|
| `--url <url>` | Site to analyse (required) |
| `--username <user>` | Login name or email |
| `--password <pass>` | Password. Safer: type it when asked, or set `SITE_PASSWORD` (see [Where to put your password](#where-to-put-your-password)) |
| `--save-credentials` | Store the login in `mcp-config.json` so the server can log in again by itself |
| `--login-url <url>` | Login page, if the start page has no login form |
| `--user-selector`, `--pass-selector`, `--submit-selector` | CSS selectors of the login fields, if they aren't found automatically |
| `--manual-login` | Open a browser and log in yourself (SSO, MFA, captcha) |
| `--token <token>` | Use an API token instead of logging in |
| `--token-header <name>`, `--token-scheme <scheme>` | Header and prefix for `--token` (default `Authorization: Bearer`) |
| `--max-pages <n>` | Pages to open after login (default 30; 0 = none) |
| `--start <path>` | Extra page to start from (repeatable), e.g. `/projects` |
| `--exclude <regex>` | Don't open pages matching this |
| `--record` | Keep a browser open so you can do actions yourself (they really happen) |
| `--har <file>` | Import a HAR file exported from DevTools → Network (repeatable) |
| `--openapi <url or file>` | Use this OpenAPI/Swagger description (otherwise common locations are tried) |
| `--no-openapi` | Don't look for an OpenAPI description |
| `--include-host <host>` | Also record calls to this host (repeatable), e.g. `api.abcd.com` |
| `--headed` | Show the browser |
| `--insecure` | Ignore TLS certificate errors |
| `--name <name>` | Project name (default: from the site's address, e.g. `abcd-com`) |
| `--out <dir>` | Output folder (default `./output/<name>`) |
| `--no-install` | Don't run `npm install` in the new project |
| `--no-bundle` | Don't read the site's JavaScript |
| `--no-probe` | Don't call list endpoints to find real example IDs |
| `--debug` | Write every recorded request to `requests.log` |
