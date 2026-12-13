/**
 * Making documents the user opens in an office suite: a Word document from
 * Markdown, an Excel workbook from rows. Written as plain Office Open XML
 * (a zip of XML parts), with no program or service. Text formats (Markdown,
 * HTML, CSV, JSON, SVG images) need no tool of their own: write_file makes them.
 */
import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, extname } from "node:path";
import { strToU8, zipSync } from "fflate";
import type { Tool } from "../agent/tools.js";
import { pathPermission } from "./files.js";
import type { Workspace } from "./workspace.js";

const esc = (text: string): string =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    // Characters XML 1.0 does not allow.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";

function zip(parts: Record<string, string>): Uint8Array {
  return zipSync(
    Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, strToU8(text)])),
    { level: 6 },
  );
}

// ---- Word ----

/** A run of text with Markdown's inline marks: **bold**, *italic*, `code`. */
function runs(text: string): string {
  const out: string[] = [];
  const pattern = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*\s][^*]*\*|_[^_\s][^_]*_|`[^`]+`)/g;
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > at) out.push(run(text.slice(at, match.index), ""));
    const token = match[0];
    if (token.startsWith("**") || token.startsWith("__"))
      out.push(run(token.slice(2, -2), "<w:b/>"));
    else if (token.startsWith("`")) {
      out.push(run(token.slice(1, -1), '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>'));
    } else out.push(run(token.slice(1, -1), "<w:i/>"));
    at = match.index + token.length;
  }
  if (at < text.length) out.push(run(text.slice(at), ""));
  return out.join("");
}

const run = (text: string, props: string): string =>
  `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;

const paragraph = (text: string, style?: string, indent = 0): string =>
  `<w:p>${style || indent ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${indent ? `<w:ind w:left="${String(indent)}" w:hanging="280"/>` : ""}</w:pPr>` : ""}${runs(text)}</w:p>`;

function table(rows: string[][]): string {
  const cells = (row: string[], header: boolean) =>
    row
      .map((cell) => `<w:tc><w:p>${header ? run(cell, "<w:b/>") : runs(cell)}</w:p></w:tc>`)
      .join("");
  const border = (side: string) => `<w:${side} w:val="single" w:sz="4" w:color="999999"/>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(border).join("")}</w:tblBorders></w:tblPr>${rows.map((row, i) => `<w:tr>${cells(row, i === 0)}</w:tr>`).join("")}</w:tbl><w:p/>`;
}

/** Markdown (headings, lists, tables, quotes, code, inline marks) as a Word body. */
export function markdownToWordBody(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const body: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length > 0) body.push(paragraph(para.join(" ")));
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (line.trim() === "") {
      flush();
    } else if (line.startsWith("```")) {
      flush();
      for (i++; i < lines.length && !(lines[i] ?? "").startsWith("```"); i++) {
        body.push(`<w:p><w:pPr><w:pStyle w:val="Code"/></w:pPr>${run(lines[i] ?? "", "")}</w:p>`);
      }
    } else if (heading) {
      flush();
      const level = Math.min(3, heading[1]?.length ?? 1);
      body.push(paragraph(heading[2] ?? "", `Heading${String(level)}`));
    } else if (/^\s*[-*+]\s+/.test(line)) {
      flush();
      const depth = Math.floor((/^\s*/.exec(line)?.[0].length ?? 0) / 2);
      body.push(paragraph(`• ${line.replace(/^\s*[-*+]\s+/, "")}`, undefined, 360 + depth * 360));
    } else if (/^\s*\d+[.)]\s+/.test(line)) {
      flush();
      body.push(paragraph(line.trim(), undefined, 360));
    } else if (line.startsWith(">")) {
      flush();
      body.push(paragraph(line.replace(/^>\s?/, ""), "Quote"));
    } else if (/^\s*\|/.test(line)) {
      flush();
      const rows: string[][] = [];
      for (; i < lines.length && /^\s*\|/.test(lines[i] ?? ""); i++) {
        const row = (lines[i] ?? "").trim().replace(/^\||\|$/g, "");
        if (/^[\s|:-]+$/.test(row)) continue; // The line under the header.
        rows.push(row.split("|").map((c) => c.trim()));
      }
      i--;
      body.push(table(rows));
    } else if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
      flush();
      body.push(
        '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:color="999999"/></w:pBdr></w:pPr></w:p>',
      );
    } else {
      para.push(line.trim());
    }
  }
  flush();
  return body.join("");
}

const STYLES = `${XML}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:sz w:val="48"/><w:b/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="160" w:after="80"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="567"/></w:pPr><w:rPr><w:i/><w:color w:val="555555"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="20"/></w:rPr></w:style>
</w:styles>`;

