import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { markdownToAdf, type AdfNode } from "../src/adf.js";

function blocks(markdown: string): AdfNode[] {
  return markdownToAdf(markdown).content;
}

describe("markdownToAdf", () => {
  it("wraps blocks in a version 1 doc", () => {
    const doc = markdownToAdf("# Findings: spike\n\nOne paragraph.");
    assert.equal(doc.type, "doc");
    assert.equal(doc.version, 1);
    assert.deepEqual(
      doc.content.map((node) => node.type),
      ["heading", "paragraph"],
    );
    assert.deepEqual(doc.content[0]?.attrs, { level: 1 });
  });

  it("keeps bold, italic, link, and code marks on the text they cover", () => {
    const [paragraph] = blocks("a **bold** and *soft* [link](https://example.com/x) with `code`");
    const byText = new Map(paragraph?.content?.map((node) => [node.text, node.marks?.map((mark) => mark.type)]));
    assert.deepEqual(byText.get("bold"), ["strong"]);
    assert.deepEqual(byText.get("soft"), ["em"]);
    assert.deepEqual(byText.get("link"), ["link"]);
    assert.deepEqual(byText.get("code"), ["code"]);
    assert.equal(byText.get("a "), undefined);
    const link = paragraph?.content?.find((node) => node.text === "link")?.marks?.[0];
    assert.equal(link?.attrs?.href, "https://example.com/x");
  });

  it("nests lists and puts a paragraph inside every item", () => {
    const [list] = blocks("- one\n  - inner\n- two\n\n1. first\n2. second");
    assert.equal(list?.type, "bulletList");
    const first = list?.content?.[0];
    assert.equal(first?.type, "listItem");
    assert.deepEqual(
      first?.content?.map((node) => node.type),
      ["paragraph", "bulletList"],
    );
    assert.equal(blocks("1. first\n2. second")[0]?.type, "orderedList");
  });

  it("keeps a fenced block's language and drops the trailing newline", () => {
    const [code] = blocks("```ts\nconst a = 1;\n```");
    assert.equal(code?.type, "codeBlock");
    assert.equal(code?.attrs?.language, "ts");
    assert.equal(code?.content?.[0]?.text, "const a = 1;");
  });

  it("builds a table with header cells that hold a paragraph", () => {
    const [table] = blocks("| a | b |\n| - | - |\n| 1 | 2 |");
    assert.equal(table?.type, "table");
    const header = table?.content?.[0]?.content?.[0];
    assert.equal(header?.type, "tableHeader");
    assert.equal(header?.content?.[0]?.type, "paragraph");
    assert.equal(header?.content?.[0]?.content?.[0]?.text, "a");
    const body = table?.content?.[1]?.content?.[1];
    assert.equal(body?.type, "tableCell");
    assert.equal(body?.content?.[0]?.content?.[0]?.text, "2");
  });

  it("renders quotes and rules, and shows raw HTML as text", () => {
    const nodes = blocks("> quoted\n\n---\n\n<script>alert(1)</script>");
    assert.deepEqual(
      nodes.map((node) => node.type),
      ["blockquote", "rule", "paragraph"],
    );
    assert.equal(nodes[2]?.content?.[0]?.text, "<script>alert(1)</script>");
  });

  it("never emits empty text, and an empty document is one empty paragraph", () => {
    assert.deepEqual(markdownToAdf("").content, [{ type: "paragraph", content: [] }]);
    const json = JSON.stringify(markdownToAdf("```\n```\n\n**x**"));
    assert.equal(json.includes('"text":""'), false);
  });
});
