import { useEffect } from "react";
import { get } from "./api.js";
import { useRemembered } from "./remembered.js";

interface Totals {
  readonly turns: number;
  readonly unreported: number;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cost: number;
}

interface Row extends Totals {
  readonly key: string;
}

interface Summary {
  readonly days: number;
  readonly total: Totals;
  readonly byProvider: readonly Row[];
  readonly byModel: readonly Row[];
  readonly byProject: readonly Row[];
  readonly bySource: readonly Row[];
  readonly byDay: readonly Row[];
}

const tokensOf = (t: Totals) => t.input + t.output + t.cacheRead + t.cacheWrite;

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

const money = (usd: number) => (usd >= 1 ? `$${usd.toFixed(2)}` : `$${usd.toFixed(4)}`);

/** How a row is measured: tokens where they were reported, else turns. */
function measure(row: Row): { value: number; text: string } {
  const tokens = tokensOf(row);
  if (tokens > 0) return { value: tokens, text: `${formatTokens(tokens)} tokens` };
  return { value: row.turns, text: `${String(row.turns)} turn${row.turns === 1 ? "" : "s"}` };
}

function Bars(props: { rows: readonly Row[]; label: (key: string) => string; title: string }) {
  const rows = props.rows.slice(0, 5);
  // Rows with tokens are compared by tokens; the rest by turns.
  const top = Math.max(1, ...rows.map((r) => measure(r).value));
  return (
    <ul className="usage-bars" aria-label={props.title}>
      {rows.map((row) => {
        const m = measure(row);
        return (
          <li key={row.key}>
            <span className="usage-name" title={props.label(row.key)}>
              {props.label(row.key)}
            </span>
            <span className="usage-bar" aria-hidden="true">
              <span style={{ width: `${String(Math.max(4, (m.value / top) * 100))}%` }} />
            </span>
            <span className="usage-value">
              {m.text}
              {row.cost > 0 ? ` · ${money(row.cost)}` : ""}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The week on the home page: the busiest models and projects, tokens as
 * each provider reported them, and money where a provider bills per token.
 * The same as `grafeno-agent stats`.
 */
export function UsageStats(props: {
  providerName: (id: string) => string;
  projectName: (folder: string) => string;
}) {
  const [summary, setSummary] = useRemembered<Summary>("home.usage");
  useEffect(() => {
    void get<{ usage: Summary }>("/api/usage?days=7").then(
      (read) => {
        setSummary(read.usage);
      },
      () => undefined,
    );
  }, [setSummary]);

  const t = summary?.total;
  const model = (key: string) => {
    const [provider = key, name = ""] = key.split(" · ");
    return `${props.providerName(provider)} · ${name}`;
  };
  const days = summary?.byDay ?? [];
  const dayTop = Math.max(1, ...days.map((d) => measure(d).value));
  return (
    <article className="card usage-card" aria-labelledby="dash-usage">
      <h3 id="dash-usage">This week</h3>
      {t === undefined ? (
        <p role="status">Adding up…</p>
      ) : t.turns === 0 ? (
        <p className="muted">
          Nothing yet. Each turn is counted from now on, as its provider reports it (also{" "}
          <code>grafeno-agent stats</code>).
        </p>
      ) : (
        <>
          <dl className="usage-totals">
            <div>
              <dt>Turns</dt>
              <dd>{t.turns}</dd>
            </div>
            <div>
              <dt>Tokens in</dt>
              <dd title={`${formatTokens(t.cacheRead)} read from cache`}>
                {formatTokens(t.input + t.cacheRead + t.cacheWrite)}
              </dd>
            </div>
            <div>
              <dt>Tokens out</dt>
              <dd>{formatTokens(t.output)}</dd>
            </div>
            <div>
              <dt>Billed per token</dt>
              <dd>{t.cost > 0 ? money(t.cost) : "—"}</dd>
            </div>
          </dl>
          <div className="usage-days" role="img" aria-label="Day by day">
            {days.map((d) => (
              <span key={d.key} title={`${d.key}: ${measure(d).text}`}>
                <span style={{ height: `${String((measure(d).value / dayTop) * 100)}%` }} />
              </span>
            ))}
          </div>
          <div className="usage-columns">
            <section>
              <h4>Models most used</h4>
              <Bars rows={summary?.byModel ?? []} label={model} title="Models most used" />
            </section>
            <section>
              <h4>Projects most worked</h4>
              <Bars
                rows={summary?.byProject ?? []}
                label={(key) => (key === "" ? "No project" : props.projectName(key))}
                title="Projects most worked"
              />
            </section>
            <section>
              <h4>By agent</h4>
              <Bars
                rows={summary?.byProvider ?? []}
                label={props.providerName}
                title="Tokens by agent"
              />
            </section>
          </div>
          {t.unreported > 0 && (
            <p className="muted">
              {t.unreported} turn{t.unreported === 1 ? "" : "s"} came from agents that do not report
              tokens; they are counted as turns.
            </p>
          )}
        </>
      )}
    </article>
  );
}
