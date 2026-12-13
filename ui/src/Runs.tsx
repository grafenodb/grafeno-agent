import { useCallback, useEffect, useRef, useState } from "react";
import { get, post } from "./api.js";
import { useRemembered } from "./remembered.js";
import { CrewPicker, useSavedCrew, type Crew } from "./Team.js";

/** A run as `GET /api/runs` lists it. */
interface RunRow {
  readonly id: string;
  readonly request: string;
  readonly state: string;
  readonly created: string;
  readonly tasks: number;
  readonly done: number;
  readonly waiting: number;
  readonly live: boolean;
}

interface TaskRow {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly state: string;
  readonly attempts: number;
  readonly model: string | null;
  readonly reason: string | null;
  readonly dependsOn: readonly string[];
}

interface RunDetail {
  readonly run: RunRow;
  readonly tasks: readonly TaskRow[];
  readonly report: readonly string[];
}

interface Plan {
  readonly plan: string;
  readonly goal: string;
  readonly tasks: readonly {
    readonly id: string;
    readonly title: string;
    readonly kind: string;
    readonly route: string;
    readonly dependsOn: readonly string[];
  }[];
  readonly risks: readonly string[];
  /** Who leads it, when a leader was chosen. */
  readonly leader?: string;
  /** The leader chosen, when it could not lead (its provider not ready). */
  readonly leaderMissing?: string;
}

/** A request sent from the conversation in Orchestrator mode: planned at once. */
export interface Orchestrate {
  readonly text: string;
  readonly at: number;
}

const ENDED = new Set(["completed", "cancelled"]);
const when = (iso: string) => iso.slice(0, 16).replace("T", " ");

/**
 * Runs (phase E4): the project's runs, one run's tasks as they change, and
 * what a person does with a run: plan and start one, pause, resume, cancel,
 * replan, and decide a task held in review. `tick` changes with each run
 * event, and the view reads the server again.
 */
