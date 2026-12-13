import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  attachmentNote,
  dropAttachments,
  findAttachment,
  listAttachments,
  safeName,
  saveAttachment,
} from "../src/attachments.js";

let dir: string;
let env: Record<string, string>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ga-attach-"));
  env = { GRAFENO_AGENT_DATA: dir };
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("attached files", () => {
  it("keeps a file per conversation under a safe name, numbering a second of the same name", () => {
    expect(safeName("../../etc/passwd")).toBe("passwd");
    expect(safeName("C:\\Users\\me\\Report <final>.pdf")).toBe("Report _final_.pdf");
    expect(safeName("...")).toBe("file");
    const a = saveAttachment("c1", "photo.png", new Uint8Array([1, 2, 3]), env);
    const b = saveAttachment("c1", "photo.png", new Uint8Array([4]), env);
    expect(a).toMatchObject({ name: "photo.png", type: "image/png", size: 3 });
    expect(b.name).toBe("photo (2).png");
    expect(listAttachments("c1", env).map((f) => f.name)).toEqual(
      ["photo (2).png", "photo.png"].sort(),
    );
    expect(findAttachment("c1", "photo.png", env)?.path).toBe(a.path);
    // A name with folders is only its last part: it never leaves the conversation's folder.
    expect(findAttachment("c1", "../c2/photo.png", env)?.path).toBe(a.path);
    expect(findAttachment("c1", "missing.png", env)).toBeUndefined();
    expect(() => saveAttachment("../x", "a.txt", new Uint8Array([1]), env)).toThrow();
    expect(() => saveAttachment("c1", "empty.txt", new Uint8Array(), env)).toThrow("empty");
  });

  it("tells the model where each file is and which tool opens it, not what it holds", () => {
    const note = attachmentNote([
      { name: "a.png", path: "/d/a.png", type: "image/png", size: 2048 },
      { name: "b.pdf", path: "/d/b.pdf", type: "application/pdf", size: 3 * 1024 * 1024 },
    ]);
    expect(note).toContain("attached 2 files");
    expect(note).toContain("/d/a.png (image/png, 2 KB; an image: read_file shows it to you)");
    expect(note).toContain(
      "/d/b.pdf (application/pdf, 3.0 MB; a document: read_document reads its text)",
    );
    expect(attachmentNote([])).toBe("");
  });

  it("goes with its conversation", () => {
    const saved = saveAttachment("c9", "a.txt", new Uint8Array([1]), env);
    dropAttachments("c9", env);
    expect(existsSync(saved.path)).toBe(false);
  });
});
