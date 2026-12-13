import { useEffect, useState } from "react";
import { get } from "./api.js";

interface Room {
  readonly id: string;
  readonly name: string;
  readonly topic?: string;
  readonly memories?: number;
}

interface Palace {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly rooms?: readonly Room[];
}

interface Found {
  readonly id: string;
  readonly name?: string;
  readonly text?: string;
  readonly labels?: readonly string[];
}

interface Node {
  readonly id: string;
  readonly name?: string;
  readonly text?: string;
  readonly labels?: readonly string[];
  readonly created?: string;
  readonly importance?: number;
  readonly known?: string;
  readonly props?: Record<string, unknown>;
  readonly facts?: readonly {
    readonly id: string;
    readonly label: string;
    readonly direction: string;
    readonly other?: { readonly id: string; readonly name?: string };
  }[];
}

interface Reflection {
  readonly scope?: string;
  readonly nothing?: boolean;
  readonly totals?: Record<string, number>;
  readonly known?: { readonly memories?: number; readonly facts?: number };
  readonly conflicts?: readonly Item[];
  readonly gaps?: readonly Item[];
  readonly stale?: readonly Item[];
  readonly next?: readonly (string | Item)[];
}

interface Item {
  readonly id?: string;
  readonly text?: string;
  readonly why?: string;
}

interface Associated {
  readonly hint?: string;
  readonly rooms?: readonly {
    readonly id?: string;
    readonly name?: string;
    readonly strength?: number;
  }[];
}

interface Timeline {
  readonly timeline?: readonly {
    readonly at?: string;
    readonly kind?: string;
    readonly text?: string;
  }[];
}

interface Engrams {
  readonly engrams?: readonly {
    readonly id?: string;
    readonly members?: readonly unknown[];
    readonly strength?: number;
  }[];
}

interface Health {
  readonly maintain: Answer<{
    readonly health?: {
      readonly nodes?: number;
      readonly edges?: number;
      readonly contradictions?: number;
    };
    readonly duplicates?: readonly unknown[];
    readonly weak?: readonly unknown[];
    readonly superseded?: readonly unknown[];
    readonly consolidation?: readonly unknown[];
    readonly engrams?: {
      readonly weak?: readonly unknown[];
      readonly stale?: readonly unknown[];
      readonly overlapping?: readonly unknown[];
    };
  }>;
  readonly contradictions: Answer<{ readonly contradictions?: readonly Record<string, unknown>[] }>;
}

const itemText = (item: string | Item) =>
  typeof item === "string"
    ? item
    : `${item.text ?? item.id ?? ""}${item.why ? ` (${item.why})` : ""}`;

/** Grafeno's answer as the API passes it on: its text, and its data. */
interface Answer<T> {
  readonly text: string;
  readonly data: T | null;
}

/**
 * Memory (phase E4): the palace's rooms, a room as the agent enters it, a
 * search, and one memory with its facts. It only reads.
 */
