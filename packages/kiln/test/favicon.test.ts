import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { shellFaviconHref, shellFaviconLink, THEME_ACCENTS } from "../src/favicon.js";
import { packageRoot } from "../src/paths.js";
import { BOARD_THEME_IDS } from "../src/theme.js";

const css = readFileSync(join(packageRoot(), "ui", "styles.css"), "utf8");
const shell = readFileSync(join(packageRoot(), "ui", "components", "app-shell.tsx"), "utf8");

function themeBlock(id: string): string {
  const start = css.indexOf(`[data-theme="${id}"] {`);
  assert.ok(start !== -1, id);
  return css.slice(start, css.indexOf("}", start));
}

function decl(block: string, name: string): string {
  const found = block.match(new RegExp(`${name}:\\s*([^;]+);`));
  assert.ok(found?.[1], name);
  return found[1].trim();
}

const svgOf = (theme: (typeof BOARD_THEME_IDS)[number]) => decodeURIComponent(shellFaviconHref(theme).slice("data:image/svg+xml,".length));

describe("tab icon", () => {
  it("paints the sidebar kiln badge in each theme's accent from ui/styles.css", () => {
    for (const id of BOARD_THEME_IDS) {
      const block = themeBlock(id);
      assert.equal(THEME_ACCENTS[id].fill, decl(block, "--primary"), `${id} fill`);
      assert.equal(THEME_ACCENTS[id].stroke, decl(block, "--primary-foreground"), `${id} stroke`);
      const svg = svgOf(id);
      assert.match(svg, new RegExp(`<rect width="28" height="28" rx="4" fill="${THEME_ACCENTS[id].fill}"/>`));
      assert.match(svg, new RegExp(`stroke="${THEME_ACCENTS[id].stroke}"`));
      assert.match(svg, /x="6" y="6" width="16" height="16"/);
      assert.doesNotMatch(svg, /currentColor|var\(--/);
    }
    assert.notEqual(THEME_ACCENTS.dark.fill, THEME_ACCENTS.gruvbox.fill);
  });

  it("draws the same glyph as the sidebar logo", () => {
    const paths = (source: string) => [...source.matchAll(/<path d="([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(paths(svgOf("dark")), paths(shell));
    assert.deepEqual(paths(svgOf("dark")), ["M3 12V6l5-3 5 3v6l-5 3-5-3z", "M3 6l5 3 5-3M8 9v6"]);
  });

  it("is a data URI link", () => {
    assert.match(shellFaviconLink("light"), /^<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,/);
  });
});
