# Phase E — the web interface (browser and desktop)

Asked by the user on 2026-12-12: keep the command line, and add an
interface in the browser that can also be installed as a desktop app,
like n8n: install the package with npm, open it in a browser, and work
with the subscriptions of the agents on the user's own computer.

Status: **E1 done** (2026-12-12); E2–E7 to build.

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

- React with Vite, in `web/`, built into `dist/web` and served by the
  same server.
- **Views:** the conversation; runs (plan, tasks, attempts, review,
  pause, resume, cancel); approvals; providers and plan usage; memory and
  the palace.
- Accessible (keyboard, labels, contrast), light and dark.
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
| E2    | The API over the services                 | Every endpoint tested against the fake model and a real git repository: a chat turn streams text and tool calls; an approval waits and is answered; a run is started, paused, resumed and cancelled; the permission engine decides as in the CLI |
| E3    | The interface: conversation and approvals | Browser tests (Playwright) with the fake model: a turn with a tool call and an approval, cancel, reload keeps the conversation; keyboard only works; no errors in the console                                                                    |
| E4    | The interface: runs, providers, memory    | Browser tests: a run's tasks change live; pause and cancel from the page; providers and usage shown as `/usage` shows them; the palace's rooms and a memory read                                                                                 |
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
