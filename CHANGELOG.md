# Changelog

## Unreleased

- **The agent tests web pages in a browser on your screen.** A tool group
  (`browser`, loaded on demand) opens your Edge or Chrome where you see it:
  the model reads the page as its accessibility tree, clicks, types and
  presses keys on what it names (each shown with a red pointer), measures
  elements and their styles, takes screenshots and resizes the page for
  design checks, and hears the errors the page logs. Pages on this computer
  are free; another site asks you first.
- **More from a fuller run of that test (Grok):** the Context panel speaks
  of the open conversation only (a new or deleted one no longer shows the
  last one's turns and context); a project's folder breaks over lines after
  a separator, not inside a name; Grok's messages around a step of its own
  are separate paragraphs, not glued; the browser tools' pointer fades and
  stays out of their screenshots, and a request the page cancels itself is
  not reported as an error.
- **Found by the agent testing its own interface:** a page opened from the
  sidebar takes the keyboard (PageDown and End scroll it, not the
  sidebar); a plugin's switch is named for the plugin and says "Connect
  first" when it cannot be turned on; the Environment panel shows the
  project's whole folder, over two lines if need be.
- **Scroll up while an answer is written.** The conversation follows a
  reply only while you are at its end: the wheel, a key or the scroll bar
  leaves it where you put it, and coming back to the end follows again.
- **Memory cards of one size,** whatever the length of a project's name or
  folder (shown whole on hover).

- **Attach files to a message.** The composer takes documents, images and
  data (the clip button, a drop, or a pasted screenshot), up to 10 files
  of 25 MB. They are kept beside the conversation in the data folder,
  never in the project; the message tells the agent where they are, and
  it opens one with its own tools (an image with read_file, a PDF, Word or
  Excel file with read_document) only when it needs it. Images show as
  thumbnails in the conversation. In the terminal: `/attach <path>`.
- **New conversations show at once** as "Untitled conversation" and take their
  title from the first message.
- **Delete the open conversation.** It is gone with its attached files and
  any scheduled task's link to it; a new conversation takes its place.
  Another project's conversation can be deleted without opening it. In the
  terminal: `/delete yes`.
- **Answers appear as they are written.** The reply is revealed at about
  eight frames behind the model, with a caret; three dots show the agent
  working before its first words, instead of "The agent is answering…".
- **Extensions page** for skills (installed with the Skills CLI from a
  repository, URL or folder), connectors (MCP servers: a command or a URL,
  turned on and off or removed) and plugins (GitHub, GitLab). Each change
  runs the command line's own command; `/skills`, `/mcp` and `/plugins`
  in the terminal take the same arguments, and `grafeno-agent mcp
enable|disable <name>` is new.
- **Where the agent keeps its files**, in the right panel (each folder
  opens in the file manager), `/files` and `grafeno-agent files`:
  conversations, attached files, runs, the usage ledger and the settings.
- **Fewer tokens a turn.** Tools for a kind of work wait in groups the
  model loads with `load_tools` when a task needs them: the memory's
  palace, timeline and marking tools (about 3,600 tokens less on every
  turn of an API model), and the new `create_document`, which makes Word
  documents from Markdown and Excel workbooks from rows. Agents run by
  their own program (Claude Code, Codex, ACP) still get every tool, and
  defer what they do not need themselves.
- **The system and its shell, said.** The command tool and the
  instructions say which system it is and which shell runs commands (Git's
  bash or cmd on Windows), and the syntax to write, so a model does not
  write PowerShell for bash.

- **The week on the home page, and `grafeno-agent stats`.** Each model
  turn (chats, runs' workers, scheduled tasks) is noted in `usage.jsonl`
  with its agent, model, project and the tokens the provider reported, and
  the money when it bills per token (Claude API, OpenRouter). The home page
  shows the last 7 days: turns, tokens in and out, money billed, the models
  most used, the projects most worked, each agent's share and a bar a day;
  `grafeno-agent stats [--days N]` and `/stats` in the terminal say the
  same. Agents that report no tokens (some ACP ones) are counted as turns,
  never guessed. `AGENT_USAGE_FILE` moves the file, or `off` keeps none.
- **Providers as a list.** One row per provider, its switches on the right.
  Switching one off no longer moves it to the folded part (Refresh sorts
  them again), the folded part stays open or closed as left when a search
  is cleared, and opening one's models no longer stretches the others.
- **Pages without jumps.** Each section shows what it read last at once and
  the fresh reading replaces it, instead of an empty page filled all at
  once; the Auto mode switch and the Task Scheduler box no longer push the
  page when they arrive.
- **The same in the terminal.** The terminal interface shows a running
  command's last lines and sends what is typed to a command that reads its
  input (`/end` closes it); `/stats` and `/schedules` are there too.
  `grafeno-agent schedules add|on|off|run|delete` manage scheduled tasks
  as the Scheduled page does, `grafeno-agent projects folders <name>`
  changes a project's other folders, and `projects add|new` asks whether to
  go on with what an earlier project of the name left (`--keep`, `--fresh`).
- **Scheduled tasks with the web server off.** On Windows, a switch on the
  Scheduled page (or `grafeno-agent schedules install`) has Task Scheduler
  run `grafeno-agent schedules run-due` every 5 minutes while you are
  signed in, hidden, with no password stored; `schedules uninstall` takes
  it away. A lock beside the list keeps the web server and Task Scheduler
  from running tasks at once; each run is noted in `schedules.log`.
  Elsewhere, `schedules status` gives the crontab line to add.
- The folder picker no longer shows a slow earlier listing over the
  folder asked for after it.
- **Scheduled tasks.** A page of the web (Scheduled) keeps tasks for the
  agent to do by itself at set times: every hour, every day, Monday to
  Friday, once a week or any cron expression, in a project or outside
  any, with the chat's agent or another. The web server runs them while it
  is up, one at a time, each in a conversation of its own; one missed
  while it was off runs once when it starts again. Nobody is there to say
  yes, so what would be asked is refused unless the task may change files
  and run commands by itself. Kept in `schedules.json` beside the settings.
- **Commands in a real terminal.** A command watched from the web runs in
  a pseudo-terminal (node-pty, an optional dependency with builds for
  Windows and macOS): programs that ask only a terminal (bash's `read -p`,
  installers) show their question, colors and progress bars are cleaned
  up. In a sandbox, without node-pty, or with `AGENT_PTY=off`, commands
  keep plain pipes as before.
- The web server tries again to open its session when an earlier try
  failed (Grafeno down), instead of failing every request until restarted.
- **Projects made again, and their folders later.** Removing a project
  from the list keeps its conversations, runs and memory; deleting it for
  good (a box in the same dialog) drops them all. A project made with the
  name or folder of one removed before asks whether to go on with what it
  left or start afresh. A project's other folders can be changed after it
  was made (Folders… in its menu); the open one's tools take them at once.
- The folder picker is laid out properly (checkboxes no longer stretched),
  and a project's conversations have room between them in the sidebar.
- **Commands live in the web.** A command the agent runs shows its output
  as it comes, and while it runs the page can answer what it asks (a
  line, hidden if it is a passphrase) or close its input. What is typed
  never reaches the model. With nobody watching, commands get no input,
  as before.
- **Projects with several folders, or none.** A project may be made with
  only a name (it gets a folder of its own) or with several folders,
  typed or chosen in a folder picker; the agent's tools work in all of
  them (the others by their whole path), with the same rules on secrets
  and links. Removing the open project moves the page outside projects,
  and its conversations may go with it.
- **Memory carries from one conversation to the next, whoever answers.**
  A new conversation after work saves a checkpoint by code with how the
  last one ended, and the next starts from the resume built again: a
  second agent in the same project knows where the work stands. The
  agent uses memory without announcing it.
- The web on phones: the sidebar is a drawer; provider cards are one size
  with their switches aligned; Runs and the palace use the whole width.
- **The web's memories, drawn.** Memory lists the projects' memories and
  the one the conversations outside projects share; opening one draws it
  as Grafeno Studio does: memories as points by kind, facts as lines,
  group facts (hyperedges) as diamonds joined to their members, in Grafeno
  Studio's hexagonal cells. The GPU draws it (WebGL2) and the layout
  (ForceAtlas2) runs in a worker, so
  thousands of memories do not hang the page. A memory chosen shows its
  facts, its group facts and its engrams, which light up in the drawing.
  The palace, search and health stay there for the conversation's own
  memory (`GET /api/memory/graph`, `GET /api/memory/engrams`, read only).
- **Conversations outside projects.** A conversation started without a
  project lives in the agent's own folder and shares one memory with the
  others outside projects; the sidebar lists them one after another, and
  each project opens to its own.
- **The agent of a conversation, changed in it.** The composer's agent
  picker hands the conversation to another agent, which reads it first;
  the default agent does not change.
- **Replies as they are written.** Claude Code's answers stream as it
  writes them; an agent that sends whole messages shows them a little at
  a time.
- **A home page.** The logo opens the agent's home: its agents and their
  state, the latest conversations and runs, and the memories.
- **Providers do not keep the page waiting.** They are listed at once and
  checked each on its own; one that cannot answer says why: not
  installed, signed out, no subscription, out of quota, or no answer.
- **A run's team, apart from its leader.** `--team`, `AGENT_TEAM`, `/team`
  and the web's **Leader and team** choose which providers take the
  tasks and, for each, any of its models or only some (for example Opus
  leading and only Codex's `gpt-6-sol`, or a local Qwen, working). The
  leader may now be of a provider outside the team: it plans, decides and
  audits, and takes no task.
- **The web's Orchestrator mode.** The composer sends to the chat or to
  the orchestrator: a message to the orchestrator is planned with the
  saved leader and team, and nothing runs until the plan is approved.
- The web gains what the terminal had: a run's limits and light mode,
  Checkpoint and Fresh in the side panel, and the memory's upkeep report.
- **The web interface's Grafeno look, projects and Auto.** One dark theme
  with Grafeno's mark; projects in the sidebar (open, add, take off the
  list, a conversation in one); a provider chosen for each new
  conversation and kept with it; a Git section in the panel; providers
  searched, Auto switched on and off, and the providers and models Auto
  may use chosen from the page.
- A settings value can no longer hold a line break: a model name chosen
  for Auto could otherwise have set any other setting. The web API also
  takes only known provider ids and plain model ids, and creates a
  project only in a folder on this computer.
- **The web interface's new layout.** A sidebar with the views and the
  project's conversations (taken up with a click, searched by title); the
  conversation in a centered column, with replies shown as Markdown and a
  turn's actions folded; a composer with the model, effort and
  permissions under it; and a side panel with the environment (project,
  folder, git branch), the context used and what the work changed in the
  project.
- **The web interface: runs, providers and memory** (phase E4). Runs are
  planned, started and followed live from the page; paused, resumed,
  cancelled and replanned; a task held in review is approved, sent back
  or failed with a note. Providers are switched on and off, and each
  one's plan usage shows as `/usage` shows it, with this session's tokens.
  Memory shows the palace's rooms, what is known in a room and what is
  not, the rooms used with it, a search, a memory's facts, history and
  engrams, and the memory's health; it only reads.
- **The web interface: conversation and approvals** (phase E3): `grafeno-agent
web` now opens a page where you talk to the agent. Replies, tool calls and
  their results arrive live; a call that needs your say waits as a card
  with what it will do, and Deny and Allow; Stop or Escape ends a turn; the
  permission mode can be changed for the session. It works from the
  keyboard alone, follows the system's light or dark theme, and a reload
  keeps the conversation and any question waiting.
- A conversation is now saved in the order it was shown: the text written
  before a tool call comes before it, also when the terminal resumes it.
- **The web interface's API** (phase E2, see `docs/web.md`): `grafeno-agent
web` now serves an API over the same services as the terminal, for a
  paired browser only. A chat message streams its text, tool calls and
  results as Server-Sent Events, which a reconnecting browser gets back;
  a tool call the permission engine would ask about waits as an approval
  until answered; turns can be cancelled. Runs are planned, started,
  paused, resumed, cancelled, replanned and decided, live; providers can
  be switched on and off; memory can be read. Stopping the server cancels
  a turn and pauses a run.
- **`grafeno-agent decide`: a person decides what a run left in review.**
  Before, a task held by the leader's audit (or a reviewer) after its
  rounds left the run waiting with no way on: `resume` did not move it and
  `replan` takes only failed tasks. `decide <run>` lists what waits and
  why; `decide <run> <task> --approve` merges its work as its last attempt
  left it (only when its checks passed, never over a conflict),
  `--retry --note "…"` sends it back with the note for the worker, and
  `--fail` lets a replan take it. Each decision is recorded; then `resume`
  goes on. Found by a long real run with Codex and Grok.
- **`grafeno-agent web`, the first stage of the web interface** (phase E1,
  see `docs/web.md`): a server on `127.0.0.1` only (port 7820, or
  `AGENT_WEB_PORT`, or `--port`), which pairs a browser once through a
  one-time link and then knows it by an HttpOnly, SameSite=Strict cookie.
  It refuses requests that name another host, changes that come from
  another origin, and sends no CORS headers. `web devices` lists the
  paired browsers and `--forget` unpairs one. Only hashes are kept. The
  interface itself comes in the next stages.
- **Grok Build as a provider**: xAI's own `grok` program, over ACP
  (`grok agent stdio`), signed in with its own login. CLIs driven over ACP
  are now told, with each message, to work only through the agent's
  tools, and get the agent's instructions with the first one; without
  this, Grok answered without calling them.
- **Grafeno 0.10.1**: the included Grafeno is now 0.10.1 (it was 0.3.0),
  each build checked against the SHA-256 published with the release, and
  the client is `@grafenodb/client` 0.7.0 (it was 0.2.2). Both are
  compatible with what the agent used: the new tools' parameters and
  client fields are optional, and the HTTP API is still version 1. A
  server of 0.3 or later still works.
- **The included Grafeno updates itself**: an older release that the agent
  installed and started is replaced on the next start. The new build is
  downloaded and checked first, the old one is stopped, the database is
  copied aside once (`memory.redb.before-0.10.1`, because a newer Grafeno
  upgrades the file in place and an older one could not read it again),
  and the new one starts on the same data. A Grafeno on the port that the
  agent did not start is left alone. Before, an existing user would have
  been told the included Grafeno was "not installed yet".
- **A blocked program is explained**: when Windows will not run the
  downloaded Grafeno (Smart App Control refuses programs that are not
  signed, and Node only says `UNKNOWN`), the agent says so and how to go
  on: Grafeno's own setup, then `/palace` to connect to it.
- **Evaluations on any Grafeno release**: `GRAFENO_IMAGE` (such as
  `ghcr.io/grafenodb/grafeno:0.10.1`) runs each evaluation's Grafeno as a
  container, with its port on 127.0.0.1 only. CI evaluates against 0.10.1.

## 0.3.0 (2026-11-18)

- **Sessions in tabs**: one window holds several sessions at once, a
  General one or a project's, each in its own folder with its own model and
  memory; the ones not on screen go on working. F2 opens the home page
  (what each is doing, and a new session, General or for a project), F3
  and F4 go to the tab before and the next, a click on the bar does too;
  `/exit` closes a tab, and the program ends with the last one.
- **MODELS follows the mode**: the chosen provider's models, or in Auto
  every model of Auto's providers, each named by where it comes from
  ("Codex GPT-5.5") with a switch; the ones off are never used by runs
  (`AGENT_AUTO_MODELS`). Before a plan runs, "Switch models off first"
  opens the same switches and plans again with the rest.
- **One Connections window** for `/connect` and `/providers`: what is
  connected (or on), with its Auto and On switches, then "+ Add
  connection" (`/connect add`) and "Manage connections"; typing a name
  finds the rest. The left PROVIDERS lists every provider switched on.
- **The memory by namespace**: the Memory window opens on the agent's
  namespaces (General, and one per project), each apart; Enter opens one
  for Browse, Search, Duplicates and Contradictions. A namespace, this
  session's too, can be deleted: it is made again, empty, with the next
  message or session. The MEMORY panel says only where the memory lives.
- **Notices in the status bar**, never in the conversation: a few seconds
  (an error longer); `/log` shows the last ones.
- **Copying**: F6 lends the mouse to the terminal to select text (F6 again
  takes it back); `/copy` puts the last answer on the clipboard (`/copy 2`
  the one before).
- **Actions**: an open group shows a line per action, and a click on one
  its output; Ctrl+O opens the latest group, never all of them.
- The leader picker shows only where a model comes from and its name
  ("Claude Code Haiku 5.5").
- Fewer legends: no taglines, and RUNS, Memory and the home page without
  explanations.
- Fixed: a local server's speech models (ASR, TTS, Whisper) were offered
  as chat models; an empty `AGENT_PROJECT` made `cancel`, `pause` and
  `sessions` miss the folder's project; deleting a project left its runs'
  worktrees behind.
- **One providers window** for `/providers` and each section of
  `/connect`: search by name, scroll, and two switches per connection,
  Auto and On, flipped with Space (←→ choose which); Enter uses one (or
  asks for its key), Shift+F10 its details, m its models in Auto.
- **The left column changes things**: MODE with Auto's switch and the
  leader's [choose]; MODELS (the chat's provider's) and PROVIDERS, a
  double click (or Enter) to use one; the lists scroll.
- **Auto's rules**: never on with nothing ready (why each member is left
  out is said); leaving the provider in use moves the chat to another of
  Auto's; the leader's problems are said.
- **Memory you can look after**: browse it without names (by kind, a page
  at a time), forget a memory (after a dialog), merge duplicates (and undo
  it), ask the agent to consolidate old memories.
- **`/fresh`** frees the model's context: a checkpoint, then a fresh
  conversation from it.
- **`agent_settings`**: a model reads the agent's settings and changes
  mode, provider, model, effort, Auto's providers or the leader, only when
  the person allows each change; keys, billing, permissions, the sandbox
  and Grafeno are refused.
- Fixed: switching a connection from the providers window did nothing
  when no notice was given.
- **The main screen, as designed**: a header with the version, each
  connection's state, who and when (the row of buttons is gone: the panels
  and the palette open everything); a left column with MODELS, PROVIDERS
  and AGENTS; the chat in a titled frame, each tool's work in a frame and
  code with its file and line numbers; a right column with PLAN USAGE (and
  the plan's name), MEMORY (memories, facts, most common kinds) and RUNS
  (the latest, with how long each took); the prompt across the screen with
  a few commands to click; a status bar with the model, the memory and the
  agent. Ctrl+K opens the models. The keyboard moves through the left
  column's three parts once Tab brings it there.
- **A long answer is drawn a few times, not once per fragment**: what
  streams in is drawn at most every 40 ms (1000 fragments: well under 250
  frames, none lost).
- **`NO_COLOR`** turns the interface's colors off (its terminal library
  reads only `FORCE_COLOR`; the CLI tells it before it loads).
- In a narrow window the status bar says the keys short (`ctrl+p · ctrl+b
panel · esc`) and they come before the model on the right.
- [docs/tui.md](docs/tui.md): how the interface is built, for whoever adds
  a view.
- **Views over the conversation**, with the same keys and only what the
  system knows: `/runs` (each run's tasks and attempts: model, outcome,
  time, tokens, checks, why routed; o opens it as before), `/providers`
  (available, connected, configured, unavailable or error, from what each
  answered; use one, switch it, ask again), **Models · details** (tier,
  and context, tools, vision when a model server says so) and `/vault`
  (search the memory, a memory with its facts, the contradictions
  Grafeno recorded).
- **Delete or empty a namespace** from `/vault`: a dialog asks for its name
  typed in full; emptying deletes and makes it again with its description;
  Grafeno's `Drop` permission decides.
- Keys reached a list drawn in the same moment late: its handler was
  registered after the screen showed it, so an Enter pressed at once was
  lost. Handlers now register as they are drawn.
- **Panels take the keys**: Tab and Shift+Tab move between the
  conversation, the side panel and the agents panel; in a panel ↑↓ choose,
  Enter opens, Shift+F10 (or the Menu key, or a right click) shows the
  actions, and Inspect shows what the run recorded of an agent. Esc closes
  what opened and gives the keys back where they were.
- **Shared components** for what comes next: an inspector, a context menu
  (the same list as the others), a dialog (with a name typed in full for
  what cannot be undone), a table (sorted by column) and a tree (opened and
  closed with ←→), each with the same keys and mouse: a click selects, a
  double click opens, a right click shows the actions.
- **The layout follows the window**: the conversation, the side panel and
  the agents panel show by what each needs at its narrowest (wide, standard
  or compact), not by fixed widths; in a narrow window Ctrl+B opens the
  panel over the conversation. Ctrl+F maximizes the conversation for now;
  the palette makes a panel wider or narrower, or restores the layout; the
  choices are kept (`AGENT_TUI_LAYOUT`). The interface's frame is one
  component (`Shell`) with its regions.
- **A status bar**: who has the keys (CHAT, MENU, APPROVAL, AGENT), the
  mode, what runs without asking, a panel with no room, the keys that work
  from anywhere.
- **Colors that say what something is**: cyan for focus and the row
  chosen, violet for memory and agents, beside Grafeno's green; a mark or
  a word always says it too.
- **The interface's input, read in one place**: keys and the mouse go to
  whoever has the focus, by layer (an approval over a menu or dialog over
  the conversation), never to everyone: a key typed in a menu no longer
  reaches the prompt behind it, and PgUp/PgDn and the wheel scroll the
  menu, not the conversation. The mouse's right button and double clicks
  are recognized (for the inspectors and menus to come).
- **Ctrl+P opens the command palette**: every command and key, searchable;
  a menu button, its key, the palette and the typed command run the same
  action. Ctrl+N goes to the next agent (Ctrl+P did the previous one; Esc
  goes back to the main agent).
- **Typing ahead**: the prompt takes keys while the agent answers, and
  Enter sends once it is done; what is typed and not sent stays while a
  menu is open over it (it was lost).
- **`/mode`**: Auto, or the provider chosen in `/connect`, with its own
  setting (`AGENT_MODE`). Auto is switched on and off there, by hand;
  choosing a provider in `/connect` switches to specific at once, and
  switching Auto off finds that provider again (Auto no longer replaced
  the choice). `/connect` no longer offers Auto as a row; it still marks
  which providers Auto includes.
- **No model is the chat's alone**: it no longer leaves runs with no
  provider (`AGENT_PROVIDERS=none,…` keeps the others chosen). A
  connection is kept from being used by switching it off in Manage
  connections.
- A command typed whole is the one Enter runs: `/mode` was taken for
  `/models`, whose alias starts the same.

## 0.2.2 (2026-11-17)

- **No model at all**: `/connect` offers **No model** under Auto
  (`AGENT_PROVIDERS=none`): nothing connected is used, whatever is signed
  in, and each message is refused with a line saying how to choose one.
  The chat starts with no model, said as such, when the one chosen is
  switched off or every connection is, instead of moving to the next one
  in the list; a model that is not ready is said at start too.
- **Off means off**: a connection switched off is never used, not even by
  a conversation already open with it (checked at each message); turning
  off the one in use leaves the chat with no model at once; Auto's pool
  leaves it out at once rather than within a minute.
- **A local model as the chat's**: each local connection's actions start
  with **Use it for the chat**.
- **/connect**: each connection's status (installed, signed in…) is folded
  until asked for (→ one, Tab all; the first run shows them); Esc goes back
  one step everywhere instead of closing every menu.

## 0.2.1 (2026-11-17)

- **The leader advises, the router decides**: a leader's recommended
  provider is a preference (with room, under your own choices), and its
  model is taken only within the tier the task needs, or, with minimum
  sufficient routing, when it is sufficient and within 10% of the
  cheapest's expected cost. It never pins a model any more (only the
  models you chose for Auto are kept whatever happens); each decision
  records the recommendation, whether it was followed, and why.
- **Cold start and uncertainty**: each arm's evidence is `unknown`,
  `exploring`, `provisional`, `established` or `degraded`; no attempts is
  never read as incapacity, and priors are said to be assumptions.
- **Exploration that works**: directed, on low-risk tasks, within a budget
  (10%, at most 2 per run), reproducible with a seed; it was off and, when
  on, never reached under minimum sufficient routing. On by default now:
  `AGENT_ROUTER_EXPLORE=false` restores the old behaviour.
- **Failures told apart**: capability, verification, context, tools,
  infrastructure, sign-in, quota, ambiguous, recorded with each attempt
  (`failure_class`, a new column); at most 2 escalations per task. A
  check whose own command was broken (a syntax error, an operator read as
  a file) and a timeout in which no answer came back are held against no
  model.
- **Wrong checks are judged, not retried**: when a check's own command
  breaks, or the same check fails the same way after the worker had its
  diagnostic, the plan's author (the leader, else the planner's model)
  says whether the check or the work is wrong; corrected checks (read with
  the plan's rules, never a placeholder or one that passes anything) run
  on the same work at once and are kept unless they cannot even run, recorded with the run (`checks_judged`, `checks_repaired`) and
  shown in its result. At most 2 per task; `AGENT_CHECK_REPAIR=false`
  turns it off. A failed task's result now names the check that failed.
- **Models a local server gives no class** are not ranked by where they
  come in its list: they start with the same prior, the leader's
  recommendation breaks the tie, and after one fails the task moves
  sideways to another of the same standing.
- **The leader audits by risk** (`AGENT_LEADER_AUDIT`): low-risk tasks
  whose checks passed need no extra model call; `all` restores auditing
  every task.
- `grafeno-agent router`: spending by kind of task (unknown where not
  measured), exploration, failures by kind, arms still too little tried,
  and how often the leader was followed. `npm run eval:routing` compares
  the leader's pin with its advice, exploration, a warm start and a biased
  history.

## 0.2.0 (2026-11-16)

- **Connections**: a registry tells vendor, connection and model apart.
  Each connection has its vendor, type (CLI, API key, coding plan), sign-in,
  cost model, terms standing, what it supports and whether it starts on; a
  vendor has one connection per way to reach it (Anthropic:
  `claude-code-local` and `claude-api`).
- **CLIs over ACP**: GitHub Copilot, Qwen Code, Kimi Code and Mistral Vibe,
  through one adapter on the official `@agentclientprotocol/sdk` (pinned).
  Each runs in a private folder with only its own documented sign-in; the
  agent's tools reach it over the agent's MCP server, and its built-in
  tools' permission requests are refused.
- **Vendors by API key**: OpenAI, DeepSeek, Mistral, Moonshot, Qwen (Model
  Studio), Z.ai, MiniMax and xAI, on their documented endpoints only. The
  key is checked for free by listing models, kept in the system's secure
  store, and billed per token only when allowed; DeepSeek's balance is
  shown. Coding plans (Kimi, Z.ai, MiniMax, Qwen) are separate connections,
  off by default, since their terms restrict or do not address a
  third-party agent.
- **`/connect` in sections**: CLI / Subscription, API Key, Coding Plan,
  View and Manage, clickable or by number, and `/connect
cli|api|plans|list|status|manage|disconnect <connection>`. A key is typed
  masked and checked before it is kept; then billing or the plan's terms
  are asked. `grafeno-agent login|logout <connection>` does the same from a
  terminal.
- **`claude-api`**: Claude through the official Claude Agent SDK with an
  Anthropic API key only: built-in tools off, the agent's own tools and
  permissions, no settings loaded, sessions resumed by id, step and budget
  limits, and each turn's cost counted. Always billed per token, it runs
  only with `AGENT_ALLOW_BILLING=claude-api`, which `login claude-api` asks
  about after checking the key for free. The SDK (about 335 MB) is
  installed on demand by `grafeno-agent providers install claude-api`.
- **Provider switches**: `PROVIDER_<NAME>_ENABLED` for every provider, read
  on every call; switched off, a provider is never asked or started.
  `grafeno-agent providers` shows each one's sign-in, switch, standing and
  state, and enables, disables or installs. `claude-code-local` is another
  name for `claude-code`; its standing with Pro/Max subscriptions in
  third-party orchestrators awaits Anthropic's clarification, and it is
  said wherever it is listed.
- **Isolation**: Claude Code and Codex start without any key variable, so
  `ANTHROPIC_API_KEY`, `CODEX_API_KEY` or `OPENAI_API_KEY` can never turn a
  subscription into a billed API; a reset credit is never spent.
- **Cost routing**: at equal fit, providers billed per token come after
  subscriptions and free quotas.
- **Local models and self-hosted servers**: Ollama (its own `/api/chat`,
  streamed, with the context it runs with), LM Studio (its
  OpenAI-compatible API, also headless), Bionic and any OpenAI-compatible
  endpoint, in `/connect` → **4. Local models / Self-hosted** and
  `grafeno-agent local`. Each is checked before it is kept (no link-local
  addresses, a key only over https off this computer, names resolved),
  takes a key only when it asks, and lists its models with what each can
  do (tools, vision, context, loaded), read from the server, never assumed.
  Several per kind; kept in `local-connections.json`, keys in the secure
  store.
- **Routing to local models**: in Auto, simple tasks and sorting requests
  go first to a local model that takes tools with enough context; harder
  ones after subscriptions and free quotas, and before anything billed per
  token. A model not known to take tools takes no tool work.
  `AGENT_LOCAL_ROUTING` (`light`, `first`, `last`).
- **A leader for orchestrated runs**: `/leader` (or `AGENT_LEADER`,
  `orchestrate --leader provider/model`) chooses a model of one of Auto's
  providers to plan the run, give each task to a sub-agent (provider and
  model, followed when it can take it), decide the sub-agents' requests,
  and audit every task after its checks: approve it, or send it back with
  what to fix (up to three times), and leave suggestions that reach the
  tasks after it. The plan says who leads; the Result says what it
  approved and sent back.
- **Searchable, scrolling lists**: long lists (models, the leader, a
  provider's models in Auto) are searched by name as you type; every list,
  `/connect`'s sections included, scrolls with the arrows, Page Up/Down
  and the mouse wheel, and says how many rows are above and below. The
  wheel scrolls an open menu, not the conversation behind it.
- **Grafeno Sandbox**: the agent's commands, background processes and a
  run's checks run in sandboxes the agent makes and destroys, installed
  with it (no Docker, no daemon). Linux: a native helper in the package,
  checked against its SHA-256 (user, PID, mount and network namespaces,
  Landlock, seccomp, cgroups v2 or rlimits, as the kernel allows without
  privileges); macOS: `sandbox-exec`; Windows: AppContainer and Job
  Objects. Each result says what isolated it, never more; `AGENT_SANDBOX`
  (`auto`, `required`, `off`), `AGENT_SANDBOX_NETWORK`,
  `AGENT_SANDBOX_KEEP`; `/sandbox status|list|create|inspect|stop|destroy|cleanup`
  and `grafeno-agent sandbox`. A sandbox has its own home and caches, so
  installs never change the computer's; no credentials go in. The release
  builds and tests the helpers on x64 and arm64 before packing them.
- **Local providers show tokens, not a quota**: the side panel and
  `/usage` show only the tokens a local or self-hosted server used.
- The OpenAI-compatible adapter streams (for local servers), sends no key
  when a server needs none, takes inference settings and a timeout, and
  never follows a redirect.

## 0.1.6 (2026-11-16)

- **Documents**: `read_document` reads PDF, Word, Excel, PowerPoint and
  OpenDocument files (by page, slide or sheet), on this computer, with no
  other programs. `web_fetch` reads PDFs on the web too.
- **Images**: `read_file` shows the model PNG, JPEG, GIF and WebP images
  (up to 5 MB), over MCP to Claude Code and Codex, and to Gemini and
  OpenRouter's vision models.
- **Web search**: `web_search`, with your Brave Search or Tavily key or
  your own SearXNG (`BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY`,
  `SEARXNG_URL`, `WEB_SEARCH`); it asks first, and its keys are hidden from
  commands. `grafeno-agent check` says which service is in use.
- **Folded actions**: finished actions in a row fold into one line (`Read 3
files, edited a file, ran 2 commands`); a click unfolds a group into each
  action and what it did (changes as `-`/`+` lines, outputs, errors), and
  ctrl+o unfolds or folds them all, in sub-agents' views too.
- **Results**: a turn that did something closes with how long it worked and
  what it did, and the agent ends with the result of the work. A run ends
  with **Result**: tasks done, what each one did or why not, and where the
  work is; its technical details are folded under **Run details**.
- Clicks land where they should in a scrolled conversation.

## 0.1.5 (2026-11-16)

- **Delete conversations**: in `/resume` (or `[Sessions]`), **d** or a
  row's `[delete]`, after a confirmation; `grafeno-agent sessions` lists
  them and `sessions delete <id>` deletes one. The open conversation is
  never deleted; what the agent stored in its memory stays.
- **No more "Stopped at the step limit"**: a chat turn carries on by itself
  past its step limit (40 requests a round, up to ten rounds), and says so
  only if it still is not done. Sub-agents get six rounds per attempt.
- **Hot downgrade**: a sub-agent that spends 8% or more of its provider's
  window and is not done moves, between rounds, to a lighter model that
  takes over from its progress (economy and balanced; never for models
  chosen by hand nor the hardest tasks).
- **Menus**: Esc closes the menu open (or goes back to the orchestrator)
  without interrupting work; a second click on a menu button closes it,
  another button moves to its menu; the open one shows pressed; buttons
  that only look stay on while the agent works.
- **A clearer conversation**: each action as a verb, its target and what
  came of it; answers under ◆ Grafeno Agent; framed code, diffs coloured.
- **Sub-agents as a tree** under the orchestrator: task as title, model
  under it, then what it is doing.
- **Projects**: `/projects` and `[Projects]` list, add and make projects
  (a folder with git); opening one starts a session in its folder.
  `grafeno-agent projects` does the same from the shell.
- **A namespace per project**: the sessions of a project share its own
  namespace in Grafeno (`<GRAFENO_NAMESPACE>--<project>`, made by its first
  session); sessions outside a project share `GRAFENO_NAMESPACE`.
  Deleting a project (`− Delete a project`, `projects remove <name>`) asks
  first, then drops its namespace, conversations and runs; never its
  folder, and nothing if the namespace cannot be dropped. The agent's key
  needs admin on `<GRAFENO_NAMESPACE>*`: the included Grafeno's is remade
  once by itself.

## 0.1.4 (2026-11-16)

- **The interface takes clicks**: a menu bar of the main commands under the
  header, rows of every list, the commands offered as you type `/`, the
  agents panel, the side panel's sections, `/connect` (a provider, its
  place in Auto, its models) and the permission buttons. Every click has a
  command or a key that does the same.
- **Minimum sufficient model routing** (`economy` and `balanced`, with
  `AGENT_ROUTER=learned`, the defaults): each attempt runs on the cheapest
  model and effort likely enough to pass the task's checks, from a stated
  prior corrected by recorded evidence, counting the cost of retries and
  escalations. The planner's recommendation is advice only; its prompt now
  gives complexity a scale. Codex's standard tier no longer starts with a
  deep model. `quality`, `rules`, `shadow` and models chosen by hand keep
  their behaviour. See `docs/routing.md`.
- **Escalation**: a failure of the environment changes nothing; failed
  checks are retried once on the same arm, then the attempt moves up; a
  task stops at a quarter of a plan's window.
- **Objective records**: each attempt keeps whether its checks passed,
  whose doing a failure was (model, environment or ambiguous, by code),
  how often a person answered, the task's risk and technology, the model's
  exact version and the arm it escalated from. `metrics.db` files made
  before get the new columns, with their rows kept.
- **`grafeno-agent router`** shows what each model was seen to do, how well
  the router knows its arms, and warns when deep models take too much of
  the work that is not hard; `--decisions <run>` prints each decision with
  its candidates. `npm run eval:routing` compares the old rules and the new
  router on fixed tasks (simulated).
- **Permission requests are no longer refused by accident**: Enter does not
  answer them (only y, n or esc do), keys pressed the moment one appears
  are not taken as its answer, and requests from several sub-agents wait
  in turn ("2 more waiting") instead of replacing one another. The notice
  says what was allowed or refused, the command included ("Not allowed:
  run in the project: python -c ...").

## 0.1.3 (2026-11-15)

- **The right panel follows the agent on screen**: on a sub-agent, its own
  task, state, model, tier and effort, tokens, context, time working,
  folder and branch, and its last report; on the main agent, as before.
- **Sub-agents and the orchestrator talk**: sub-agents report their
  progress (`report_progress`), shown as it comes and given to the main
  agent with the run's report; they ask for more work (`request_work`: a
  finished task done again, or a new task), which the orchestrator decides
  with the planner's model after code checks. Rejected, the sub-agent gets
  the reason; accepted, it becomes a task of the plan that says who asked
  and why. Four requests per run at most.
- **Runs spend the plans with care** (`AGENT_ROUTING`, `balanced` by
  default): the deep tier and high efforts only for hard tasks
  (complexity 4–5), whatever the planner asks; one effort lower from half
  of a window, a tier lighter from 70%, a hold at 95%; a provider that took
  most of a run's tasks yields to another with room. `economy` and
  `quality` too.
- **What each model spends is learned and kept**: every attempt measures
  the share of its provider's window it took; kept in the metrics across
  sessions and projects and learned as a run goes, so a model seen to take
  8% or more of a window per task is kept off simple tasks from then on.
- **Each provider's models in Auto**: **m** in `/connect` (or
  `AGENT_AUTO_MODELS`) chooses Auto or specific models per provider;
  chosen models are routed by the task among themselves, never swapped by
  usage or cost.
- **The run's work reaches your folder task by task** (`AGENT_DELIVERY`,
  `live` by default): each task's work is merged into your branch as soon
  as its checks pass, everything is checked together at the end (and
  undone if that fails), changes of yours are kept safe by git. The run
  says where its sub-agents work, and each delivery.

## 0.1.2 (2026-11-15)

- **On npm as `@grafenodb/agent-cli`**: `npm install -g
@grafenodb/agent-cli` installs the `grafeno-agent` command. A tag
  publishes it through trusted publishing (OIDC, with provenance) after the
  pipeline is green, and the GitHub release carries the same package.
  Settings, sessions and data stay where they were.
- **Builds without the optional meaning runtime**: transformers.js is
  loaded by name, so neither building nor running needs it installed (the
  0.1.1 release failed to build where it was missing; 0.1.1 was tagged but
  never released).

## 0.1.1 (2026-11-15)

- **Permissions** (`/permissions`): **Ask** (the default), **Automatic**
  (the agent decides by risk, in code: project changes, checks and builds
  run; deleting, pushing, publishing, installing and reaching outside ask)
  or **Skip permissions** (nothing is asked). For the whole agent
  (`AGENT_PERMISSIONS`), this session only, or this session and its
  sub-agents (their runs' policy lets through what the mode allows). What
  is never allowed stays so in every mode. `run --permissions`.
- **Unattended operation** (`/unattended`, `run --unattended`): permissions
  skipped for the session and its sub-agents, plans run without being
  confirmed, runs in extended mode (retries, replans, merges when checks
  pass), and the model told nobody is watching, to work on until the task
  is done. The footer shows it.
- **Answers in your language**: each message's language is told from its
  words (Spanish, English, Portuguese, French, German, Italian), and the
  model is reminded just before your words to answer in it, since memory,
  files and tool output are often in another language. A message too short
  to tell keeps the language before.
- **Your Grafeno or the agent's own**: the first run looks for a Grafeno on
  this computer and offers it by version and address, beside the agent's
  own (self-hosted on 127.0.0.1:7811 with its own data, leaving yours
  untouched), or another server. Settings that never chose
  (`GRAFENO_MODE` empty, now the template's default) are asked at start.
- **The sub-agent on screen is marked**: in the left panel as a selection
  (a bar and an inverted band), and at the bottom ("Viewing task-2 · 2
  of 5").
- **Checked for real**: with Claude Code, the agent made folders, wrote
  TypeScript and a test, ran `node --test` (2 of 2 passing) and answered
  in Spanish.

## 0.1.0 (2026-11-15)

The first version: a programming assistant with long-term memory in
Grafeno, used from the command line.

- **Installs as a terminal command**: `grafeno-agent`, from the latest
  GitHub release (`npm install -g
https://github.com/grafenodb/grafeno-agent/releases/latest/download/grafeno-agent.tgz`,
  the package already built) or from a copy of the repository
  (`npm run build`, then `npm link`). A tag makes the GitHub release with
  the packed package; npm publishing waits until the package is public.

- **The panel's usage stays current**: read again every minute (what is
  spent in another app or terminal shows within a minute), asked anew
  after each answer instead of through the one-minute cache, and "n min
  ago" kept true while idle. A failed reading keeps the last one, marked as
  old, instead of silently showing it as current. In Auto, the same for
  each included provider (an API key's credits too).

- **More tools for the environment**: `environment_info` (the system, the
  shell, the branch and the development programs installed), `file_info`,
  `multi_edit` (several edits to one file, all or none), `move_file`,
  `delete_file` (a file or an empty folder), background processes
  (`start_process`, `process_output`, `list_processes`, `stop_process`: a
  dev server or a watcher, stopped when the agent ends) and `local_http`
  (a server on this computer; GET and HEAD run freely, other methods ask).
- **Plugins**: GitHub and GitLab, off until turned on with
  `grafeno-agent plugins enable <id>` (checked first). They sign in only as
  the services document: the official `gh` / `glab` CLI's own sign-in (its
  token never read), or a personal access token you made. Reading runs at
  once; opening, commenting or any other change asks; secrets, keys,
  tokens and deleting a whole repository are never touched. `/plugins`
  shows them.
