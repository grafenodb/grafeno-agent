import { useEffect, useState } from "react";
import { get, post } from "./api.js";
import { useRemembered } from "./remembered.js";

interface View {
  readonly available: boolean;
  readonly skills?: readonly {
    readonly name: string;
    readonly description: string;
    readonly scope: "project" | "user";
    readonly location: string;
  }[];
  readonly skillProblems?: readonly string[];
  readonly servers?: readonly {
    readonly name: string;
    readonly where: string;
    readonly disabled: boolean;
  }[];
  readonly serverProblems?: readonly string[];
  readonly plugins?: readonly {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly enabled: boolean;
    readonly ready: boolean;
    readonly detail: string;
    readonly connect: string;
    readonly terms: readonly string[];
  }[];
}

/** Words split as a shell would, without one: spaces apart, quotes keep a phrase. */
function words(line: string): string[] {
  return [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
}

/**
 * Skills, connectors (MCP servers) and plugins: what the agent can use
 * beyond its own tools. Each change runs the command line's own command
 * (`grafeno-agent skills|mcp|plugins`), so both work alike.
 */
export function Extensions(props: { act: (run: () => Promise<unknown>) => Promise<void> }) {
  const [view, setView] = useRemembered<View>("extensions");
  const [output, setOutput] = useState<readonly string[]>([]);
  const [working, setWorking] = useState("");
  const [source, setSource] = useState("");
  const [global, setGlobal] = useState(false);
  const [server, setServer] = useState({ name: "", target: "", env: "" });

  useEffect(() => {
    void get<View>("/api/extensions").then(setView, () => undefined);
  }, [setView]);

  const change = (what: string, kind: string, body: Record<string, unknown>) => {
    setWorking(what);
    setOutput([]);
    void props
      .act(async () => {
        const answer = await post<View & { output: string[] }>(`/api/extensions/${kind}`, body);
        setOutput(answer.output.filter((l) => l.trim() !== ""));
        setView(answer);
      })
      .finally(() => {
        setWorking("");
      });
  };

  if (view && !view.available) {
    return <p className="muted">Extensions are not available on this server.</p>;
  }
  const skills = view?.skills ?? [];
  const servers = view?.servers ?? [];
  const plugins = view?.plugins ?? [];

  return (
    <div className="extensions">
      <p className="muted lead">
        What the agent can use beyond its own tools. It reads only their names and descriptions
        until a task needs one, so they cost few tokens. Changes reach the agent from its next
        conversation. The same is at hand in a terminal: <code>grafeno-agent skills</code>,{" "}
        <code>mcp</code> and <code>plugins</code>.
      </p>

      <section aria-labelledby="skills-heading" className="card">
        <h2 id="skills-heading">Skills</h2>
        <p className="muted">
          Instructions and scripts for a kind of task (a SKILL.md). Installed with the Skills CLI
          from a GitHub repository, a URL or a folder.
        </p>
        <ul className="ext-list" aria-label="Skills">
          {skills.length === 0 && <li className="muted">No skills yet.</li>}
          {skills.map((s) => (
            <li key={s.location}>
              <div className="ext-main">
                <strong>{s.name}</strong>{" "}
                <span className="badge">{s.scope === "project" ? "this project" : "yours"}</span>
                <span className="muted ext-desc">{s.description}</span>
              </div>
              <button
                type="button"
                className="mini-button"
                disabled={working !== ""}
                onClick={() => {
                  change(`remove ${s.name}`, "skills", {
                    action: "remove",
                    name: s.name,
                    global: s.scope === "user",
                  });
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        {(view?.skillProblems ?? []).map((p) => (
          <p key={p} className="problem">
            {p}
          </p>
        ))}
        <form
          className="ext-form"
          onSubmit={(e) => {
            e.preventDefault();
            const [from, skill] = words(source);
            if (!from) return;
            change("install", "skills", {
              action: "add",
              source: from,
              ...(skill ? { skill } : {}),
              global,
            });
          }}
        >
          <label>
            <span className="hidden">Where from</span>
            <input
              value={source}
              placeholder="owner/repo, a URL or a folder (then a skill's name to pick one)"
              onChange={(e) => {
                setSource(e.target.value);
              }}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={global}
              onChange={(e) => {
                setGlobal(e.target.checked);
              }}
            />{" "}
            All my projects
          </label>
          <button type="submit" disabled={working !== "" || source.trim() === ""}>
            {working === "install" ? "Installing…" : "Install"}
          </button>
        </form>
      </section>

      <section aria-labelledby="connectors-heading" className="card">
        <h2 id="connectors-heading">Connectors</h2>
        <p className="muted">
          MCP servers: a program on this computer, or a server at a URL. Grafeno, the agent&apos;s
          memory, is built in and always on. Tokens go in environment variables, written as{" "}
          <code>${"{NAME}"}</code>, never in full.
        </p>
        <ul className="ext-list" aria-label="Connectors">
          {servers.length === 0 && <li className="muted">No connectors yet.</li>}
          {servers.map((s) => (
            <li key={s.name}>
              <div className="ext-main">
                <strong>{s.name}</strong> {s.disabled && <span className="badge">off</span>}
                <span className="muted ext-desc mono">{s.where}</span>
              </div>
              <button
                type="button"
                className="mini-button"
                disabled={working !== ""}
                onClick={() => {
                  change(`toggle ${s.name}`, "mcp", {
                    action: s.disabled ? "enable" : "disable",
                    name: s.name,
                  });
                }}
              >
                {s.disabled ? "Turn on" : "Turn off"}
              </button>
              <button
                type="button"
                className="mini-button"
                disabled={working !== ""}
                onClick={() => {
                  change(`remove ${s.name}`, "mcp", { action: "remove", name: s.name });
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        {(view?.serverProblems ?? []).map((p) => (
          <p key={p} className="problem">
            {p}
          </p>
        ))}
        <form
          className="ext-form"
          onSubmit={(e) => {
            e.preventDefault();
            const target = server.target.trim();
            const env = words(server.env);
            const isUrl = /^https?:\/\//.test(target);
            const [command, ...args] = words(target);
            change("connect", "mcp", {
              action: "add",
              name: server.name.trim(),
              ...(isUrl ? { url: target, headers: env } : { command, args, env }),
            });
          }}
        >
          <label>
            <span className="hidden">Name</span>
            <input
              value={server.name}
              placeholder="Name"
              className="short"
              onChange={(e) => {
                setServer({ ...server, name: e.target.value });
              }}
            />
          </label>
          <label>
            <span className="hidden">Command or URL</span>
            <input
              value={server.target}
              placeholder="npx -y @modelcontextprotocol/server-filesystem C:\docs  ·  or https://…"
              onChange={(e) => {
                setServer({ ...server, target: e.target.value });
              }}
            />
          </label>
          <label>
            <span className="hidden">Variables or headers</span>
            <input
              value={server.env}
              placeholder="NAME=${VAR} …"
              className="short"
              onChange={(e) => {
                setServer({ ...server, env: e.target.value });
              }}
            />
          </label>
          <button
            type="submit"
            disabled={working !== "" || server.name.trim() === "" || server.target.trim() === ""}
          >
            {working === "connect" ? "Connecting…" : "Connect"}
          </button>
          <button
            type="button"
            className="mini-button"
            disabled={working !== "" || servers.length === 0}
            onClick={() => {
              change("check", "mcp", { action: "check" });
            }}
          >
            {working === "check" ? "Checking…" : "Check all"}
          </button>
        </form>
      </section>

      <section aria-labelledby="plugins-heading" className="card">
        <h2 id="plugins-heading">Plugins</h2>
        <p className="muted">
          Services the agent works with through their own sign-in. Off until you turn one on.
        </p>
        <ul className="ext-list" aria-label="Plugins">
          {plugins.map((p) => (
            <li key={p.id}>
              <div className="ext-main">
                <strong>{p.name}</strong>{" "}
                <span className={`badge${p.ready ? " ok" : ""}`}>
                  {p.ready ? "connected" : "not connected"}
                </span>
                <span className="muted ext-desc">{p.description}</span>
                <span className="muted ext-desc">
                  {p.detail}
                  {!p.ready && ` To connect: ${p.connect}`}
                </span>
              </div>
              <label className="switch-line">
                <span aria-hidden="true">
                  {p.enabled ? "On" : !p.ready ? "Connect first" : "Off"}
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={`Use ${p.name}`}
                  {...(!p.ready && !p.enabled ? { title: `To connect: ${p.connect}` } : {})}
                  checked={p.enabled}
                  disabled={working !== "" || (!p.ready && !p.enabled)}
                  onChange={(e) => {
                    change(`plugin ${p.id}`, "plugins", {
                      action: e.target.checked ? "enable" : "disable",
                      id: p.id,
                    });
                  }}
                />
              </label>
            </li>
          ))}
        </ul>
      </section>

      {output.length > 0 && (
        <pre className="ext-output" role="status" aria-label="What it said">
          {output.join("\n")}
        </pre>
      )}
    </div>
  );
}
