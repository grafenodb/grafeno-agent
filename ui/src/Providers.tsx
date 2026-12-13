import { useCallback, useEffect, useRef, useState } from "react";
import { get, post } from "./api.js";
import { useRemembered } from "./remembered.js";
import { PROBLEM_LABELS, useProviderChecks, type ProviderEntry } from "./provider-checks.js";

type Provider = ProviderEntry;

interface Mode {
  readonly auto: boolean;
  readonly members: readonly string[];
  readonly models: Readonly<Record<string, readonly string[]>>;
}

/** Only which provider the conversation uses: its card's "Use for chat" is then done. */
interface Session {
  readonly provider: { readonly id: string; readonly name: string };
}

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
 * plan's windows as the provider reports them, as /usage shows them.
 */
export function Providers(props: {
  act: (run: () => Promise<unknown>) => Promise<void>;
  reload: () => Promise<void>;
}) {
  const { act, reload } = props;
  const checks = useProviderChecks();
  const [shown, setShown] = useState<readonly Provider[] | undefined>();
  // The switch moves at once; the next listing replaces it.
  const providers = shown ?? checks.providers;
  const setProviders = setShown;
  const [session, setSession] = useRemembered<Session>("providers.session");
  const [mode, setMode] = useRemembered<Mode>("providers.mode");
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");

  const recheck = checks.refresh;
  const refresh = useCallback(
    async (fresh = false) => {
      const [state, chosenMode] = await Promise.all([
        get<Session>("/api/state"),
        get<Mode>("/api/mode").catch(() => undefined),
        recheck(fresh),
      ]);
      setShown(undefined);
      setSession(state);
      setMode(chosenMode);
    },
    [recheck],
  );

  useEffect(() => {
    void act(refresh);
  }, [act, refresh]);

  const toggle = (id: string, enabled: boolean) => {
    // Shown at once; the server's answer and a fresh reading follow.
    setProviders((providers ?? []).map((p) => (p.id === id ? { ...p, enabled } : p)));
    void act(async () => {
      const said = await post<{ message: string }>(`/api/providers/${encodeURIComponent(id)}`, {
        enabled,
      });
      await refresh();
      await reload();
      setMessage(said.message);
    });
  };
  const change = (path: string, body: Record<string, unknown>) => {
    void act(async () => {
      await post(path, body);
      await refresh();
      await reload();
    });
  };
  const term = query.trim().toLowerCase();
  const filtered =
    providers?.filter((p) => `${p.name} ${p.id} ${p.detail ?? ""}`.toLowerCase().includes(term)) ??
    [];
  // Ready ones first, the others folded. Where each goes is decided once,
  // when it is first known (switched off, ready or not); switching one
  // afterwards does not move it, so the list does not jump under the
  // pointer. Refresh sorts them again.
  const groups = useRef(new Map<string, "ready" | "other">());
  for (const p of providers ?? []) {
    if (groups.current.has(p.id)) continue;
    if (!p.enabled || p.ready === false) groups.current.set(p.id, "other");
    else if (p.ready) groups.current.set(p.id, "ready");
  }
  const ready = filtered.filter((p) => groups.current.get(p.id) !== "other");
  const others = filtered.filter((p) => groups.current.get(p.id) === "other");
  // The folded part stays as the person left it; a search opens it while it lasts.
  const [othersOpen, setOthersOpen] = useState(false);

  return (
    <section className="providers" aria-labelledby="providers-heading">
      <div className="providers-head">
        <div>
          <h2 id="providers-heading">Providers and usage</h2>
          <p className="muted">Choose who may answer and who Auto may use.</p>
        </div>
        <div className="buttons start">
          <button
            type="button"
            onClick={() => {
              groups.current.clear();
              void act(() => refresh(true));
            }}
          >
            Refresh
          </button>
        </div>
      </div>
      <div className="providers-toolbar">
        <label className="provider-search">
          <span className="hidden">Search providers</span>
          <input
            type="search"
            value={query}
            placeholder="Search providers…"
            onChange={(e) => {
              setQuery(e.target.value);
            }}
          />
        </label>
        <label className="switch-line">
          <span>Auto mode</span>
          <input
            type="checkbox"
            role="switch"
            disabled={!mode}
            checked={mode?.auto ?? false}
            onChange={(e) => {
              if (!mode) return;
              setMode({ ...mode, auto: e.target.checked });
              change("/api/mode", { auto: e.target.checked });
            }}
          />
        </label>
      </div>
      <p className="status" role="status">
        {providers === undefined ? "Listing the providers…" : message}
      </p>
      <ul className="provider-list" aria-label="Providers">
        {ready.map((provider) => (
          <ProviderRow
            key={provider.id}
            provider={provider}
            toggle={toggle}
            mode={mode}
            active={session?.provider.id === provider.id}
            change={change}
            setMessage={setMessage}
          />
        ))}
      </ul>
      {others.length > 0 && (
        <details
          className="others"
          open={term ? true : othersOpen}
          onToggle={(e) => {
            if (!term) setOthersOpen(e.currentTarget.open);
          }}
        >
          <summary>Not ready here ({others.length})</summary>
          <ul className="provider-list" aria-label="Providers not ready here">
            {others.map((provider) => (
              <ProviderRow
                key={provider.id}
                provider={provider}
                toggle={toggle}
                mode={mode}
                active={session?.provider.id === provider.id}
                change={change}
                setMessage={setMessage}
              />
            ))}
          </ul>
        </details>
      )}
      {providers && filtered.length === 0 && (
        <p className="muted">No providers match this search.</p>
      )}
    </section>
  );
}

