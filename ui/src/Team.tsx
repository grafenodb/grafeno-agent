import { useEffect, useState } from "react";
import { get, post } from "./api.js";

/** A provider as `GET /api/providers` lists it (only what this needs). */
interface ProviderRow {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
}

interface Model {
  readonly id: string;
  readonly name: string;
}

/** Who leads a run and who works in it: `provider/model` and `provider/model,provider`. */
export interface Crew {
  readonly leader: string;
  readonly team: string;
}

/** The marks of a team setting: "provider" (any of its models) or "provider/model". */
export function teamMarks(team: string): Set<string> {
  return new Set(
    team
      .split(",")
      .map((e) => e.trim())
      .filter(Boolean),
  );
}

/** The setting for these marks, in the providers' order. */
export function teamOf(marks: ReadonlySet<string>, order: readonly string[]): string {
  const out: string[] = [];
  for (const id of order) {
    if (marks.has(id)) out.push(id);
    for (const mark of marks) if (mark.startsWith(`${id}/`)) out.push(mark);
  }
  return out.join(",");
}

/** The saved leader and team (as /leader and /team keep them). */
export function useSavedCrew(): Crew | undefined {
  const [crew, setCrew] = useState<Crew | undefined>();
  useEffect(() => {
    void get<Crew>("/api/team").then(setCrew, () => {
      setCrew({ leader: "", team: "" });
    });
  }, []);
  return crew;
}

/**
 * Chooses a run's leader and its team: the leader plans, gives out the
 * tasks and audits them, and may be of a provider outside the team; the
 * team is the providers that take the tasks, each with any of its models
 * or only the ones marked. How many tasks there are is the leader's plan.
 */
export function CrewPicker(props: {
  crew: Crew;
  onChange: (crew: Crew) => void;
  act: (run: () => Promise<unknown>) => Promise<void>;
}) {
  const { crew, onChange, act } = props;
  const [providers, setProviders] = useState<readonly ProviderRow[] | undefined>();
  const [models, setModels] = useState<ReadonlyMap<string, readonly Model[]>>(new Map());
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const alive = { now: true };
    void get<{ providers: ProviderRow[] }>("/api/providers").then(
      async (read) => {
        const on = read.providers.filter((p) => p.enabled);
        if (alive.now) setProviders(on);
        const lists = await Promise.all(
          on.map(async (p) => {
            const found = await get<{ models: Model[] }>(
              `/api/providers/${encodeURIComponent(p.id)}/models`,
            ).catch(() => ({ models: [] as Model[] }));
            return [p.id, found.models.filter((m) => m.id !== "default")] as const;
          }),
        );
        if (alive.now) setModels(new Map(lists));
      },
      () => {
        if (alive.now) setProviders([]);
      },
    );
    return () => {
      alive.now = false;
    };
  }, []);

  const marks = teamMarks(crew.team);
  const order = (providers ?? []).map((p) => p.id);
  const toggle = (mark: string, provider: string) => {
    const next = new Set(marks);
    if (next.has(mark)) next.delete(mark);
    else {
      next.add(mark);
      // "Any of its models" and some of them do not go together.
      if (mark === provider) {
        for (const m of [...next]) if (m.startsWith(`${provider}/`)) next.delete(m);
      } else next.delete(provider);
    }
    setSaved(false);
    onChange({ ...crew, team: teamOf(next, order) });
  };

  if (providers === undefined) return <p role="status">Reading the providers…</p>;
  return (
    <div className="crew">
      <label>
        Leader
        <select
          value={crew.leader}
          onChange={(e) => {
            setSaved(false);
            onChange({ ...crew, leader: e.target.value });
          }}
        >
          <option value="">No leader: the router chooses who plans</option>
          {/* A saved leader is kept even when its provider is not listed now. */}
          {crew.leader !== "" &&
            !providers.some((p) => crew.leader === p.id || crew.leader.startsWith(`${p.id}/`)) && (
              <option value={crew.leader}>{crew.leader}</option>
            )}
          {providers.map((p) => (
            <optgroup key={p.id} label={p.name}>
              <option value={p.id}>{p.name} (its own choice)</option>
              {(models.get(p.id) ?? []).map((m) => (
                <option key={m.id} value={`${p.id}/${m.id}`}>
                  {p.name} · {m.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <fieldset className="team">
        <legend>Team: who takes the tasks</legend>
        {providers.length === 0 && <p>No provider is switched on: Providers turns one on.</p>}
        {providers.map((p) => (
          <div key={p.id} className="team-provider">
            <label className="check">
              <input
                type="checkbox"
                checked={marks.has(p.id)}
                onChange={() => {
                  toggle(p.id, p.id);
                }}
              />
              <strong>{p.name}</strong> <span className="muted">any of its models</span>
            </label>
            {(models.get(p.id) ?? []).length > 0 && (
              <div className="team-models" role="group" aria-label={`${p.name} models`}>
                {(models.get(p.id) ?? []).map((m) => (
                  <label key={m.id} className="check">
                    <input
                      type="checkbox"
                      checked={marks.has(`${p.id}/${m.id}`)}
                      onChange={() => {
                        toggle(`${p.id}/${m.id}`, p.id);
                      }}
                    />
                    {m.name}
                  </label>
                ))}
              </div>
            )}
          </div>
        ))}
        <p className="muted">
          {marks.size === 0
            ? "Nothing marked: the providers chosen (or Auto's) take the tasks."
            : "Only what is marked takes tasks. How many tasks there are is the leader's plan; Workers is how many work at once."}
        </p>
      </fieldset>
      <button
        type="button"
        onClick={() => {
          void act(async () => {
            await post("/api/team", { leader: crew.leader, team: crew.team });
            setSaved(true);
          });
        }}
      >
        Save as default
      </button>
      {saved && (
        <span role="status" className="muted">
          {" "}
          Saved: runs from here and the terminal use it.
        </span>
      )}
    </div>
  );
}
