import MarkdownIt from "markdown-it";

/**
 * Markdown to Atlassian Document Format, the only body Jira Cloud's v3 comment
 * API accepts. Covers what findings documents use: headings, paragraphs, lists,
 * code, quotes, rules, tables, and bold, italic, code, and link marks. Raw HTML
 * is off, so it arrives as plain text. Images become their alt text.
 */

interface Mark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface AdfNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
  text?: string;
  marks?: Mark[];
}

export interface AdfDoc {
  version: 1;
  type: "doc";
  content: AdfNode[];
}

type Token = ReturnType<InstanceType<typeof MarkdownIt>["parse"]>[number];

const md = new MarkdownIt({ html: false, linkify: false });

const BLOCK_OPEN: Record<string, (token: Token) => AdfNode> = {
  paragraph_open: () => ({ type: "paragraph", content: [] }),
  heading_open: (token) => ({ type: "heading", attrs: { level: Number(token.tag.slice(1)) }, content: [] }),
  bullet_list_open: () => ({ type: "bulletList", content: [] }),
  ordered_list_open: () => ({ type: "orderedList", content: [] }),
  list_item_open: () => ({ type: "listItem", content: [] }),
  blockquote_open: () => ({ type: "blockquote", content: [] }),
  table_open: () => ({ type: "table", content: [] }),
  tr_open: () => ({ type: "tableRow", content: [] }),
  // A cell holds block content, and markdown puts bare inline text in it.
  th_open: () => ({ type: "tableHeader", content: [{ type: "paragraph", content: [] }] }),
  td_open: () => ({ type: "tableCell", content: [{ type: "paragraph", content: [] }] }),
};

const BLOCK_CLOSE = new Set(
  ["paragraph", "heading", "bullet_list", "ordered_list", "list_item", "blockquote", "table", "tr", "th", "td"].map(
    (name) => `${name}_close`,
  ),
);

export function markdownToAdf(markdown: string): AdfDoc {
  const doc: AdfDoc = { version: 1, type: "doc", content: [] };
  const stack: AdfNode[] = [];
  const add = (node: AdfNode): void => {
    const parent = stack[stack.length - 1];
    if (parent) (parent.content ??= []).push(node);
    else doc.content.push(node);
  };
  /** Where inline text goes: a paragraph or heading, or the paragraph inside a table cell. */
  const inlineTarget = (): AdfNode[] => {
    const top = stack[stack.length - 1];
    if (!top) {
      const paragraph: AdfNode = { type: "paragraph", content: [] };
      doc.content.push(paragraph);
      return paragraph.content as AdfNode[];
    }
    const holder = top.type === "tableHeader" || top.type === "tableCell" ? top.content?.[0] : top;
    return (holder?.content ?? top.content ?? []) as AdfNode[];
  };

  for (const token of md.parse(markdown, {})) {
    const open = BLOCK_OPEN[token.type];
    if (open) {
      const node = open(token);
      add(node);
      stack.push(node);
    } else if (BLOCK_CLOSE.has(token.type)) {
      stack.pop();
    } else if (token.type === "inline") {
      inlineTarget().push(...inlineNodes(token));
    } else if (token.type === "fence" || token.type === "code_block") {
      const language = token.info.trim().split(/\s+/)[0];
      const text = token.content.replace(/\n$/, "");
      add({
        type: "codeBlock",
        ...(language ? { attrs: { language } } : {}),
        content: text ? [{ type: "text", text }] : [],
      });
    } else if (token.type === "hr") {
      add({ type: "rule" });
    }
  }
  return prune(doc);
}

function inlineNodes(token: Token): AdfNode[] {
  const out: AdfNode[] = [];
  const marks: Mark[] = [];
  const push = (text: string, extra: Mark[] = []): void => {
    if (!text) return;
    const all = [...marks, ...extra];
    out.push({ type: "text", text, ...(all.length > 0 ? { marks: all } : {}) });
  };
  for (const child of token.children ?? []) {
    switch (child.type) {
      case "text":
        push(child.content);
        break;
      case "code_inline":
        // Jira rejects a code mark combined with emphasis marks, so code stands alone.
        if (child.content) out.push({ type: "text", text: child.content, marks: [{ type: "code" }] });
        break;
      case "strong_open":
        marks.push({ type: "strong" });
        break;
      case "em_open":
        marks.push({ type: "em" });
        break;
      case "link_open":
        marks.push({ type: "link", attrs: { href: child.attrGet("href") ?? "" } });
        break;
      case "strong_close":
      case "em_close":
      case "link_close":
        marks.pop();
        break;
      case "softbreak":
      case "hardbreak":
        out.push({ type: "hardBreak" });
        break;
      case "image":
        push(child.content);
        break;
      default:
        break;
    }
  }
  return out;
}

/** Jira refuses empty text and empty paragraphs-with-no-content-array shapes it cannot render. Drop what is empty. */
function prune(doc: AdfDoc): AdfDoc {
  const keep = (node: AdfNode): boolean => {
    if (node.type === "text") return Boolean(node.text);
    if (node.content) node.content = node.content.filter(keep);
    return true;
  };
  doc.content = doc.content.filter(keep);
  if (doc.content.length === 0) doc.content = [{ type: "paragraph", content: [] }];
  return doc;
}
