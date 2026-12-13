/**
 * What the agent can be given beyond its own tools, for the web: skills,
 * MCP servers (connectors) and plugins. Each change runs the same command
 * the command line has (`skills`, `mcp`, `plugins`), so both say the same.
 */
import { homedir } from "node:os";
import { loadMcpConfig, mcpConfigPath } from "../mcp/config.js";
import { enabledPluginIds, KNOWN_PLUGINS } from "../plugins/index.js";
import { runSkillsQuietly } from "../skills/cli.js";
import { findSkills, skillRoots } from "../skills/skills.js";
import { mcpCommand } from "./mcp-command.js";
import { pluginsCommand } from "./plugins-command.js";
import { skillsCommand } from "./skills-command.js";

export interface ExtensionsView {
  readonly skills: readonly {
    readonly name: string;
    readonly description: string;
    readonly scope: "project" | "user";
    readonly location: string;
  }[];
  readonly skillProblems: readonly string[];
  readonly servers: readonly {
    readonly name: string;
    readonly where: string;
    readonly disabled: boolean;
  }[];
  readonly serverProblems: readonly string[];
  readonly plugins: readonly {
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

export interface Extensions {
  list(cwd: string): Promise<ExtensionsView>;
  /** Runs `grafeno-agent <kind> <args…>` in a folder: its exit code and what it said. */
  run(
    kind: "skills" | "mcp" | "plugins",
    args: readonly string[],
    cwd: string,
  ): Promise<{ code: number; lines: string[] }>;
}

export function realExtensions(env: Record<string, string | undefined> = process.env): Extensions {
  const home = () => env.AGENT_SKILLS_HOME?.trim() || homedir();
  return {
    async list(cwd) {
      const scan = findSkills(skillRoots(cwd, home()));
      const mcp = loadMcpConfig(mcpConfigPath(env));
      const plugins = await Promise.all(
        Object.entries(KNOWN_PLUGINS).map(async ([id, make]) => {
          const plugin = make(env);
          const status = await plugin.status().catch(() => ({
            ready: false,
            detail: "Could not be checked.",
          }));
          return {
            id,
            name: plugin.name,
            description: plugin.description,
            enabled: enabledPluginIds(env).includes(id),
            ready: status.ready,
            detail: status.detail,
            connect: plugin.connect,
            terms: plugin.terms,
          };
        }),
      );
      return {
        skills: scan.skills.map((s) => ({
          name: s.name,
          description: s.description,
          scope: s.scope,
          location: s.location,
        })),
        skillProblems: scan.problems,
        servers: Object.entries(mcp.servers).map(([name, server]) => ({
          name,
          where: server.url ?? [server.command, ...(server.args ?? [])].join(" "),
          disabled: server.disabled === true,
        })),
        serverProblems: mcp.problems,
        plugins,
      };
    },
    async run(kind, args, cwd) {
      const lines: string[] = [];
      const say = (line: string) => {
        lines.push(line);
      };
      const code =
        kind === "skills"
          ? await skillsCommand(args, {
              cwd,
              say,
              home: home(),
              run: (a, where) => runSkillsQuietly(a, where, say),
            })
          : kind === "mcp"
            ? await mcpCommand(args, { say, env })
            : await pluginsCommand(args, { say, env });
      return { code, lines };
    },
  };
}
