import { Box, Text } from "ink";
import { useKeys } from "./core/input.js";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useWheel } from "./mouse.js";
import { matchesQuery, useListRows, windowStart } from "./picker.js";
import type { ModelOption, Provider } from "../providers/types.js";
import { readTeam, teamSetting, type Team } from "../providers/index.js";
import { Spinner } from "./spinner.js";
import { theme } from "./theme.js";
import { Clickable } from "./clicks.js";

export interface TeamPanelProps {
  /** The providers that may work: switched on. */
  readonly providers: readonly Provider[];
  /** The team now (`AGENT_TEAM`); empty: the providers chosen in /connect. */
  readonly setting: string;
  /** With the new setting ("" for none), or nothing on Esc. */
  readonly onDone: (setting: string | undefined) => void;
}

/** A row: a provider with any of its models, or one of its models. */
interface Row {
  readonly key: string;
  readonly provider: Provider;
  readonly model?: ModelOption;
}

/**
 * The workers of orchestrated runs, apart from the leader: providers, each
 * with any of its models or only the ones marked. How many tasks there are
 * is the leader's plan; the team says who may take them.
 */
export function TeamPanel(props: TeamPanelProps): ReactNode {
  const [models, setModels] = useState<ReadonlyMap<string, readonly ModelOption[]> | undefined>();
  const start = useMemo(() => {
    try {
      return readTeam(props.setting) ?? { providers: [], models: {} };
    } catch {
      return { providers: [], models: {} } satisfies Team;
    }
  }, [props.setting]);
  // Marked: "provider" (any of its models) or "provider/model".
  const [marked, setMarked] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        start.providers.flatMap((id) => {
          const list = start.models[id] ?? [];
          return list.length === 0 ? [id] : list.map((m) => `${id}/${m}`);
        }),
      ),
  );
  const [at, setAt] = useState(0);
  const [query, setQuery] = useState("");

  useEffect(() => {
    let live = true;
    void Promise.all(
      props.providers.map(async (p) => {
        const found = await p.models().catch(() => [] as ModelOption[]);
        return [p.id, found.filter((m) => m.id !== "default")] as const;
      }),
    ).then((lists) => {
      if (live) setModels(new Map(lists));
    });
    return () => {
      live = false;
    };
  }, [props.providers]);

  const rows = useMemo<Row[]>(
    () =>
      props.providers.flatMap((p) => [
        { key: p.id, provider: p },
        ...(models?.get(p.id) ?? [])
          .filter((m) =>
            matchesQuery({ id: `${p.id} ${m.id}`, label: `${p.name} ${m.name}` }, query),
          )
          .map((m) => ({ key: `${p.id}/${m.id}`, provider: p, model: m })),
      ]),
    [props.providers, models, query],
  );
  const visible = useListRows(undefined, 14, 18);
  const first = windowStart(at, visible, rows.length);
  useWheel(
    useCallback(
      (direction: number) => {
        setAt((a) => Math.max(0, Math.min(rows.length - 1, a - direction)));
      },
      [rows.length],
    ),
  );
  const toggle = (row: Row | undefined) => {
    if (!row) return;
    setMarked((current) => {
      const next = new Set(current);
      if (next.has(row.key)) next.delete(row.key);
      else {
        next.add(row.key);
        // "Any of its models" and some of them do not go together.
        if (row.model) next.delete(row.provider.id);
        else for (const k of [...next]) if (k.startsWith(`${row.provider.id}/`)) next.delete(k);
      }
      return next;
    });
  };
  const save = () => {
    // In the providers' order, so the first is the run's first provider.
    const ordered: string[] = [];
    for (const p of props.providers) {
      if (marked.has(p.id)) ordered.push(p.id);
      for (const k of marked) if (k.startsWith(`${p.id}/`)) ordered.push(k);
    }
    const team = readTeam(ordered.join(","));
    props.onDone(team ? teamSetting(team) : "");
  };
  useKeys((input, key) => {
    if (key.escape) {
      if (query !== "") {
        setQuery("");
        setAt(0);
      } else props.onDone(undefined);
    } else if (key.upArrow) setAt((a) => Math.max(0, a - 1));
    else if (key.downArrow) setAt((a) => Math.min(rows.length - 1, a + 1));
    else if (key.pageUp) setAt((a) => Math.max(0, a - visible));
    else if (key.pageDown) setAt((a) => Math.min(rows.length - 1, a + visible));
    else if (input === " ") toggle(rows[at]);
    else if (key.return) save();
    else if (key.backspace || key.delete) {
      setQuery((q) => q.slice(0, -1));
      setAt(0);
    } else if (input && !key.ctrl && !key.meta && !key.tab) {
      setQuery((q) => q + input);
      setAt(0);
    }
  });

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.brand} paddingX={1}>
      <Text>
        <Text bold color={theme.brand}>
          Team of orchestrated runs
        </Text>
        <Text dimColor> · search: </Text>
        <Text color={theme.accent}>{query === "" ? "type a name" : query}</Text>
      </Text>
      {models === undefined ? (
        <Box>
          <Spinner />
          <Text dimColor> asking for the models…</Text>
        </Box>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          {props.providers.length === 0 && (
            <Text color={theme.warning}>No provider is switched on: /connect turns one on.</Text>
          )}
          {first > 0 && <Text dimColor> ↑ {String(first)} more</Text>}
          {rows.slice(first, first + visible).map((row, offset) => {
            const index = first + offset;
            const on = index === at;
            return (
              <Clickable
                key={row.key}
                onClick={() => {
                  setAt(index);
                  toggle(row);
                }}
              >
                <Text {...(on ? { color: theme.selected } : {})} bold={on || !row.model}>
                  {on ? "▸ " : "  "}
                  {row.model ? "    " : ""}
                  {marked.has(row.key) ? "[✓]" : "[ ]"}{" "}
                  {row.model ? row.model.name : row.provider.name}
                  {row.model ? null : <Text dimColor> any of its models</Text>}
                </Text>
              </Clickable>
            );
          })}
          {rows.length - first - visible > 0 && (
            <Text dimColor> ↓ {String(rows.length - first - visible)} more</Text>
          )}
        </Box>
      )}
      <Box marginTop={1}>
        <Text dimColor wrap="wrap">
          {marked.size === 0
            ? "Nothing marked: runs use the providers chosen in /connect (or Auto's)."
            : "Only what is marked takes tasks; the leader (/leader) may be of another provider. How many tasks there are is the leader's plan."}
        </Text>
      </Box>
      <Box gap={2}>
        <Text dimColor>type to search · space or click mark ·</Text>
        <Clickable onClick={save}>
          <Text color={theme.accent} underline>
            enter save
          </Text>
        </Clickable>
        <Clickable
          onClick={() => {
            props.onDone(undefined);
          }}
        >
          <Text dimColor underline>
            esc back
          </Text>
        </Clickable>
      </Box>
    </Box>
  );
}
