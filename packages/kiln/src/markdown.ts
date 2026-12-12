import MarkdownIt from "markdown-it";

/**
 * Markdown for the board, by markdown-it. Raw HTML in the source is escaped, not passed through, so agent output
 * cannot inject a tag or a script. Links are http(s) only and open without an opener. Headings stop at h3.
 */
const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
md.validateLink = (url) => /^https?:\/\//i.test(url.trim());
md.core.ruler.push("kiln_heading_cap", (state) => {
  for (const token of state.tokens) {
    if (token.type === "heading_open" || token.type === "heading_close") token.tag = `h${Math.min(Number(token.tag.slice(1)), 3)}`;
  }
  return true;
});
const openLink = md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  tokens[idx]?.attrSet("rel", "noopener noreferrer");
  return openLink(tokens, idx, options, env, self);
};

export function renderMarkdown(src: string): string {
  return md.render(src);
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