export function Memory(props: { act: (run: () => Promise<unknown>) => Promise<void> }) {
  const { act } = props;
  const [palaces, setPalaces] = useState<readonly Palace[] | undefined>();
  const [room, setRoom] = useState<
    | {
        name: string;
        context: string;
        reflection: Reflection | null;
        associated: Associated | null;
      }
    | undefined
  >();
  const [health, setHealth] = useState<Health | undefined>();
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<readonly Found[] | undefined>();
  const [node, setNode] = useState<
    { node: Node; timeline: Timeline | null; engrams: Engrams | null } | undefined
  >();

  useEffect(() => {
    void act(async () => {
      const map = await get<Answer<{ palaces?: Palace[] }>>("/api/memory/palace");
      setPalaces(map.data?.palaces ?? []);
      setHealth(await get<Health>("/api/memory/health"));
    });
  }, [act]);

  const open = (id: string) => {
    void act(async () => {
      const path = `/api/memory/nodes/${encodeURIComponent(id)}`;
      const [answer, timeline, engrams] = await Promise.all([
        get<Answer<Node>>(path),
        get<Answer<Timeline>>(`${path}/timeline`),
        get<Answer<Engrams>>(`${path}/engrams`),
      ]);
      if (answer.data)
        setNode({ node: answer.data, timeline: timeline.data, engrams: engrams.data });
    });
  };

  return (
    <div className="memory">
      <section aria-labelledby="palace-heading">
        <h2 id="palace-heading">The palace</h2>
        {palaces === undefined ? (
          <p role="status">Reading the palace…</p>
        ) : palaces.length === 0 ? (
          <p>No palace yet: the agent makes one when it first remembers something here.</p>
        ) : (
          palaces.map((palace) => (
            <div key={palace.id} className="palace">
              <h3>{palace.name}</h3>
              {palace.description && <p className="muted">{palace.description}</p>}
              <ul>
                {(palace.rooms ?? []).map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      className="run-item"
                      onClick={() => {
                        void act(async () => {
                          const path = `/api/memory/rooms/${encodeURIComponent(r.id)}`;
                          const [entered, reflected, associated] = await Promise.all([
                            get<Answer<{ context?: string }>>(path),
                            get<Answer<Reflection>>(`${path}/reflect`),
                            get<Answer<Associated>>(`${path}/associated`),
                          ]);
                          setRoom({
                            name: r.name,
                            context: entered.data?.context ?? entered.text,
                            reflection: reflected.data,
                            associated: associated.data,
                          });
                        });
                      }}
                    >
                      <span className="run-request">{r.name}</span>
                      <span className="muted">
                        {r.topic ?? ""}
                        {r.memories === undefined ? "" : ` · ${String(r.memories)} memories`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
        {room && (
          <section className="room" aria-labelledby="room-heading">
            <h3 id="room-heading">Room: {room.name}</h3>
            {room.reflection && <ReflectionView reflection={room.reflection} />}
            {room.associated?.rooms && room.associated.rooms.length > 0 && (
              <p>Used with: {room.associated.rooms.map((r) => r.name ?? r.id).join(", ")}</p>
            )}
            <details>
              <summary>What the agent reads when it enters</summary>
              <pre>{room.context}</pre>
            </details>
          </section>
        )}
        {health && <HealthView health={health} />}
        <Upkeep act={act} />
      </section>
      <section aria-labelledby="search-heading">
        <h2 id="search-heading">Search memory</h2>
        <form
          className="search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim() === "") return;
            void act(async () => {
              const answer = await get<Answer<{ results?: Found[] }>>(
                `/api/memory/recall?q=${encodeURIComponent(query.trim())}`,
              );
              setFound(answer.data?.results ?? []);
            });
          }}
        >
          <label htmlFor="memory-query" className="hidden">
            Search memory
          </label>
          <input
            id="memory-query"
            type="search"
            value={query}
            placeholder="What to look for"
            onChange={(e) => {
              setQuery(e.target.value);
            }}
          />
          <button type="submit">Search</button>
        </form>
        {found?.length === 0 && <p>Nothing found.</p>}
        {found && found.length > 0 && (
          <ul>
            {found.map((f) => (
              <li key={f.id}>
                <button
                  type="button"
                  className="run-item"
                  onClick={() => {
                    open(f.id);
                  }}
                >
                  <span className="run-request">{f.name ?? f.id}</span>
                  <span className="muted">
                    {(f.labels ?? []).join(", ")} · {(f.text ?? "").slice(0, 140)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {node && <NodeView shown={node} open={open} />}
      </section>
    </div>
  );
}

function NodeView(props: {
  shown: { node: Node; timeline: Timeline | null; engrams: Engrams | null };
  open: (id: string) => void;
}) {
  const { node, timeline, engrams } = props.shown;
  const { open } = props;
  return (
    <article className="node" aria-labelledby="node-heading">
      <h3 id="node-heading">{node.name ?? node.id}</h3>
      <p className="muted">
        {(node.labels ?? []).join(", ")}
        {node.known ? ` · ${node.known}` : ""}
        {node.created ? ` · since ${node.created}` : ""}
        {node.importance === undefined ? "" : ` · importance ${node.importance.toFixed(2)}`}
      </p>
      {node.text && <p className="node-text">{node.text}</p>}
      {!node.text && typeof node.props?.summary === "string" && (
        <p className="node-text">{node.props.summary}</p>
      )}
      {node.facts && node.facts.length > 0 && (
        <>
          <h4>Facts</h4>
          <ul>
            {node.facts.map((fact) => (
              <li key={fact.id}>
                {fact.direction === "in" ? "← " : "→ "}
                {fact.label}{" "}
                {fact.other && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      if (fact.other) open(fact.other.id);
                    }}
                  >
                    {fact.other.name ?? fact.other.id}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {timeline?.timeline && timeline.timeline.length > 0 && (
        <>
          <h4>How it changed</h4>
          <ol className="timeline">
            {timeline.timeline.map((t, i) => (
              <li key={i}>
                <span className="muted">{t.at}</span> {t.text ?? t.kind}
              </li>
            ))}
          </ol>
        </>
      )}
      <p className="muted">
        {engrams?.engrams && engrams.engrams.length > 0
          ? `In ${String(engrams.engrams.length)} engram${engrams.engrams.length === 1 ? "" : "s"}: used together with other memories.`
          : "Not yet used together with other memories (no engrams)."}
      </p>
    </article>
  );
}

/** What is known about a room and what is not, as Grafeno counts it. */
function ReflectionView(props: { reflection: Reflection }) {
  const { reflection: r } = props;
  const t = r.totals ?? {};
  const lists: [string, readonly (string | Item)[] | undefined][] = [
    ["Conflicts", r.conflicts],
    ["Gaps", r.gaps],
    ["Out of date", r.stale],
    ["To check next", r.next],
  ];
  return (
    <div className="reflection">
      <h4>What is known</h4>
      <p>
        {r.known?.memories ?? 0} memories, {r.known?.facts ?? 0} facts · {t.verified ?? 0} verified
        · {t.unsupported ?? 0} with no source · {t.uncertain ?? 0} uncertain · {t.conflicts ?? 0}{" "}
        conflicts · {t.gaps ?? 0} gaps · {t.stale ?? 0} out of date
      </p>
      {lists.map(([title, items]) =>
        items && items.length > 0 ? (
          <div key={title}>
            <h5>{title}</h5>
            <ul className="plain">
              {items.map((item, i) => (
                <li key={i}>{itemText(item)}</li>
              ))}
            </ul>
          </div>
        ) : null,
      )}
      <p className="muted">
        Counts of what is stored, as agents stated it: not proof that it is true.
      </p>
    </div>
  );
}

/** The memory's health, as Grafeno's maintain and contradictions report it. */
function HealthView(props: { health: Health }) {
  const m = props.health.maintain.data;
  const c = props.health.contradictions.data?.contradictions ?? [];
  const count = (list?: readonly unknown[]) => list?.length ?? 0;
  return (
    <section className="room" aria-labelledby="health-heading">
      <h3 id="health-heading">Health</h3>
      {m ? (
        <ul className="plain">
          <li>
            {m.health?.nodes ?? 0} nodes, {m.health?.edges ?? 0} facts
          </li>
          <li>{count(m.duplicates)} likely duplicates</li>
          <li>{count(m.weak)} weak memories</li>
          <li>{count(m.superseded)} older memories a newer one may replace</li>
          <li>{count(m.consolidation)} groups ready to consolidate</li>
          <li>
            {count(m.engrams?.weak) + count(m.engrams?.stale) + count(m.engrams?.overlapping)}{" "}
            engrams faded or overlapping
          </li>
          <li>{c.length} contradictions on record</li>
        </ul>
      ) : (
        <p>Grafeno did not say.</p>
      )}
      <p className="muted">
        The agent looks after these (/memory in the terminal); this page only shows them.
      </p>
    </section>
  );
}

/** The memory upkeep report, as `/upkeep` gives it: it reports, and changes nothing. */
function Upkeep(props: { act: (run: () => Promise<unknown>) => Promise<void> }) {
  const [text, setText] = useState<string | undefined>();
  return (
    <section aria-labelledby="upkeep-heading">
      <h3 id="upkeep-heading">Upkeep</h3>
      <button
        type="button"
        onClick={() => {
          void props.act(async () => {
            setText((await get<{ text: string }>("/api/memory/upkeep")).text);
          });
        }}
      >
        Report on the memory
      </button>
      {text !== undefined && <pre>{text}</pre>}
    </section>
  );
}
