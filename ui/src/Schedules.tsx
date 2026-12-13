import { useCallback, useEffect, useState } from "react";
import { get, post } from "./api.js";
import { useRemembered } from "./remembered.js";

/** A scheduled task as the server lists it. */
interface Schedule {
  readonly id: string;
  readonly name: string;
  readonly prompt: string;
  readonly when: string;
  readonly project: string | null;
  readonly provider?: string;
  readonly changes: boolean;
  readonly enabled: boolean;
  readonly next: string | null;
  readonly running: boolean;
  readonly lastRun?: string;
  readonly last?: {
    readonly at: string;
    readonly ok: boolean;
    readonly text: string;
    readonly conversation?: string;
  };
}

interface Project {
  readonly name: string;
  readonly path: string;
}

interface ProviderRow {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
}

interface SystemStatus {
  readonly supported: boolean;
  readonly installed: boolean;
  readonly every?: number;
  readonly detail: string;
}

type Repeat = "hourly" | "daily" | "weekdays" | "weekly" | "custom";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The cron expression for a choice made in the form. */
export function cronOf(repeat: Repeat, time: string, weekday: number, custom: string): string {
  const [h = "9", m = "0"] = time.split(":");
  const hour = String(Number(h));
  const minute = String(Number(m));
  switch (repeat) {
    case "hourly":
      return `${minute} * * * *`;
    case "daily":
      return `${minute} ${hour} * * *`;
    case "weekdays":
      return `${minute} ${hour} * * 1-5`;
    case "weekly":
      return `${minute} ${hour} * * ${String(weekday)}`;
    case "custom":
      return custom.trim();
  }
}

const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";

/**
 * Tasks the agent does by itself at set times, while this server is up: a
 * list with their next run and how the last went, and a form for a new one.
 */
