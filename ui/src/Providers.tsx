import { useCallback, useEffect, useState } from "react";
import { get, post } from "./api.js";

interface Provider {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly ready: boolean;
  readonly detail: string;
  readonly usage?: {
    readonly limits: readonly {
      readonly label: string;
      readonly used: number;
      readonly resets?: string;
    }[];
    readonly note?: string;
    readonly at: string;
  };
}

interface Session {
  readonly provider: { readonly name: string };
  readonly session: {
    readonly turns: number;
    readonly usage: {
      readonly inputTokens: number;
      readonly outputTokens: number;
      readonly cacheReadTokens: number;
      readonly cacheWriteTokens: number;
    };
    readonly context: { readonly used: number; readonly window?: number } | null;
  };
}

const compact = (n: number) =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(1)}M`
    : n >= 1000
      ? `${(n / 1000).toFixed(1)}k`
      : String(n);

function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60
    ? "just now"
    : s < 3600
      ? `${String(Math.round(s / 60))} min ago`
      : `${String(Math.round(s / 3600))} h ago`;
}

/**
 * Providers (phase E4): each one's switch, whether it is ready, and its
 * plan's windows as the provider reports them, as /usage shows them; and
 * what this session used.
 */
export function Providers(props: { act: (run: () => Promise<unknown>) => Promise<void> }) {
  const { act } = props;
  const [providers, setProviders] = useState<readonly Provider[] | undefined>();
  const [session, setSession] = useState<Session | undefined>();
  const [message, setMessage] = useState("");

  const refresh = useCallback(async () => {
    setProviders(undefined);
    const [listed, state] = await Promise.all([
      get<{ providers: Provider[] }>("/api/providers"),
      get<Session>("/api/state"),
    ]);
    setProviders(listed.providers);
    setSession(state);
  }, []);

  useEffect(() => {
    void act(refresh);
  }, [act, refresh]);

  const toggle = (id: string, enabled: boolean) => {
    // Shown at once; the server's answer and a fresh reading follow.
    setProviders((list) => list?.map((p) => (p.id === id ? { ...p, enabled } : p)));
    void act(async () => {
      const said = await post<{ message: string }>(`/api/providers/${encodeURIComponent(id)}`, {
        enabled,
      });
      await refresh();
      setMessage(said.message);
    });
  };
  // The ones that can work now first; the rest folded, each saying what it needs.
  const ready = providers?.filter((p) => p.ready) ?? [];
  const others = providers?.filter((p) => !p.ready) ?? [];

  return (
    <section className="providers" aria-labelledby="providers-heading">
      <h2 id="providers-heading">Providers and usage</h2>
      <div className="buttons start">
        <button
          type="button"
          onClick={() => {
            void act(refresh);
          }}
        >
          Ask again
        </button>
      </div>
      <p className="status" role="status">
        {providers === undefined ? "Asking each provider…" : message}
      </p>
      {ready.map((provider) => (
        <ProviderCard key={provider.id} provider={provider} toggle={toggle} />
      ))}
      {others.length > 0 && (
        <details className="others">
          <summary>Not ready here ({others.length})</summary>
          {others.map((provider) => (
            <ProviderCard key={provider.id} provider={provider} toggle={toggle} />
          ))}
        </details>
      )}
      {session && (
        <article className="provider" aria-labelledby="session-usage">
          <h3 id="session-usage">This session ({session.provider.name})</h3>
          <p>
            {session.session.turns} turn{session.session.turns === 1 ? "" : "s"} · input{" "}
            {compact(session.session.usage.inputTokens)} · cache{" "}
            {compact(session.session.usage.cacheReadTokens)} read,{" "}
            {compact(session.session.usage.cacheWriteTokens)} written · output{" "}
            {compact(session.session.usage.outputTokens)}
          </p>
          {session.session.context && (
            <p>
              Context {compact(session.session.context.used)}
              {session.session.context.window
                ? ` of ${compact(session.session.context.window)}`
                : ""}{" "}
              tokens
            </p>
          )}
        </article>
      )}
    </section>
  );
}

function ProviderCard(props: {
  provider: Provider;
  toggle: (id: string, enabled: boolean) => void;
}) {
  const { provider } = props;
  return (
    <article key={provider.id} className="provider" aria-labelledby={`p-${provider.id}`}>
      <h3 id={`p-${provider.id}`}>{provider.name}</h3>
      <label className="check">
        <input
          type="checkbox"
          role="switch"
          checked={provider.enabled}
          onChange={(e) => {
            props.toggle(provider.id, e.target.checked);
          }}
        />
        Switched on
      </label>
      <p>
        <span className={`badge ${provider.ready ? "completed" : "failed"}`}>
          {provider.ready ? "ready" : "not ready"}
        </span>{" "}
        {provider.detail}
      </p>
      {provider.usage ? (
        <div className="usage">
          {provider.usage.note && <p>{provider.usage.note}</p>}
          {provider.usage.limits.map((limit) => (
            <div className="limit" key={limit.label}>
              <label>
                <span>{limit.label}</span>
                <meter min={0} max={1} low={0.7} high={0.9} optimum={0} value={limit.used} />
                <span>{Math.round(limit.used * 100)}%</span>
              </label>
              {limit.resets && <span className="muted"> resets {limit.resets}</span>}
            </div>
          ))}
          <p className="muted">As the provider reports it, {ago(provider.usage.at)}.</p>
        </div>
      ) : (
        provider.ready && <p className="muted">The provider did not say its usage.</p>
      )}
    </article>
  );
}
