import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mcpCommand } from "../../src/app/mcp-command.js";
import { saveMcpServer } from "../../src/mcp/config.js";
import { extensionArgs } from "../../src/web/api.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ga-ext-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("extensions asked from the web", () => {
  it("become the command line's own arguments, each value checked", () => {
    expect(
      extensionArgs("skills", {
        action: "add",
        source: "vercel-labs/skills",
        skill: "pdf",
        global: true,
      }),
    ).toEqual({
      kind: "skills",
      args: ["add", "vercel-labs/skills", "--skill", "pdf", "-g"],
    });
    expect(extensionArgs("skills", { action: "add", source: "a b; rm -rf" })).toBeTypeOf("string");
    expect(extensionArgs("skills", { action: "remove", name: "pdf" })).toEqual({
      kind: "skills",
      args: ["remove", "pdf"],
    });
    expect(
      extensionArgs("mcp", {
        action: "add",
        name: "files",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "C:/docs"],
        env: ["TOKEN=${MY_TOKEN}", "not a pair"],
      }),
    ).toEqual({
      kind: "mcp",
      args: [
        "add",
        "files",
        "--env",
        "TOKEN=${MY_TOKEN}",
        "--",
        "npx",
        "-y",
        "@modelcontextprotocol/server-filesystem",
        "C:/docs",
      ],
    });
    expect(
      extensionArgs("mcp", { action: "add", name: "web", url: "https://mcp.example.com/mcp" }),
    ).toEqual({
      kind: "mcp",
      args: ["add", "web", "--url", "https://mcp.example.com/mcp"],
    });
    expect(extensionArgs("mcp", { action: "add", name: "web", url: "file:///etc" })).toBeTypeOf(
      "string",
    );
    expect(extensionArgs("mcp", { action: "check" })).toEqual({ kind: "mcp", args: ["list"] });
    expect(extensionArgs("plugins", { action: "enable", id: "github" })).toEqual({
      kind: "plugins",
      args: ["enable", "github"],
    });
    expect(extensionArgs("plugins", { action: "enable", id: "../x" })).toBeTypeOf("string");
    expect(extensionArgs("other", {})).toBeTypeOf("string");
  });

  it("turns an MCP server off and on again, keeping it", async () => {
    const path = join(dir, "mcp.json");
    saveMcpServer("files", { command: "npx", args: ["server"] }, path);
    const said: string[] = [];
    const say = (line: string) => said.push(line);
    expect(await mcpCommand(["disable", "files"], { say, path })).toBe(0);
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
      mcpServers: { files: { command: "npx", disabled: true } },
    });
    expect(await mcpCommand(["enable", "files"], { say, path })).toBe(0);
    expect(
      (JSON.parse(readFileSync(path, "utf8")) as { mcpServers: { files: { disabled?: boolean } } })
        .mcpServers.files.disabled,
    ).toBeUndefined();
    expect(await mcpCommand(["disable", "grafeno"], { say, path })).toBe(2);
    expect(await mcpCommand(["enable", "nope"], { say, path })).toBe(1);
  });
});