export function Schedules(props: {
  act: (run: () => Promise<unknown>) => Promise<void>;
  /** Opens the conversation a run was done in. */
  open: (project: string | null, conversation: string) => void;
}) {
  const { act } = props;
  const [list, setList] = useRemembered<readonly Schedule[]>("schedules.list");
  const [projectList, setProjects] = useRemembered<readonly Project[]>("schedules.projects");
  const [providerList, setProviders] = useRemembered<readonly ProviderRow[]>("schedules.providers");
  const projects = projectList ?? [];
  const providers = providerList ?? [];
  const [making, setMaking] = useState(false);
  const [system, setSystem] = useRemembered<SystemStatus>("schedules.system");

  const load = useCallback(async () => {
    const read = await get<{ schedules: Schedule[] }>("/api/schedules");
    setList(read.schedules);
  }, []);

  useEffect(() => {
    void load();
    void get<{ system: SystemStatus | null }>("/api/schedules/system").then(
      (read) => {
        setSystem(read.system ?? undefined);
      },
      () => undefined,
    );
    void get<{ projects: Project[] }>("/api/projects").then(
      (read) => {
        setProjects(read.projects);
      },
      () => undefined,
    );
    void get<{ providers: ProviderRow[] }>("/api/providers").then(
      (read) => {
        setProviders(read.providers.filter((p) => p.enabled));
      },
      () => undefined,
    );
    // Runs end on their own: the list is read again now and then.
    const timer = setInterval(() => {
      void load().catch(() => undefined);
    }, 5000);
    return () => {
      clearInterval(timer);
    };
  }, [load]);

  const projectName = (path: string | null) =>
    path === null ? "No project" : (projects.find((p) => p.path === path)?.name ?? path);

  return (
    <section className="schedules" aria-labelledby="schedules-title">
      <div className="schedules-head">
        <div>
          <h2 id="schedules-title">Scheduled tasks</h2>
          <p className="muted">
            The agent does these by itself at their time, while this server is running. One missed
            while it was off runs once when it starts again.
          </p>
        </div>
        <button
          type="button"
          className="primary"
          onClick={() => {
            setMaking(true);
          }}
        >
          New task
        </button>
      </div>
      {making && (
        <ScheduleForm
          projects={projects}
          providers={providers}
          onCancel={() => {
            setMaking(false);
          }}
          onSave={async (body) => {
            await post("/api/schedules", body);
            setMaking(false);
            await load();
          }}
        />
      )}
      {list === undefined ? (
        <p role="status">Reading…</p>
      ) : list.length === 0 && !making ? (
        <p className="muted">No scheduled tasks yet.</p>
      ) : (
        <ul className="schedule-list" aria-label="Scheduled tasks">
          {list.map((s) => (
            <li key={s.id} className={`schedule${s.enabled ? "" : " off"}`}>
              <div className="schedule-top">
                <h3>{s.name}</h3>
                <label className="switch-line">
                  <span>On</span>
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label={`${s.name} on`}
                    checked={s.enabled}
                    onChange={(e) => {
                      const enabled = e.target.checked;
                      // Shown at once; the server's list follows.
                      setList((known) =>
                        known?.map((x) => (x.id === s.id ? { ...x, enabled } : x)),
                      );
                      void act(async () => {
                        await post(`/api/schedules/${encodeURIComponent(s.id)}`, { enabled });
                        await load();
                      });
                    }}
                  />
                </label>
              </div>
              <p className="schedule-prompt">{s.prompt}</p>
              <dl className="schedule-facts">
                <dt>When</dt>
                <dd>
                  <code>{s.when}</code>
                </dd>
                <dt>Next</dt>
                <dd>{s.running ? "Running now…" : s.enabled ? when(s.next) : "Off"}</dd>
                <dt>Where</dt>
                <dd>{projectName(s.project)}</dd>
                <dt>Agent</dt>
                <dd>
                  {s.provider
                    ? (providers.find((p) => p.id === s.provider)?.name ?? s.provider)
                    : "The chat's"}
                  {s.changes ? " · may change files and run commands" : " · asks nothing"}
                </dd>
              </dl>
              {s.last && (
                <div className={`schedule-last${s.last.ok ? "" : " failed"}`}>
                  <span className="state">{s.last.ok ? "Done" : "Failed"}</span> {when(s.last.at)}
                  <p>{s.last.text}</p>
                  {s.last.conversation && (
                    <button
                      type="button"
                      className="mini-button"
                      onClick={() => {
                        if (s.last?.conversation) props.open(s.project, s.last.conversation);
                      }}
                    >
                      Open its conversation
                    </button>
                  )}
                </div>
              )}
              <div className="buttons">
                <button
                  type="button"
                  disabled={s.running}
                  onClick={() => {
                    void act(async () => {
                      await post(`/api/schedules/${encodeURIComponent(s.id)}/run`);
                      await load();
                    });
                  }}
                >
                  Run now
                </button>
                <button
                  type="button"
                  className="danger"
                  disabled={s.running}
                  onClick={() => {
                    void act(async () => {
                      await post(`/api/schedules/${encodeURIComponent(s.id)}/delete`);
                      await load();
                    });
                  }}
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {system && (
        <div className="schedule-system" aria-label="With the server off">
          {system.supported ? (
            <label className="switch-line">
              <span>
                <strong>Also with the web server off</strong>
                <span className="muted"> · Windows Task Scheduler</span>
              </span>
              <input
                type="checkbox"
                role="switch"
                aria-label="Run them with Task Scheduler"
                checked={system.installed}
                onChange={(e) => {
                  const installed = e.target.checked;
                  void act(async () => {
                    const read = await post<{ system: SystemStatus }>("/api/schedules/system", {
                      installed,
                    });
                    setSystem(read.system);
                  });
                }}
              />
            </label>
          ) : null}
          <p className="muted">{system.detail}</p>
        </div>
      )}
    </section>
  );
}

function ScheduleForm(props: {
  projects: readonly Project[];
  providers: readonly ProviderRow[];
  onCancel: () => void;
  onSave: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [project, setProject] = useState("");
  const [provider, setProvider] = useState("");
  const [repeat, setRepeat] = useState<Repeat>("daily");
  const [time, setTime] = useState("09:00");
  const [weekday, setWeekday] = useState(1);
  const [custom, setCustom] = useState("0 9 * * 1-5");
  const [changes, setChanges] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cron = cronOf(repeat, time, weekday, custom);
  return (
    <form
      className="schedule-form"
      aria-label="New scheduled task"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setProblem(null);
        props
          .onSave({
            name,
            prompt,
            when: cron,
            project: project === "" ? null : project,
            ...(provider ? { provider } : {}),
            changes,
          })
          .catch((error: unknown) => {
            setProblem(error instanceof Error ? error.message : String(error));
          })
          .finally(() => {
            setBusy(false);
          });
      }}
    >
      <label>
        Name
        <input
          required
          maxLength={80}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
          placeholder="Morning check"
        />
      </label>
      <label>
        What to do
        <textarea
          required
          rows={3}
          value={prompt}
          onChange={(e) => {
            setPrompt(e.target.value);
          }}
          placeholder="Run the tests and tell me what fails."
        />
      </label>
      <div className="schedule-row">
        <label>
          Where
          <select
            value={project}
            onChange={(e) => {
              setProject(e.target.value);
            }}
          >
            <option value="">No project</option>
            {props.projects.map((p) => (
              <option key={p.path} value={p.path}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Agent
          <select
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value);
            }}
          >
            <option value="">The chat's</option>
            {props.providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="schedule-row">
        <label>
          Repeat
          <select
            value={repeat}
            onChange={(e) => {
              setRepeat(e.target.value as Repeat);
            }}
          >
            <option value="hourly">Every hour</option>
            <option value="daily">Every day</option>
            <option value="weekdays">Monday to Friday</option>
            <option value="weekly">Once a week</option>
            <option value="custom">Custom (cron)</option>
          </select>
        </label>
        {repeat === "weekly" && (
          <label>
            Day
            <select
              value={weekday}
              onChange={(e) => {
                setWeekday(Number(e.target.value));
              }}
            >
              {WEEKDAYS.map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </select>
          </label>
        )}
        {repeat === "custom" ? (
          <label>
            Cron
            <input
              value={custom}
              onChange={(e) => {
                setCustom(e.target.value);
              }}
              placeholder="minute hour day month weekday"
            />
          </label>
        ) : (
          <label>
            {repeat === "hourly" ? "Minute" : "Time"}
            <input
              type="time"
              value={time}
              onChange={(e) => {
                setTime(e.target.value);
              }}
            />
          </label>
        )}
      </div>
      <p className="muted">
        Runs as <code>{cron}</code>
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={changes}
          onChange={(e) => {
            setChanges(e.target.checked);
          }}
        />{" "}
        It may change files and run commands by itself (nobody is there to say yes; without this,
        what would be asked is refused)
      </label>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <div className="buttons">
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={busy}>
          Save task
        </button>
      </div>
    </form>
  );
}