- **Grafeno's own MCP server is listed** first in `/mcp` and
  `grafeno-agent mcp`, built in and always on: it cannot be turned off or
  removed, and its name is reserved.
- **Auto is the first row of `/connect`**, above every provider; the panel
  opens on what is in use.

- **Orchestration (phase A)**: `/orchestrate <request>` and
  `grafeno-agent run|runs|resume` plan a request into a DAG of tasks checked
  by code and run it with several workers at once: each in its own git
  worktree, routed to the model and effort its task needs, sharing memory
  through Grafeno, verified by code, merged into an integration branch under
  a `supervised` / `controlled` / `extended` policy, with sessions renewed
  when their context fills up and every run kept for resuming. Design and
  progress in `docs/orchestration.md`; first real runs in
  `docs/measurements/orchestration-2026-11-15.md`. The project now needs
  Node 26.13 or later.

- **Include Grafeno**: on first run (or `init --include-grafeno`) the agent
  can download the official Grafeno build, checked against its checksum,
  and run it in the background on 127.0.0.1:7811, making its own key; or
  connect to a Grafeno server the user has (`GRAFENO_MODE`).
- **Providers**: a provider interface, with Claude (Claude Code) first.
  `/connect` shows whether it is installed and signed in, and the plan;
  `/palace` changes the Grafeno connection; `/models` lists models by
  their exact names and `/effort` sets the effort (`AGENT_EFFORT`), both
  remembered. `/usage` and the panel show the provider's real usage
  (Claude Code's own `/usage`, which spends nothing).
- **Memory you can see**: under each message, a line says what memory
  brought to it (how many memories and facts, and their names); the side
  panel keeps it for the last message.
- **Mouse wheel**: it scrolls the conversation (the terminal's mouse
  reports are read; Shift and the mouse select text;
  `GRAFENO_AGENT_MOUSE=off` leaves the mouse to the terminal). `/usage`
  puts each reset on its own line.
- **From real use**: markdown tables are drawn (short columns whole, the
  last one wraps); the context bar shows the model's capacity once Claude
  Code tells it; usage bars line up; the header and footer shorten
  instead of wrapping; a compact start screen in short windows; the side
  panel clips instead of squashing lines. The effort setting is now
  `AGENT_EFFORT` (Claude Code sets `CLAUDE_EFFORT` for its own children).
  `npm run preview:tui` shows the layout at any size without plan usage.
- **Desktop layout**: full screen, the conversation in the middle with its
  own scrolling, a side panel (model, context, plan usage, session,
  environment, memory) and Grafeno's mark drawn for the terminal.
- **Terminal interface**: in a terminal, the chat opens a full interface
  (Ink): the conversation with answers rendered from markdown, the tools
  used, a box with the slash commands offered as one types, permission
  prompts, and a status line (agent, project, model, tokens, plan window).
  Commands: `/help`, `/new`, `/resume`, `/models`, `/connect`, `/usage`,
  `/status`, `/memory`, `/checkpoint`, `/upkeep`, `/clear`, `/exit`.
  Conversations are kept on disk per project; resuming one, changing the
  model or interrupting gives the model the earlier conversation as data,
  so it works the same with any model. `--plain` (or piped input) keeps
  the line-by-line chat.
- **Several agents**: an agent's name is its Grafeno key's name (read with
  `whoami`), recorded on everything it writes. With `--own-only` keys,
  agents share a project's memory but change only what they recorded; a
  refusal tells the model to supersede instead. The project's node is
  shared and found before it is made, so agents starting at once use one.
  Each agent has a node of its own, saves checkpoints under its name and
  comes back to its own, and is told of a newer one by another agent.
  `AGENT_PALACE=own` keeps an agent's memory in a palace of its own.
  `npm run eval:agents` checks it with two agents at once.

- **Model**: Claude through the user's own Claude Code (their subscription;
  no API key). Claude is used as the brain only: Claude Code's own tools
  are turned off, and it gets the agent's tools over a local MCP server.
  Time limits and retries; the plan's usage windows are shown, and the
  agent stops at the plan's limit.
- **Memory**: a palace per project in the agent's own Grafeno namespace.
  Sessions start from the project's room and latest checkpoint, look up
  memory before each message, and save a checkpoint at the end. No
  duplicates; what stopped being true is marked obsolete, not kept beside
  the new; secrets are never stored. `grafeno-agent upkeep` looks after it.
- **Meaning**: memories and questions carry vectors from a local
  multilingual model (optional; about 130 MB, downloaded once). Measured:
  the right memory reaches the model 93% of the time instead of 63%.
- **Tools**: read, list, search, write and edit files of the project, run
  commands and read web pages, each with a permission: runs freely, asks
  first, or never. Files of secrets, raised privileges, destructive and
  downloaded commands, and addresses of this computer's network are never
  allowed.
- **Evaluation**: nine end-to-end scenarios, measured on every change
  against a baseline.
- **Settings**: a settings file of the user's (`grafeno-agent init`); the
  `.env` of the project the agent runs in is never read.