export function Runs(props: {
  tick: number;
  act: (run: () => Promise<unknown>) => Promise<void>;
  /** A request from the conversation's Orchestrator mode, to plan now. */
  request?: Orchestrate | undefined;
}) {
  const { tick, act, request } = props;
  const [runs, setRuns] = useRemembered<readonly RunRow[]>("runs.list");
  const [selected, setSelected] = useState<string | undefined>();
  const [detail, setDetail] = useState<RunDetail | undefined>();

  const refresh = useCallback(async () => {
    const listed = await get<{ runs: RunRow[] }>("/api/runs");
    setRuns(listed.runs);
    if (selected) setDetail(await get<RunDetail>(`/api/runs/${encodeURIComponent(selected)}`));
  }, [selected]);

  useEffect(() => {
    void act(refresh);
  }, [tick, refresh, act]);

  return (
    <div className="runs">
      <section className="run-list" aria-labelledby="runs-heading">
        <h2 id="runs-heading">Runs</h2>
        <NewRun
          act={act}
          request={request}
          busy={runs?.some((run) => run.live) ?? false}
          started={(id) => {
            setSelected(id);
          }}
        />
        {runs === undefined ? (
          <p role="status">Reading the runs…</p>
        ) : runs.length === 0 ? (
          <p>No runs in this project yet.</p>
        ) : (
          <ul>
            {runs.map((run) => (
              <li key={run.id}>
                <button
                  type="button"
                  className="run-item"
                  aria-current={run.id === selected ? "true" : undefined}
                  onClick={() => {
                    setSelected(run.id);
                  }}
                >
                  <span className="run-request">{run.request}</span>
                  <span className={`badge ${run.state}`}>{run.state}</span>
                  <span className="muted">
                    {run.done}/{run.tasks} tasks
                    {run.waiting > 0 ? ` · ${String(run.waiting)} waiting for you` : ""}
                    {run.live ? " · live" : ""} · {when(run.created)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {detail && selected === detail.run.id && <RunView detail={detail} act={act} />}
    </div>
  );
}

function NewRun(props: {
  act: (run: () => Promise<unknown>) => Promise<void>;
  /** A run is going on here: one at a time. */
  busy: boolean;
  started: (id: string) => void;
  request?: Orchestrate | undefined;
}) {
  const { act, started, busy } = props;
  const [request, setRequest] = useState("");
  const savedCrew = useSavedCrew();
  const [crew, setCrew] = useState<Crew | undefined>();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState("controlled");
  const [workers, setWorkers] = useState(3);
  const [review, setReview] = useState(false);
  const [light, setLight] = useState(false);
  const [limits, setLimits] = useState({ tokens: "", minutes: "", retries: "" });
  const [planning, setPlanning] = useState(false);
  const [plan, setPlan] = useState<Plan | undefined>();

  const chosen = crew ?? savedCrew;
  const whole = (text: string, scale = 1) => {
    const n = Number(text);
    return text.trim() !== "" && Number.isFinite(n) && n > 0 ? Math.round(n * scale) : undefined;
  };
  const limited = {
    tokens: whole(limits.tokens),
    workMs: whole(limits.minutes, 60_000),
    retries: whole(limits.retries),
  };
  const settings = {
    mode,
    workers,
    review,
    light,
    ...(Object.values(limited).some((v) => v !== undefined) ? { limits: limited } : {}),
    ...(chosen ? { leader: chosen.leader, team: chosen.team } : {}),
  };
  const planIt = (text: string) => {
    if (text.trim() === "") return;
    setPlan(undefined);
    setPlanning(true);
    void act(async () => {
      try {
        setPlan(await post<Plan>("/api/runs/plan", { request: text, settings }));
      } finally {
        setPlanning(false);
      }
    });
  };
  // A request from the conversation is planned at once, with the saved leader and team.
  const handled = useRef(0);
  useEffect(() => {
    const sent = props.request;
    if (!sent || sent.at === handled.current || savedCrew === undefined) return;
    handled.current = sent.at;
    setOpen(true);
    setRequest(sent.text);
    planIt(sent.text);
    // planIt reads the settings of this render, which is what is wanted.
  }, [props.request, savedCrew]);
  return (
    <details
      className="new-run"
      open={open}
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
      }}
    >
      <summary>New run</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          planIt(request);
        }}
      >
        <label>
          What to build
          <textarea
            rows={3}
            value={request}
            onChange={(e) => {
              setRequest(e.target.value);
            }}
          />
        </label>
        <div className="fields">
          <label>
            Mode
            <select
              value={mode}
              onChange={(e) => {
                setMode(e.target.value);
              }}
            >
              <option value="supervised">Supervised</option>
              <option value="controlled">Controlled</option>
              <option value="extended">Extended</option>
            </select>
          </label>
          <label>
            Workers
            <input
              type="number"
              min={1}
              max={8}
              value={workers}
              onChange={(e) => {
                setWorkers(Number(e.target.value));
              }}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={review}
              onChange={(e) => {
                setReview(e.target.checked);
              }}
            />
            Cross review
          </label>
          <label
            className="check"
            title="Every task on light models at low effort: the cheapest run"
          >
            <input
              type="checkbox"
              checked={light}
              onChange={(e) => {
                setLight(e.target.checked);
              }}
            />
            Light
          </label>
        </div>
        <details className="limits">
          <summary>Limits: reaching one pauses the run, saying which</summary>
          <div className="fields">
            {(
              [
                ["tokens", "Max tokens"],
                ["minutes", "Max work (minutes)"],
                ["retries", "Max failed attempts"],
              ] as const
            ).map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  type="number"
                  min={1}
                  value={limits[key]}
                  onChange={(e) => {
                    setLimits({ ...limits, [key]: e.target.value });
                  }}
                />
              </label>
            ))}
          </div>
        </details>
        {chosen && (
          <details className="crew-box">
            <summary>
              Leader and team:{" "}
              <span className="muted">
                {chosen.leader || "no leader"} · {chosen.team || "the providers chosen"}
              </span>
            </summary>
            <CrewPicker crew={chosen} onChange={setCrew} act={act} />
          </details>
        )}
        <button type="submit" disabled={planning || request.trim() === ""}>
          {planning ? "Planning…" : "Plan it"}
        </button>
        {planning && <p role="status">The planner is writing the plan; nothing runs yet.</p>}
      </form>
      {plan && (
        <section className="plan" aria-labelledby="plan-heading">
          <h3 id="plan-heading">Plan: {plan.goal}</h3>
          {plan.leader && (
            <p>
              Leader: <strong>{plan.leader}</strong> · planned it, gave out the tasks, and audits
              each one.
            </p>
          )}
          {plan.leaderMissing && (
            <p role="alert">
              The leader chosen ({plan.leaderMissing}) is not ready: the router chose the planner,
              and no task is audited by a leader.
            </p>
          )}
          <table>
            <thead>
              <tr>
                <th scope="col">Task</th>
                <th scope="col">Kind</th>
                <th scope="col">Model</th>
                <th scope="col">After</th>
              </tr>
            </thead>
            <tbody>
              {plan.tasks.map((task) => (
                <tr key={task.id}>
                  <td>{task.title}</td>
                  <td>{task.kind}</td>
                  <td>{task.route}</td>
                  <td>{task.dependsOn.join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {plan.risks.length > 0 && <p>Risks: {plan.risks.join("; ")}</p>}
          <div className="buttons">
            <button
              type="button"
              onClick={() => {
                setPlan(undefined);
              }}
            >
              Discard
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy}
              aria-describedby={busy ? "run-busy" : undefined}
              onClick={() => {
                void act(async () => {
                  const run = await post<{ run: string }>(
                    `/api/runs/plan/${encodeURIComponent(plan.plan)}/start`,
                  );
                  setPlan(undefined);
                  setRequest("");
                  started(run.run);
                });
              }}
            >
              Start the run
            </button>
          </div>
          {busy && (
            <p id="run-busy" className="muted">
              Another run is going on: it starts once that one ends (one run at a time).
            </p>
          )}
        </section>
      )}
    </details>
  );
}

function RunView(props: {
  detail: RunDetail;
  act: (run: () => Promise<unknown>) => Promise<void>;
}) {
  const { detail, act } = props;
  const { run, tasks, report } = detail;
  const [replan, setReplan] = useState<{ replan: string; lines: string[] } | undefined>();
  const path = `/api/runs/${encodeURIComponent(run.id)}`;
  const control = (what: string) => {
    void act(() => post(`${path}/${what}`));
  };
  return (
    <section className="run-view" aria-labelledby="run-heading">
      <h2 id="run-heading">{run.request}</h2>
      <p>
        <span className={`badge ${run.state}`}>{run.state}</span> {run.id}
        {run.live ? " · a process runs it now" : ""}
      </p>
      <div className="buttons start">
        {run.live && (
          <button
            type="button"
            onClick={() => {
              control("pause");
            }}
          >
            Pause
          </button>
        )}
        {!run.live && !ENDED.has(run.state) && (
          <button
            type="button"
            onClick={() => {
              control("resume");
            }}
          >
            Resume
          </button>
        )}
        {!ENDED.has(run.state) && (
          <button
            type="button"
            onClick={() => {
              control("cancel");
            }}
          >
            Cancel
          </button>
        )}
        {!run.live && run.state === "failed" && (
          <button
            type="button"
            onClick={() => {
              void act(async () => {
                setReplan(await post<{ replan: string; lines: string[] }>(`${path}/replan`));
              });
            }}
          >
            Replan what failed
          </button>
        )}
      </div>
      {replan && (
        <section className="plan" aria-label="Replan">
          <pre>{replan.lines.join("\n")}</pre>
          <div className="buttons">
            <button
              type="button"
              onClick={() => {
                setReplan(undefined);
              }}
            >
              Discard
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                void act(async () => {
                  await post(`/api/runs/replan/${encodeURIComponent(replan.replan)}/apply`);
                  setReplan(undefined);
                });
              }}
            >
              Apply and go on
            </button>
          </div>
        </section>
      )}
      <table className="tasks">
        <caption className="hidden">Tasks of the run</caption>
        <thead>
          <tr>
            <th scope="col">Task</th>
            <th scope="col">State</th>
            <th scope="col">Tries</th>
            <th scope="col">Model</th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((task) => (
            <TaskLine key={task.id} task={task} path={path} act={act} />
          ))}
        </tbody>
      </table>
      {report.length > 0 && (
        <details>
          <summary>Report</summary>
          <pre>{report.join("\n")}</pre>
        </details>
      )}
    </section>
  );
}

