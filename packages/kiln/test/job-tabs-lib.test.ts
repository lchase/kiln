import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tabFromUrl, tailLines } from "../ui/lib/job-tabs.js";

const all = ["activity", "changes", "log"] as const;

describe("the job page tabs", () => {
  it("reads a tab from the query or the hash, and ignores one that is not there", () => {
    assert.equal(tabFromUrl("?tab=changes", "", all), "changes");
    assert.equal(tabFromUrl("", "#log", all), "log");
    assert.equal(tabFromUrl("", "#result", all), undefined);
    assert.equal(tabFromUrl("?tab=log", "", ["activity", "changes"]), undefined);
    assert.equal(tabFromUrl("?tab=activity", "#changes", all), "activity");
    assert.equal(tabFromUrl("?tab=live", "", all), "activity");
  });

  it("keeps the last lines of a long log and counts the rest", () => {
    assert.deepEqual(tailLines("a\nb\nc\n", 5), { text: "a\nb\nc", cut: 0 });
    assert.deepEqual(tailLines("a\nb\nc\nd", 2), { text: "c\nd", cut: 2 });
  });
});
