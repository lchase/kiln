import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { packageRoot } from "../src/paths.js";
import { BOARD_THEME_IDS } from "../src/theme.js";

const css = readFileSync(join(packageRoot(), "ui", "styles.css"), "utf8");

function themeBlocks(): Map<string, string> {
  const blocks = new Map<string, string>();
  for (const [, id, body] of css.matchAll(/\[data-theme="([a-z0-9-]+)"\] \{([\s\S]*?)\n\}/g)) blocks.set(id ?? "", body ?? "");
  return blocks;
}

const props = (block: string) => [...block.matchAll(/^\s*(--[a-z0-9-]+):/gm)].map((match) => match[1]).sort();

describe("ui themes", () => {
  it("defines the same tokens in every theme, one block per theme id", () => {
    const blocks = themeBlocks();
    assert.deepEqual([...blocks.keys()], [...BOARD_THEME_IDS]);
    const expected = props(blocks.get("dark") ?? "");
    for (const name of ["--background", "--foreground", "--card", "--popover", "--primary", "--primary-foreground", "--muted", "--muted-foreground", "--border", "--ring", "--live", "--pass", "--changes", "--human"]) {
      assert.ok(expected.includes(name), name);
    }
    for (const [id, block] of blocks) {
      assert.deepEqual(props(block), expected, id);
      assert.match(block, id === "light" ? /color-scheme:\s*light/ : /color-scheme:\s*dark/, id);
    }
  });

  it("gives every theme six repo colors", () => {
    for (const [id, block] of themeBlocks()) {
      for (let tone = 1; tone <= 6; tone += 1) assert.match(block, new RegExp(`--repo-${tone}:`), `${id} --repo-${tone}`);
    }
  });
});