function TaskLine(props: {
  task: TaskRow;
  path: string;
  act: (run: () => Promise<unknown>) => Promise<void>;
}) {
  const { task, path, act } = props;
  const [note, setNote] = useState("");
  const decide = (verdict: string) => {
    void act(() =>
      post(`${path}/tasks/${encodeURIComponent(task.id)}/decide`, {
        verdict,
        ...(note.trim() ? { note } : {}),
      }),
    );
  };
  return (
    <>
      <tr data-task={task.id}>
        <th scope="row">{task.title}</th>
        <td>
          <span className={`badge ${task.state}`}>{task.state}</span>
        </td>
        <td>{task.attempts}</td>
        <td>{task.model ?? ""}</td>
      </tr>
      {(task.reason || task.state === "review") && (
        <tr className="reason">
          <td colSpan={4}>
            {task.reason && (
              <details open={task.state === "review"}>
                <summary>{task.state === "review" ? "Waiting for you" : "Why"}</summary>
                <p>{task.reason}</p>
              </details>
            )}
            {task.state === "review" && (
              <div className="decide">
                <label>
                  Note for the record or the next attempt
                  <input
                    value={note}
                    onChange={(e) => {
                      setNote(e.target.value);
                    }}
                  />
                </label>
                <div className="buttons start">
                  <button
                    type="button"
                    onClick={() => {
                      decide("fail");
                    }}
                  >
                    Fail it
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      decide("retry");
                    }}
                  >
                    Send it back
                  </button>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      decide("approve");
                    }}
                  >
                    Approve and merge
                  </button>
                </div>
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
}
