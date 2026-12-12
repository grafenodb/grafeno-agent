import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown, parseBlocks } from "../../ui/src/markdown.js";

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));

describe("a reply's Markdown", () => {
  it("shows paragraphs, inline code, bold, italics and lists", () => {
    expect(html("Use `write_file` to **create** it, *now*.")).toBe(
      "<p>Use <code>write_file</code> to <strong>create</strong> it, <em>now</em>.</p>",
    );
    expect(html("Steps:\n\n1. Read\n2. Write\n\n- a\n- b")).toBe(
      "<p>Steps:</p><ol><li>Read</li><li>Write</li></ol><ul><li>a</li><li>b</li></ul>",
    );
  });

  it("keeps a fenced block as it is, Markdown and all", () => {
    expect(html("```js\nconst a = `x` * 2;\n**no**\n```")).toBe(
      '<pre class="code-block" data-lang="js"><code>const a = `x` * 2;\n**no**</code></pre>',
    );
  });

  it("never lets a reply put markup in the page", () => {
    const shown = html('<img src=x onerror="alert(1)"> and <script>alert(2)</script>');
    expect(shown).not.toContain("<img");
    expect(shown).not.toContain("<script");
    expect(shown).toContain("&lt;img");
  });

  it("opens only web links; a local file or a script link shows as its words", () => {
    expect(html("[docs](https://example.com/a)")).toBe(
      '<p><a href="https://example.com/a" target="_blank" rel="noopener noreferrer">docs</a></p>',
    );
    expect(html("[ui-check.txt](D:/Codes/ui-check.txt)")).toBe(
      '<p><span class="local-link" title="D:/Codes/ui-check.txt">ui-check.txt</span></p>',
    );
    expect(html("[click](javascript:alert(1))")).not.toContain("href");
  });

  it("joins a list item's indented next line, and reads headings and quotes", () => {
    expect(parseBlocks("- one\n  more\n# Title\n> said")).toEqual([
      { kind: "list", ordered: false, items: ["one more"] },
      { kind: "heading", level: 1, text: "Title" },
      { kind: "quote", text: "said" },
    ]);
  });
});