export function wordDocument(markdown: string, title?: string): Uint8Array {
  const body = `${title ? paragraph(title, "Title") : ""}${markdownToWordBody(markdown)}`;
  return zip({
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    "word/styles.xml": STYLES,
    "word/document.xml": `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  });
}

// ---- Excel ----

export interface Sheet {
  readonly name: string;
  readonly rows: readonly (readonly (string | number | boolean | null)[])[];
}

function column(n: number): string {
  let s = "";
  for (let i = n + 1; i > 0; i = Math.floor((i - 1) / 26))
    s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
}

function sheetXml(sheet: Sheet): string {
  const rows = sheet.rows.map((row, r) => {
    const cells = row.map((value, c) => {
      const ref = `${column(c)}${String(r + 1)}`;
      const bold = r === 0 ? ' s="1"' : "";
      if (value === null || value === "") return "";
      if (typeof value === "number" && Number.isFinite(value)) {
        return `<c r="${ref}"${bold}><v>${String(value)}</v></c>`;
      }
      if (typeof value === "boolean")
        return `<c r="${ref}" t="b"${bold}><v>${value ? "1" : "0"}</v></c>`;
      const text = String(value);
      // A formula, as a spreadsheet takes one: "=SUM(B2:B9)".
      if (text.startsWith("=") && text.length > 1) {
        return `<c r="${ref}"${bold}><f>${esc(text.slice(1))}</f></c>`;
      }
      return `<c r="${ref}" t="inlineStr"${bold}><is><t xml:space="preserve">${esc(text)}</t></is></c>`;
    });
    return `<row r="${String(r + 1)}">${cells.join("")}</row>`;
  });
  const widths = Array.from({ length: Math.max(0, ...sheet.rows.map((r) => r.length)) }, (_, c) =>
    Math.min(60, Math.max(8, ...sheet.rows.map((r) => String(r[c] ?? "").length + 2))),
  );
  const cols = widths.length
    ? `<cols>${widths.map((w, c) => `<col min="${String(c + 1)}" max="${String(c + 1)}" width="${String(w)}" customWidth="1"/>`).join("")}</cols>`
    : "";
  return `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols}<sheetData>${rows.join("")}</sheetData></worksheet>`;
}

export function workbook(sheets: readonly Sheet[]): Uint8Array {
  const names = new Set<string>();
  const named = sheets.map((s, i) => {
    let name =
      s.name
        .replace(/[[\]:*?/\\]/g, " ")
        .trim()
        .slice(0, 31) || `Sheet${String(i + 1)}`;
    while (names.has(name.toLowerCase())) name = `${name.slice(0, 28)} ${String(i + 1)}`;
    names.add(name.toLowerCase());
    return { ...s, name };
  });
  const parts: Record<string, string> = {
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${named.map((_, i) => `<Override PartName="/xl/worksheets/sheet${String(i + 1)}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets>${named.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${String(i + 1)}" r:id="rId${String(i + 1)}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `${XML}<Relationships xmlns="${PKG_REL}">${named.map((_, i) => `<Relationship Id="rId${String(i + 1)}" Type="${REL}/worksheet" Target="worksheets/sheet${String(i + 1)}.xml"/>`).join("")}<Relationship Id="rId${String(named.length + 1)}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `${XML}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>`,
  };
  named.forEach((s, i) => {
    parts[`xl/worksheets/sheet${String(i + 1)}.xml`] = sheetXml(s);
  });
  return zip(parts);
}

// ---- The tool ----

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** Reads the sheets the model sent, as far as they are sheets. */
function sheetsOf(value: unknown): Sheet[] {
  if (!Array.isArray(value)) return [];
  const cell = (c: unknown): string | number | boolean | null =>
    typeof c === "number" || typeof c === "boolean" || c === null
      ? c
      : typeof c === "string"
        ? c
        : JSON.stringify(c);
  return (value as unknown[]).flatMap((s, i): Sheet[] => {
    if (typeof s !== "object" || s === null) return [];
    const { name, rows } = s as { name?: unknown; rows?: unknown };
    if (!Array.isArray(rows)) return [];
    return [
      {
        name: typeof name === "string" ? name : `Sheet${String(i + 1)}`,
        rows: (rows as unknown[]).map((r) =>
          Array.isArray(r) ? (r as unknown[]).map(cell) : [cell(r)],
        ),
      },
    ];
  });
}

export function createDocumentTool(workspace: Workspace): Tool {
  return {
    name: "create_document",
    group: "documents",
    description:
      "Makes a Word document (.docx) from Markdown (headings, lists, tables, quotes, code, **bold**, *italic*), or an Excel workbook (.xlsx) from sheets of rows (the first row bold; numbers stay numbers; a text starting with = is a formula). The user is asked first. For Markdown, HTML, CSV, JSON or an SVG image, use write_file.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "The file to make, ending in .docx or .xlsx." },
        title: { type: "string", description: "A .docx's title, above its text." },
        markdown: { type: "string", description: "A .docx's text, in Markdown." },
        sheets: {
          type: "array",
          description:
            'An .xlsx\'s sheets: [{"name": "Sales", "rows": [["Month", "Total"], ["May", 120]]}].',
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              rows: { type: "array", items: { type: "array" } },
            },
            required: ["rows"],
          },
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    writes: true,
    permission: (input) =>
      pathPermission(
        workspace,
        str(input.path),
        { permission: "ask", reason: "it writes a file" },
        true,
      ),
    describe: (input) => {
      const path = str(input.path);
      return extname(path).toLowerCase() === ".xlsx"
        ? `make ${path} (${String(sheetsOf(input.sheets).length)} sheets)`
        : `make ${path} (${String(str(input.markdown).split("\n").length)} lines of text)`;
    },
    run: async (input) => {
      const path = str(input.path);
      const kind = extname(path).toLowerCase();
      let bytes: Uint8Array;
      if (kind === ".docx") {
        if (str(input.markdown).trim() === "" && str(input.title).trim() === "") {
          throw new Error("Give the document's text in markdown.");
        }
        bytes = wordDocument(str(input.markdown), str(input.title).trim() || undefined);
      } else if (kind === ".xlsx") {
        const sheets = sheetsOf(input.sheets);
        if (sheets.length === 0) throw new Error("Give at least one sheet with its rows.");
        bytes = workbook(sheets);
      } else {
        throw new Error("The path ends in .docx or .xlsx; other formats are text: use write_file.");
      }
      const { absolute, relative } = await workspace.resolve(path);
      const existed = await stat(absolute).then(
        () => true,
        () => false,
      );
      await mkdir(dirname(absolute), { recursive: true });
      await writeFile(absolute, bytes);
      return `${existed ? "Replaced" : "Made"} ${relative} (${String(Math.ceil(bytes.length / 1024))} KB). read_document reads it back.`;
    },
  };
}
