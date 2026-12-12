import type { ReactNode } from "react";

/**
 * The Markdown a model writes, as React elements: paragraphs, headings,
 * lists, quotes, fenced code, inline code, bold, italics and links. Never
 * HTML: what the text holds is shown as text, so a reply cannot put markup
 * or script in the page. A link opens only when it is http or https; any
 * other (a local file, `javascript:`) shows as its words.
 */
export function Markdown(props: { text: string }): ReactNode {
  return <>{blocks(props.text)}</>;
}

type Block =
  | { kind: "code"; lang: string; text: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "quote"; text: string }
  | { kind: "paragraph"; text: string };

export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) out.push({ kind: "paragraph", text: paragraph.join("\n") });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const fence = /^\s*(```|~~~)\s*([\w+.-]*)\s*$/.exec(line);
    if (fence) {
      flush();
      const close = fence[1] ?? "```";
      const body: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? "").trimStart().startsWith(close)) {
        body.push(lines[i] ?? "");
        i++;
      }
      out.push({ kind: "code", lang: fence[2] ?? "", text: body.join("\n") });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      out.push({ kind: "heading", level: heading[1]?.length ?? 1, text: heading[2] ?? "" });
      continue;
    }
    const item = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush();
      const ordered = item[2] !== undefined;
      const last = out.at(-1);
      if (last?.kind === "list" && last.ordered === ordered) last.items.push(item[3] ?? "");
      else out.push({ kind: "list", ordered, items: [item[3] ?? ""] });
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      flush();
      const last = out.at(-1);
      if (last?.kind === "quote") last.text += `\n${quote[1] ?? ""}`;
      else out.push({ kind: "quote", text: quote[1] ?? "" });
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    // A line that goes on a list item (indented) joins it.
    const last = out.at(-1);
    if (paragraph.length === 0 && last?.kind === "list" && /^\s+\S/.test(line)) {
      const end = last.items.length - 1;
      last.items[end] = `${last.items[end] ?? ""} ${line.trim()}`;
      continue;
    }
    paragraph.push(line);
  }
  flush();
  return out;
}

function blocks(source: string): ReactNode[] {
  return parseBlocks(source).map((block, i) => {
    switch (block.kind) {
      case "code":
        return (
          <pre key={i} className="code-block" data-lang={block.lang || undefined}>
            <code>{block.text}</code>
          </pre>
        );
      case "heading": {
        // Inside a message, headings are strong lines, not page headings.
        return (
          <p key={i} className={`md-heading h${String(block.level)}`}>
            <strong>{inline(block.text)}</strong>
          </p>
        );
      }
      case "list": {
        const items = block.items.map((text, j) => <li key={j}>{inline(text)}</li>);
        return block.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>;
      }
      case "quote":
        return <blockquote key={i}>{inline(block.text)}</blockquote>;
      case "paragraph":
        return <p key={i}>{inline(block.text)}</p>;
    }
  });
}

const INLINE =
  /(`+)([\s\S]*?[^`])\1(?!`)|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  let key = 0;
  for (const match of text.matchAll(INLINE)) {
    const index = match.index;
    if (index > at) out.push(text.slice(at, index));
    const [whole, , code, bold, bold2, em, label, href] = match;
    if (code !== undefined) out.push(<code key={key++}>{code}</code>);
    else if (bold !== undefined || bold2 !== undefined)
      out.push(<strong key={key++}>{inline(bold ?? bold2 ?? "")}</strong>);
    else if (em !== undefined) out.push(<em key={key++}>{inline(em)}</em>);
    else if (label !== undefined && href !== undefined)
      out.push(
        /^https?:\/\//i.test(href) ? (
          <a key={key++} href={href} target="_blank" rel="noopener noreferrer">
            {inline(label)}
          </a>
        ) : (
          <span key={key++} className="local-link" title={href}>
            {inline(label)}
          </span>
        ),
      );
    else out.push(whole);
    at = index + whole.length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
