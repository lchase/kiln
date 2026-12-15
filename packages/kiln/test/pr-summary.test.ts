import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { reviseSummary, summaryBlock } from "../src/pr-summary.js";
import { parsePrSummary } from "../src/feedback.js";

const body = (lead: string) => `${summaryBlock(lead)}\n\nSpec paragraph.\n\n## Reviewers\n- ok\n`;

describe("the pull request lead", () => {
  it("is replaced in place and the rest of the body is untouched", () => {
    const revised = reviseSummary(body("Old lead."), "New lead.");
    assert.ok("body" in revised);
    assert.equal(revised.body, body("New lead."));
  });

  it("can be replaced again after a replacement", () => {
    const once = reviseSummary(body("A."), "B.");
    assert.ok("body" in once);
    const twice = reviseSummary(once.body, "C.");
    assert.ok("body" in twice);
    assert.equal(twice.body, body("C."));
  });

  it("is left alone when someone edited it by hand", () => {
    const edited = body("Old lead.").replace("Old lead.", "Old lead, edited by a person.");
    assert.deepEqual(reviseSummary(edited, "New lead."), { skipped: "edited" });
  });

  it("is left alone when the body has no marker, as in a pull request opened before markers existed", () => {
    assert.deepEqual(reviseSummary("Plain body.\n", "New lead."), { skipped: "no-block" });
    assert.deepEqual(reviseSummary("<!-- kiln:summary 0123456789abcdef -->\nno close", "x"), { skipped: "no-block" });
  });
});

describe("the fix agent's revised lead", () => {
  it("is read trimmed, and dropped when absent, blank, not text or too long", () => {
    assert.equal(parsePrSummary({ prSummary: "  Now does X.  " }), "Now does X.");
    assert.equal(parsePrSummary({}), undefined);
    assert.equal(parsePrSummary({ prSummary: "   " }), undefined);
    assert.equal(parsePrSummary({ prSummary: 4 }), undefined);
    assert.equal(parsePrSummary({ prSummary: "x".repeat(2_001) }), undefined);
    assert.equal(parsePrSummary(undefined), undefined);
  });
});