/** One provider in the list: name and state on the left, its switches on the right. */
function ProviderRow(props: {
  provider: Provider;
  toggle: (id: string, enabled: boolean) => void;
  mode: Mode | undefined;
  active: boolean;
  change: (path: string, body: Record<string, unknown>) => void;
  setMessage: (message: string) => void;
}) {
  const { provider, mode } = props;
  const [models, setModels] = useState<readonly { id: string; name: string }[]>([]);
  const member = mode?.members.includes(provider.id) ?? false;
  useEffect(() => {
    if (!member) return;
    void get<{ models: { id: string; name: string }[] }>(
      `/api/providers/${encodeURIComponent(provider.id)}/models`,
    ).then(
      (read) => {
        setModels(read.models);
      },
      () => undefined,
    );
  }, [member, provider.id]);
  const selected = mode?.models[provider.id];
  return (
    <li
      className={`provider${provider.enabled ? "" : " off"}`}
      aria-labelledby={`p-${provider.id}`}
    >
      <div className="provider-main">
        <div className="provider-title">
          <h3 id={`p-${provider.id}`}>{provider.name}</h3>
          {provider.ready === undefined ? (
            <span className="badge" aria-live="polite">
              checking…
            </span>
          ) : (
            <span
              className={`badge ${provider.ready && provider.problem !== "quota" ? "completed" : "failed"}`}
            >
              {provider.problem
                ? PROBLEM_LABELS[provider.problem]
                : provider.ready
                  ? "ready"
                  : "not ready"}
            </span>
          )}
        </div>
        <p className="muted provider-detail" title={provider.detail}>
          {provider.ready === undefined
            ? "Asking whether it is installed, signed in and has room…"
            : provider.detail}
        </p>
      </div>
      <div className="provider-controls">
        <label className="switch-line">
          <span>Switched on</span>
          <input
            type="checkbox"
            role="switch"
            checked={provider.enabled}
            onChange={(e) => {
              props.toggle(provider.id, e.target.checked);
            }}
          />
        </label>
        {mode && (
          <label className="switch-line">
            <span>Use in Auto</span>
            <input
              type="checkbox"
              role="switch"
              checked={member}
              onChange={(e) => {
                props.change("/api/mode", {
                  members: e.target.checked
                    ? [...mode.members, provider.id]
                    : mode.members.filter((id) => id !== provider.id),
                });
              }}
            />
          </label>
        )}
        {mode && (
          <button
            type="button"
            disabled={!provider.ready || (props.active && !mode.auto)}
            onClick={() => {
              props.change("/api/model", { provider: provider.id });
            }}
          >
            Use for chat
          </button>
        )}
      </div>
      {member && models.length > 0 && (
        <details className="provider-models">
          <summary>Models Auto may use</summary>
          <div className="model-switches">
            {models.map((model) => {
              const on = selected === undefined || selected.includes(model.id);
              return (
                <label key={model.id} className="switch-line">
                  <span>{model.name}</span>
                  <input
                    type="checkbox"
                    role="switch"
                    checked={on}
                    onChange={() => {
                      if (!mode) return;
                      const next = on
                        ? models
                            .map((m) => m.id)
                            .filter(
                              (id) =>
                                id !== model.id &&
                                (selected === undefined || selected.includes(id)),
                            )
                        : [...selected, model.id];
                      if (next.length === 0) {
                        props.setMessage(
                          "Keep at least one model in Auto, or switch this provider off.",
                        );
                        return;
                      }
                      props.change("/api/mode", {
                        models: { ...mode.models, [provider.id]: next },
                      });
                    }}
                  />
                </label>
              );
            })}
          </div>
        </details>
      )}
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
        provider.ready && <p className="muted usage">The provider did not say its usage.</p>
      )}
    </li>
  );
}
