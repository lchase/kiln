import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { doneToday, fixRounds, moreText, needsYouSplit, quietLine, statusLine } from "../ui/lib/pipeline-board.js";
import type { CardView, InboxGlance } from "../ui/lib/types.js";

const glance = (n: number): InboxGlance => ({ jobId: `j${n}`, kind: "decide", title: `T${n}`, repo: "web", repoTone: 1, unblocks: 0 });
type Running = NonNullable<CardView["running"]>;
const step = { label: "Reviews", meta: "", index: 4, total: 7 };

describe("Pipeline board helpers", () => {
  it("shows the top 3 Inbox rows and counts the rest", () => {
    const items = [1, 2, 3, 4, 5].map(glance);
    const { shown, more } = needsYouSplit(items);
    assert.deepEqual(shown.map((i) => i.jobId), ["j1", "j2", "j3"]);
    assert.equal(more, 2);
    assert.equal(moreText(more), "+2 more in Inbox");
    assert.equal(moreText(needsYouSplit(items.slice(0, 3)).more), "");
  });

  it("words a quiet or stalled running job and stays silent while it works", () => {
    const quiet: Running = { step, liveness: { kind: "quiet", label: "quiet for 9m" } };
    assert.equal(quietLine(quiet), "Quiet for 9m in Reviews");
    assert.equal(quietLine({ step, liveness: { kind: "stalled", label: "stalled" } }), "Stalled in Reviews");
    assert.equal(quietLine({ step, liveness: { kind: "working" } }), "");
  });

  it("keeps only today's finished jobs", () => {
    const card = (id: string, column: CardView["column"], today: boolean) =>
      ({ jobId: id, column, done: { outcome: { label: "", glyph: "" }, today, metrics: {} } }) as CardView;
    const kept = doneToday([card("a", "done", true), card("b", "done", false), card("c", "running", true)]);
    assert.deepEqual(kept.map((c) => c.jobId), ["a"]);
  });

  it("words fix rounds and the header line", () => {
    assert.equal(fixRounds(1), "1 fix round");
    assert.equal(fixRounds(0), "0 fix rounds");
    assert.equal(fixRounds(undefined), "");
    const stats = { spendUsd: 6.4, cap: null, runsStarted: 0, runsFinished: 0, runsFailed: 0, interventions: 0 };
    assert.equal(
      statusLine({ counts: { running: 3, needsYou: 0, hand: 0, queued: 2 }, inbox: { total: 5, items: [] }, stats }),
      "3 running · 5 need you · 2 queued · $6.40 today",
    );
  });
});
