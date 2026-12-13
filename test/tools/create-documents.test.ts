import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ToolRegistry } from "../../src/agent/tools.js";
import {
  createDocumentTool,
  markdownToWordBody,
  wordDocument,
  workbook,
} from "../../src/tools/create-documents.js";
import { documentText } from "../../src/tools/documents.js";
import { shellNote } from "../../src/tools/command.js";
import { Workspace } from "../../src/tools/workspace.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ga-create-docs-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const signal = new AbortController().signal;

describe("making documents", () => {
  it("writes a Word document from Markdown that reads back", async () => {
    const bytes = wordDocument(
      "# Plan\n\nShip **on Friday** with `npm run build`.\n\n- first\n- second\n\n| Item | Cost |\n|---|---|\n| Tea & cake | 3 |",
      "Release <notes>",
    );
    const parts = unzipSync(bytes);
    expect(Object.keys(parts)).toContain("word/document.xml");
    const xml = strFromU8(parts["word/document.xml"] ?? new Uint8Array());
    expect(xml).toContain('<w:pStyle w:val="Heading1"/>');
    expect(xml).toContain("Release &lt;notes&gt;");
    expect(xml).toContain("<w:tbl>");
    const text = await documentText(bytes, ".docx");
    const all = text.parts.map((p) => p.text).join("\n");
    expect(all).toContain("Plan");
    expect(all).toContain("on Friday");
    expect(all).toContain("Tea & cake");
  });

  it("keeps Markdown's marks as runs, and a code block line by line", () => {
    const body = markdownToWordBody("a **b** *c*\n\n```\nx < y\n```");
    expect(body).toContain("<w:b/>");
    expect(body).toContain("<w:i/>");
    expect(body).toContain("x &lt; y");
  });

  it("writes a workbook: numbers stay numbers, a formula is a formula", async () => {
    const bytes = workbook([
      {
        name: "Sales/2026",
        rows: [
          ["Month", "Total"],
          ["May", 120],
          ["June", 80],
          ["Sum", "=SUM(B2:B3)"],
        ],
      },
      { name: "Notes", rows: [["ok", true]] },
    ]);
    const parts = unzipSync(bytes);
    const sheet = strFromU8(parts["xl/worksheets/sheet1.xml"] ?? new Uint8Array());
    expect(sheet).toContain('<c r="B2"><v>120</v></c>');
    expect(sheet).toContain("<f>SUM(B2:B3)</f>");
    expect(strFromU8(parts["xl/workbook.xml"] ?? new Uint8Array())).toContain('name="Sales 2026"');
    const text = await documentText(bytes, ".xlsx");
    expect(text.parts.map((p) => p.title)).toEqual(["Sheet Sales 2026", "Sheet Notes"]);
    expect(text.parts[0]?.text).toContain("May");
  });

  it("is a tool of the documents group, offered once loaded", async () => {
    const workspace = new Workspace(dir);
    const registry = new ToolRegistry([createDocumentTool(workspace)], () => true);
    expect(registry.tools.map((t) => t.name)).toEqual(["load_tools"]);
    expect(registry.everyTool.map((t) => t.name)).toEqual(["create_document"]);
    const loaded = await registry.call(
      { id: "1", name: "load_tools", input: { group: "documents" } },
      signal,
    );
    expect(loaded.content).toContain("create_document");
    expect(registry.tools.map((t) => t.name)).toEqual(["create_document"]);
    const made = await registry.call(
      { id: "2", name: "create_document", input: { path: "out/report.docx", markdown: "# Hi" } },
      signal,
    );
    expect(made.isError).toBeUndefined();
    expect(made.content).toContain("out/report.docx");
    expect(
      readFileSync(join(dir, "out", "report.docx"))
        .subarray(0, 2)
        .toString(),
    ).toBe("PK");
    const wrong = await registry.call(
      { id: "3", name: "create_document", input: { path: "a.pdf", markdown: "x" } },
      signal,
    );
    expect(wrong.isError).toBe(true);
  });
});

describe("the system and its shell, said to the model", () => {
  it("names the syntax to write for each shell", () => {
    expect(shellNote(["C:/Program Files/Git/bin/bash.exe", "-c"], "win32")).toContain(
      "bash (Git for Windows)",
    );
    expect(shellNote(["C:\\Windows\\system32\\cmd.exe", "/d", "/s", "/c"], "win32")).toContain(
      "cmd syntax",
    );
    expect(shellNote(["pwsh", "-Command"], "win32")).toContain("PowerShell syntax");
    expect(shellNote(["/bin/sh", "-c"], "linux")).toBe(
      "The system is Linux; commands run in POSIX sh: write POSIX shell syntax.",
    );
    expect(shellNote(["/bin/sh", "-c"], "darwin")).toContain("macOS");
  });
});
