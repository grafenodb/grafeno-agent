# Phase E — the web interface (browser and desktop)

Asked by the user on 2026-12-12: keep the command line, and add an
interface in the browser that can also be installed as a desktop app,
like n8n: install the package with npm, open it in a browser, and work
with the subscriptions of the agents on the user's own computer.

Status: **E1–E4 done** (2026-12-12); E5–E7 to build.

## What it is

```powershell
npm install -g @grafenodb/agent-cli
grafeno-agent web
```

`grafeno-agent web` starts a server on the user's computer and opens the
interface in the browser. From Edge or Chrome it can be installed as an app
(a PWA): its own window, an icon in the Start menu and the taskbar. One
interface, two ways to use it. The command line and the terminal interface
stay as they are, and can be used at the same time.

The server runs on the user's machine and starts the user's own programs
(`claude`, `codex`, `grok`…), each signed in its own way, as the command
line does today. The browser only shows what happens and asks the user.
No token is read, copied or reused, and nothing is sent anywhere but the
providers those programs already talk to.

## Why this shape

- **Windows Smart App Control.** It blocks downloaded executables that are
  not signed (the Grafeno binaries were blocked on the user's PC; see
  GRAFENO_FIX #9). The agent itself runs on `node.exe`, which is signed,
  and the installed app is the browser's, which is signed too. The npm
  package carries JavaScript and the built interface, no new executable,
  so there is nothing to sign and nothing for the system to block.
  A self-signed certificate would not help.
- **One core.** As with the terminal interface (`docs/tui.md`), the web
  interface shows and asks; it does not decide. Sessions, memory,
  providers, permissions and orchestration are reached only through the
  services the agent already has (`src/app`, `src/orchestrator`).
- **Not a hosted service.** n8n can be exposed and shared. This must not
  be. A personal Claude, ChatGPT or Grok plan used by other people over
  the network goes against those plans' terms, and against the user's
  rule not to get around the providers' conditions. The agent writes files
  and runs commands: exposing it would give remote control of the
  computer.

## Design

### The server

- `grafeno-agent web [--port N] [--no-open]`. It listens on `127.0.0.1`
  only; there is no setting that makes it listen elsewhere in this phase.
- **A fixed port, `7820` by default** (`AGENT_WEB_PORT`, `--port`). A PWA
  belongs to its origin, port included: a random port would orphan the
  installed app at every start. If the port is taken by something that is
  not the agent, it says so and stops; it never takes another port
  silently.
- **Pairing, then a device cookie.** Each start prints and opens a link
  with a one-time code (`http://127.0.0.1:7820/#pair=<code>`, in the
  fragment, so it is never sent in a request line or logged). The page
  trades the code for an `HttpOnly`, `SameSite=Strict` cookie. The server
  keeps only a hash of each device's secret in the data folder;
  `grafeno-agent web devices` lists them and `--forget` revokes one.
  An installed app opened later is still paired.
- **Every request is checked:** the `Host` header must be
  `127.0.0.1:<port>` or `localhost:<port>` (against DNS rebinding), a
  request that changes anything must come from the same `Origin`, there
  are no CORS headers, and there is no cookie, no answer.
- **Live updates** over Server-Sent Events: a chat turn's text and tool
  calls, approvals waiting, a run's tasks and attempts.

### The API

Over the existing services only, with the same decisions as the command
line:

- **Read:** the project, providers with their status and usage, models
  and efforts, sessions, runs and each run's report, memory and the palace.
- **Act:** send a chat message and stream its turn, cancel it; answer an
  approval; start, pause, resume, cancel and replan a run; switch a
  provider on or off; choose a model and effort.
- What is never allowed stays never allowed. An approval answered in the
  browser goes through the same permission engine as one answered in the
  terminal.

### The interface

- React with Vite, in `ui/`, built into `dist/ui` and served by the
  same server (`dist/web` is the server's own compiled code).
- **Views:** the conversation; runs (plan, tasks, attempts, review,
  pause, resume, cancel); approvals; providers and plan usage; memory and
  the palace.
- Accessible (keyboard, labels, contrast); one dark theme (since the
  Grafeno look, below).
- The PWA: a manifest, icons, and a service worker that caches only the
  interface's own files, never an API response. Opened while the server
  is down, it shows how to start it (`grafeno-agent web`); a browser
  cannot start programs.

### Starting it

- By hand: `grafeno-agent web`.
- Optional, only when asked: `grafeno-agent web --at-login` adds a
  Startup shortcut that runs `node` with the agent (signed programs only),
  and `--at-login off` removes it.

### Grafeno

The npm package cannot carry Grafeno's binary without the same block on
Windows. The web interface uses a Grafeno already running (its Windows
setup, the container image, or a server elsewhere). If none answers, it
says so and shows the ways to start one; it never downloads and runs an
unsigned program without saying so first.

## Stages and acceptance

Each stage ends with `npm run ci` green and its own checks; the next one
starts only when the user says so.

| Stage | What                                      | Accepted when                                                                                                                                                                                                                                    |
| ----- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| E1    | The local server: listen, pair, check     | Tests show it listens on 127.0.0.1 only; refuses a request without the cookie, with a foreign `Host` or `Origin`, or with a used or wrong pairing code; keeps only hashes; a revoked device is refused; a taken port is reported, not replaced   |
| E2    | The API over the services (done)          | Every endpoint tested against the fake model and a real git repository: a chat turn streams text and tool calls; an approval waits and is answered; a run is started, paused, resumed and cancelled; the permission engine decides as in the CLI |
| E3    | Interface: conversation, approvals (done) | Browser tests (Playwright) with the fake model: a turn with a tool call and an approval, cancel, reload keeps the conversation; keyboard only works; no errors in the console                                                                    |
| E4    | Runs, providers, memory (done)            | Browser tests: a run's tasks change live; pause and cancel from the page; providers and usage shown as `/usage` shows them; the palace's rooms and a memory read                                                                                 |
| E5    | Desktop: the PWA                          | The manifest is valid and the app installs in Edge; it opens in its own window, still paired; with the server down it says how to start it. Checked by hand on the user's PC with Smart App Control on: nothing is blocked                       |
| E6    | Together with the command line            | A run started from the CLI in the background is followed and cancelled from the browser, and the other way round; the TUI and the browser at once on one project do not get in each other's way                                                  |
| E7    | Install and documentation                 | `npm pack`, installed into a temporary prefix: `grafeno-agent web` works from the README alone; Grafeno missing is explained; the package carries no executable                                                                                  |

## Progress

- **E1, the local server (done, 2026-12-12).** `src/web/server.ts`,
  `src/web/devices.ts`, `src/web/page.ts`, `src/app/web-command.ts`; no new
  dependency (`node:http`, `node:crypto`).
  - `grafeno-agent web [--port N] [--no-open]`, `web devices`,
    `web devices --forget <id>`. Port 7820, `AGENT_WEB_PORT`; 0 and
    non-ports are refused, so an installed app keeps its address.
  - The pairing code lives hashed in `<data>/web/devices.json`, not in the
    server's memory: a second `grafeno-agent web`, finding the server
    running, writes a new code and opens its link, without a restart.
    Codes last 15 minutes, work once, and ten wrong codes retire one.
  - Each answer carries a strict Content-Security-Policy (no inline
    script or style), `nosniff`, `no-referrer`, `DENY` framing and
    `no-store`; `/api/health` says only that it is this agent, so a second
    start knows its own server from another program on the port.
  - Tests: `test/web/server.test.ts`, 14, one or more per acceptance
    point. Each guard was mutation-checked: dropping the Host check, the
    Origin check, the loopback binding, the secret check, the single use,
    the expiry, the failure limit, or the cookie's flags fails a test.
  - Checked by hand in a real browser (Chromium, the app's browser pane)
    against the built server: unpaired, then paired by the link in the same
    tab, the code gone from the address bar, the cookie invisible to
    scripts, still paired after a reload, the used code refused, a second
    start issuing a link, and unpaired at once by `--forget`. `netstat`
    shows only `127.0.0.1:7820` listening.
  - **Found by the hand check:** a link opened in a tab already on the
    page changes only the fragment, so the page does not load again and
    did not pair. The page now pairs on `hashchange` too.
  - **A limit, written down:** browsers do not scope cookies by port, so
    the cookie is also sent to other servers on `127.0.0.1`. It is named
    by port and holds only the device's secret; a program of the user's
    able to receive it could already read the data folder. A `Secure`,
    `__Host-` cookie needs HTTPS, which is not in this phase.

- **E2, the API over the services (done, 2026-12-12).** `src/web/api.ts`
  (`WebApi`), wired by `src/app/web-services.ts` to the same session the
  terminal starts and to runs made as `grafeno-agent run` makes them; the
  pause and cancel of a run not run here share `src/orchestrator/control.ts`
  with the command line. Every endpoint needs the paired cookie, and every
  change the server's own origin (E1).
  - **Events:** `GET /api/events` streams Server-Sent Events, each with an
    id. A browser that reconnects sends `Last-Event-ID` and gets what it
    missed (the last 500 kept).
  - **Chat:** `GET /api/state` (the project, provider, model, effort,
    permission mode, the conversation, what waits); `POST /api/chat`
    `{text}` streams `turn_started`, `memory`, `text`, `tool_call`,
    `tool_result`, `turn_ended` or `turn_failed`; one message at a time
    (409); `POST /api/chat/cancel`. Conversations: `GET /api/sessions`,
    `POST /api/sessions/new`, `POST /api/sessions/<id>/resume`.
    `POST /api/model` `{model?, effort?}`; `POST /api/permissions`
    `{mode: ask|auto|skip|null, subagents?}`, for this session only, as
    `/permissions` sets it.
  - **Approvals:** the session's permission engine decides first, as in
    the terminal; only what it would ask reaches the browser, as an
    `approval` event with the tool, the call, the tool's own description
    (a write's content) and why. `GET /api/approvals`,
    `POST /api/approvals/<id>` `{allow}`, answered once. A cancelled turn
    answers no to what it waited on. A run's questions (its policy) come
    the same way.
  - **Projects:** `POST /api/projects/new` `{name?, path?, folders?, leftovers?}`:
    when a project removed before (not deleted) left conversations or runs
    under that name or folder, it answers `{project: null, leftovers}` and
    makes nothing until it is sent again with `leftovers: "keep"` or
    `"clear"` (its memory, conversations and runs dropped first).
    `POST /api/projects/remove` `{path, conversations?}`: with
    `conversations: true` the project is deleted for good, its memory too.
    `POST /api/projects/folders` `{path, folders}` sets its other folders.
  - **Usage:** `GET /api/usage?days=N` (1 to 90, default 7) adds up the
    usage ledger: `total`, `byModel`, `byProject`, `byProvider`,
    `bySource` and `byDay`, each with turns, tokens (`input`, `output`,
    `cacheRead`, `cacheWrite`), `cost` in US dollars and `unreported`
    turns (agents that give no token counts).
  - **Scheduled tasks:** `GET /api/schedules` (each with its `next` run
    and how the `last` went), `POST /api/schedules`
    `{name, prompt, when, project?, provider?, changes?}` (`when`: five
    cron fields or `@hourly`, `@daily`, `@weekly`), `POST
/api/schedules/<id>` to change one (`enabled`, …), `.../run` to run it
    now, `.../delete`. They run while the server is up, one at a time, as
    `schedule_started` and `schedule_ended` events; a missed run runs once
    at the next start. A task runs in a session of its own, with no one
    to approve: what would be asked is refused unless `changes` is true.
    `GET /api/schedules/system` says whether the system's scheduler runs
    them with the server off (null where it cannot be set from here);
    `POST /api/schedules/system {installed}` registers or removes the
    Windows Task Scheduler task "Grafeno Agent\Scheduled tasks". From the
    command line: `grafeno-agent schedules [run-due | install [--every N] |
uninstall | status]`.
  - **Commands as they run:** a command's output comes as `tool_output`
    events a few times a second (with the agent's secrets kept out, even
    one split between two chunks). They are not kept for a browser that
    comes back. While someone watches, the command's standard input stays
    open (`tool_input` `{open}`): `POST /api/input/<call>` `{text}` writes
    a line, `{end: true}` closes it. The model is told only that the user
    wrote to it, never what. The page can hide what is typed (a
    passphrase). With node-pty (an optional dependency) and no sandbox, a
    watched command runs in a pseudo-terminal, so programs that ask only a
    terminal (bash's `read -p`, installers) show their question; its
    escapes are taken out, and what is typed reaches the model only where
    the command echoes it. `AGENT_PTY=off` keeps plain pipes.
  - **Runs:** `GET /api/runs`, `GET /api/runs/<id>` (tasks and the report
    the command line prints); `POST /api/runs/plan` `{request, settings?}`
    returns the plan and nothing runs; `POST /api/runs/plan/<plan>/start`
    starts it here, its tasks and state as `task`, `run`, `run_ended`
    events. `pause`, `cancel`, `resume`, `replan` (then
    `POST /api/runs/replan/<id>/apply`) and
    `tasks/<task>/decide` `{verdict, note?}` under `/api/runs/<id>/`. One
    run at a time in this server; a run another process runs is asked
    through the store, as `grafeno-agent pause` does. Settings from the
    browser are checked (`mode`, `workers` 1–8, `review`, `leader`).
  - **Providers and memory:** `GET /api/providers`,
    `POST /api/providers/<id>` `{enabled}` (the same switches as
    `grafeno-agent providers enable|disable`); `GET /api/memory/palace`,
    `GET /api/memory/recall?q=`.
  - Stopping the server cancels a chat turn and pauses a run (`resume`
    goes on), and answers no to what waits.
  - Tests: `test/web/api.test.ts`, 12, over real HTTP, against the fake
    model and a real git repository: pairing and origin; a turn streaming
    a tool call and its result, and a reload getting the conversation and
    the missed events; an approval held until answered, yes and no; the
    permission engine (skip runs, auto runs what stays in the project,
    leaving it is never allowed and nobody is asked); cancel, also while a
    question waits; bad bodies; conversations; providers and memory; a run
    planned, started and completed live; paused, resumed and completed,
    and another cancelled; a person's decision. Mutation-checked: allowing
    every call, a cancel leaving its question, two turns or two runs at
    once, any leader setting, and no pairing check each fail a test.
  - Checked for real: the built server, with Codex and the Grafeno
    container, paired by `curl`. A message streamed its text; with the
    session's mode set to ask, Codex's `write_file` waited as an approval,
    was refused from the API, and the file was not written. The user's
    agent-wide mode is `skip` (their setting), and the API showed it so.

- **E3, the interface: conversation and approvals (done, 2026-12-12).**
  `ui/` (React 19 and Vite 8, built by `npm run build` into `dist/ui`);
  the server serves its files when they are there (only that folder,
  only its kinds of file, hashed assets cached), else E1's pairing page.
  No inline script or style: the same Content-Security-Policy holds.
  - The page pairs from the link, then shows the conversation from
    `/api/state` and follows `/api/events` from its last event. Text,
    tool calls (opened for their result) and notices; a question as a card
    with what the call does (a write's content), why it is asked, and Deny
    and Allow; the session's permission mode; a new conversation.
  - **Keyboard:** the message box has the focus; Enter sends, Shift+Enter
    is a new line, Escape stops a turn. A question takes the focus on its
    heading (a stray Enter does not answer it); Tab reaches Deny, then
    Allow; answered, the focus goes back to the message box. Live regions
    say what happens. (Light and dark followed the system until the
    Grafeno look made it dark only.)
  - The pure part (`ui/src/conversation.ts`: the view from the state and
    the events) has its own tests, `test/web/conversation.test.ts` (5).
  - Browser tests, `test/web/ui.test.ts` (6): `playwright-core` drives the
    browser already installed (Edge, else Chrome, or
    `AGENT_TEST_BROWSER`); none is downloaded, and without one they are
    skipped. A turn with a tool call and an approval from the keyboard
    alone; a denied call; Stop and Escape; a reload keeping the
    conversation and a waiting question; the permission mode; an unpaired
    browser and a used link. Each test fails on any console error.
    Mutation-checked: the pairing race below, no focus on the question,
    no Escape and no initial focus each fail a test; applying a replayed
    event twice fails the unit tests.
  - **Found by the tests:** React starts the page twice in development
    mode, and the second start asked for the state before the first had
    paired, so the page said "not paired" for a moment. The pairing is now
    shared. The page had no icon either (a 404).
  - **Found by the real check** (the built server, Codex, the browser
    pane): the saved conversation put a tool call before the text written
    before it, because the session kept a reply's text whole at the end of
    the turn. It now keeps each part in order (`src/app/session.ts`), which
    the terminal's resume gets too. A reply that starts with blank lines
    no longer shows a gap.
  - Not yet: Markdown in replies, the list of past conversations (the API
    has it).
- **E4, the interface: runs, providers and memory (done, 2026-12-12).**
  A bar of four views: Conversation, Runs, Providers, Memory. A question
  from a tool call still shows from any view.
  - **Runs** (`ui/src/Runs.tsx`): the project's runs; a new run is planned
    first (the plan shown as a table: task, kind, model, what it waits
    for) and only starts when asked. A run's tasks change live: any run or
    task event reads it again. Pause while a process runs it, Resume,
    Cancel, Replan what failed (shown, then applied), the report. A task
    held in review shows why, takes a note, and is approved and merged,
    sent back or failed, as `grafeno-agent decide` does. A run's detail now
    says whether it is live. While a run is going on, Start waits and says
    why: a run reads "completed" a moment before the server has delivered
    it and let it go (found by the tests as a 409).
  - **Providers** (`ui/src/Providers.tsx`): each provider's switch, whether
    it is ready, and its plan's windows as the provider reports them, as
    `/usage` shows them (a bar per window, its percent and when it starts
    again); what this session used (turns, tokens, context). The API asks
    a provider for its usage only when it is switched on and signed in.
    The ready ones come first; the rest are folded under "Not ready here",
    each saying what it needs.
  - **Memory** (`ui/src/Memory.tsx`): Grafeno is more than its palace, so
    the view uses its newer reading tools too. The palace's rooms; a room
    with what is known there and what is not (`palace_reflect`: counts by
    evidence, conflicts, gaps, out of date, what to check next), the rooms
    its memories were used with (`palace_associate`, from engrams), and
    what the agent reads when it enters (`palace_enter`). A search
    (`recall`); a memory with its facts (each one opens the other memory),
    how it changed (`timeline`) and its engrams. Health: size, likely
    duplicates, weak memories, groups to consolidate, engrams that faded,
    contradictions (`maintain`, `contradictions`). **It only reads:** each
    route names its one tool, and no route reaches a tool by name
    (`test/web/api.test.ts` checks it, mutation-checked). Merging,
    consolidating and forgetting stay with the agent and `/memory`.
  - Browser tests, `test/web/ui.test.ts` (11 in all, 5 new): a run planned
    and started from the page whose tasks change live until it completes;
    pause, resume and cancel from the page; a task in review sent back with
    a note; providers and usage, and switching one off; the palace, a
    room's reflection, the health and a memory with its history.
  - **Real check** (the built server on 7820, Codex and Grok, the Grafeno
    container): the long csvkit run with its ten tasks and their models;
    Codex's plan windows as `/usage` gives them; the csvkit room's
    reflection, health, a search and a checkpoint with its facts and
    history. Found: a long request filled the run list (now three lines),
    the header squeezed the project and model into a column, and twenty
    providers that cannot work here hid the two that can.
  - **The layout, after E4 (asked by the user, 2026-12-12):** the page
    follows a desktop agent app's arrangement, with what Grafeno Agent
    has: a sidebar (New conversation, Search, Runs, Providers, Memory, and
    the project's conversations, taken up with a click, searched by
    title); the conversation in a centered column (your messages as
    bubbles, replies as Markdown, a turn's actions folded as "Ran N
    actions"); a rounded composer with the provider, model, effort and
    permission mode under it; and a side panel: Environment (this
    computer, the project and its folder, the git branch, Memory), Context
    (tokens and turns, read again after each turn; a percent when the
    provider says its window) and Changes (the working tree against HEAD,
    and new files, from `GET /api/changes`, which only reads). Both side
    columns can be hidden. No account: it runs on this computer.
  - **Markdown** (`ui/src/markdown.tsx`): paragraphs, headings, lists,
    quotes, fenced code, inline code, bold, italics and links, built as
    React elements and never as HTML, so a reply cannot put markup or
    script in the page; only http and https links open
    (`test/web/markdown.test.ts`).
  - New in the API: the state's `path` and `branch`; `GET /api/models`;
    `GET /api/changes`. Tests: 13 browser tests, 14 API tests;
    mutation-checked (links, folding, the context's refresh, taking up a
    conversation, untracked files).
  - **The Grafeno look, projects, Auto and a provider per conversation
    (2026-12-12).** One dark theme with Grafeno's mark and a monospace
    face. The sidebar lists the registered projects (open one, add one,
    take one off the list, a new conversation in it) and each
    conversation's actions (open, delete, after asking); its menus are
    real menus (the keyboard goes in, arrows move, Escape gives the focus
    back). A new conversation asks which connected provider answers it,
    and the conversation keeps it: taken up later, it goes on with it, or,
    when that provider was switched off since, with the one in use, and the
    sidebar says so. The panel gains a Git section (the repository's root
    and branch, read again on demand). Providers can be searched, Auto
    switched on and off, each provider put in or out of Auto, and the
    models Auto may use chosen; "Use for chat" also makes it the agent's
    provider, as `/connect` does. API: `GET /api/projects`, `POST
/api/projects/new|select|remove`, `GET|POST /api/mode`, `GET
/api/providers/:id/models`, `POST /api/sessions/:id/delete`, and a
    provider in `POST /api/sessions/new` and `POST /api/model`.
  - **Barriers found by review.** Auto's choices are written to the
    settings file, one `NAME=value` a line: a model named with a line
    break set any other setting (`AGENT_PERMISSIONS=skip` among them).
    The API now takes only provider ids it knows and model ids without
    spaces, line breaks, `,` or `;`, and `updateSettings` refuses a value
    with a line break, or a name that is not one, whoever calls it. A new
    project's folder must be on this computer: network shares and device
    paths (`\\server\share`, `//server`, `\\?\`) are refused. Each is
    tested and mutation-checked.
  - **Leader, team and Orchestrator mode (2026-12-12).** New run chooses
    the leader (any switched-on provider, or none) and the team (each
    provider with any of its models or only some), and saves them as the
    default (`GET|POST /api/team`, the same `AGENT_LEADER` and
    `AGENT_TEAM` as `/leader` and `/team`). The composer has Chat and
    Orchestrator: a message to the orchestrator opens Runs with its plan,
    made with the saved leader and team, waiting for approval. Parity
    with the terminal: a run's light mode and limits (tokens, minutes of
    work, failed attempts), Checkpoint and Fresh in the side panel (`POST
/api/chat/checkpoint|fresh`), and the upkeep report in Memory (`GET
/api/memory/upkeep`, which changes nothing). Still only in the
    terminal: the sandbox, unattended mode, sub-agent, skill, MCP and
    plugin management, and the notices log.
  - Memories, home and conversations outside projects. Memory lists the
    projects' memories and the one shared by the conversations outside
    projects (no label of its own, "No project"); opening one reads its
    graph (`GET /api/memory/graph?project=<folder or empty>`: nodes,
    facts and hyperedges, up to 4000, 12000 and 3000) and draws it on the
    GPU (WebGL2, in Grafeno Studio's look: hexagonal cells, diamonds for hyperedges, rings for engrams); ForceAtlas2 runs in a worker of the page's own
    origin, since the page's policy allows no `blob:` workers. A memory
    chosen asks for its engrams (`GET /api/memory/engrams`). Conversations
    without a project live in `<settings folder>/conversations` (state
    `home`, `inProject`; `POST /api/projects/select {"path": null}`;
    `GET /api/sessions?project=` lists another project's). The composer's
    agent picker changes a started conversation's agent
    (`POST /api/model {"provider", "conversation": true}`), leaving the
    default alone. Claude Code streams its text (`--include-partial-
messages`); other agents' whole messages are revealed progressively.
    Files attached to a message: `POST /api/attachments?name=` with the
    bytes (same-origin, 25 MB), then `POST /api/chat {"text", "files":
[names]}`; `GET /api/attachments/:conversation/:name` serves one back
    (images inline). `POST /api/sessions/:id/delete` deletes the open one
    too (a new one opens) or another project's (`{"project": folder}`).
    Extensions: `GET /api/extensions`, `POST /api/extensions/skills|mcp|
plugins {action, …}`, each run as the command line's own command.
    Where the agent keeps its files: `GET /api/storage`,
    `POST /api/storage/open {"id"}` (only a place it lists).
    Providers are listed at once and checked one by one
    (`GET /api/providers/:id/status`), each failure named. The logo opens
    a home page.
  - Not used yet: Grafeno's collaboration tools (tasks under leases,
    goals, `events_sync`). The orchestrator keeps its own store; whether
    workers should claim their tasks in Grafeno is a separate decision.

## Not in this phase

- Listening on anything but `127.0.0.1`, several users, a hosted version.
  If the user later wants to reach it from another device of theirs, that
  is a decision of its own: opt-in, with authentication, never the default.
- A native shell (Electron, Tauri) or a tray icon. Only if really needed,
  and then signed (Microsoft Trusted Signing, if it covers the user) or
  through the Microsoft Store, which signs the package itself.
- Publishing to npm: the user decides when.

## Open decisions for the user

- The default port (7820 here).
- Whether the optional start at login (`--at-login`) is wanted at all.
