import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { everyPhrase, outcomeDots, triggerSentence, triggerState } from "../ui/lib/trigger-sentence.js";
import type { TriggerRowDoc } from "../ui/lib/types.js";

const row = (extra: Partial<TriggerRowDoc>): TriggerRowDoc => ({ id: "t", kind: "schedule", enabled: true, schedule: "0 * * * *", recent: [], ...extra });
const text = (r: TriggerRowDoc) => triggerSentence(r).map((piece) => piece.text).join("");

describe("a trigger read as one sentence", () => {
  it("says what the review schedule looks for and its limits", () => {
    assert.equal(
      text(row({ label: "kiln-review", maxNew: 3, maxQueued: 5 })),
      "Every hour, look for pull requests labeled kiln-review in your repos and start a review for each. At most 3 new per check and 5 queued or running at once.",
    );
  });

  it("names repos that use their own label", () => {
    assert.match(text(row({ label: "kiln-review", repoLabels: [{ repo: "api", label: "needs-kiln" }] })), /api uses needs-kiln\.$/);
  });

  it("reads a Jira poll and the pull request activity rule in words", () => {
    assert.equal(text(row({ kind: "jira", schedule: "5m" })), "Every 5 minutes, check Jira for issues that match and start a job for each new one.");
    assert.equal(text(row({ kind: "pr", schedule: "" })), "When a reviewer comments or a check fails on a pull request Kiln opened, run a fix round.");
    assert.equal(everyPhrase("1h"), "every hour");
    assert.equal(everyPhrase("2h"), "every 2 hours");
  });

  it("is failing when the last error is not older than the last fire", () => {
    assert.equal(triggerState(row({ enabled: false })), "disabled");
    assert.equal(triggerState(row({ lastError: "x", lastErrorAt: "2026-12-11T10:00:00Z", lastFire: "2026-12-11T09:00:00Z" })), "failing");
    assert.equal(triggerState(row({ lastError: "x", lastErrorAt: "2026-12-11T09:00:00Z", lastFire: "2026-12-11T09:00:00Z" })), "failing");
    assert.equal(triggerState(row({ lastError: "x", lastErrorAt: "2026-12-11T08:00:00Z", lastFire: "2026-12-11T09:00:00Z" })), "enabled");
  });

  it("turns the newest events into dots, oldest first", () => {
    const recent = [
      { ts: "3", event: "trigger.routed", summary: "" },
      { ts: "2", event: "trigger.failed", summary: "" },
      { ts: "1", event: "trigger.fired", summary: "" },
    ];
    assert.deepEqual(outcomeDots(recent), ["fired", "failed", "made"]);
  });
});
