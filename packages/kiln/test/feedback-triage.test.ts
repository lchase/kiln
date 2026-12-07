import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  checkRunId,
  planFeedback,
  roundsExhausted,
  type FeedbackCheck,
  type FeedbackLedger,
  type FeedbackRound,
  type PullRequestFeedback,
} from "../src/feedback.js";
import { DEFAULT_MAX_FIX_ROUNDS } from "../src/schemas.js";

const HEAD = "a".repeat(40);
const RUN = "https://github.com/o/r/actions/runs/123/job/456";

function check(name: string, extra: Partial<FeedbackCheck> = {}): FeedbackCheck {
  return { name, status: "completed", conclusion: "failure", url: RUN, ...extra };
}

function snapshot(extra: Partial<PullRequestFeedback> = {}): PullRequestFeedback {
  return { operatorLogin: "operator", headSha: HEAD, checks: [], reviews: [], comments: [], ...extra };
}

function round(outcome: FeedbackRound["outcome"], n: number): FeedbackRound {
  return { round: n, headSha: String(n).repeat(40).slice(0, 40), trigger: "review", items: [], at: "2026-10-26T01:00:00.000Z", ...(outcome ? { outcome } : {}) } as FeedbackRound;
}

describe("triaging a failing check before it costs a round", () => {
  it("reruns it once instead of starting a round", () => {
    const plan = planFeedback({ maxFixRounds: 4, ledger: undefined, snapshot: snapshot({ checks: [check("test")] }) });
    assert.deepEqual(plan, {
      action: "rerun",
      headSha: HEAD,
      checks: [{ name: "test", source: `check:${HEAD}:test`, url: RUN }],
    });
  });

  it("starts a round when the rerun failed too", () => {
    const ledger: FeedbackLedger = { jobId: "j", rounds: [], reruns: [`check:${HEAD}:test`] };
    const plan = planFeedback({ maxFixRounds: 4, ledger, snapshot: snapshot({ checks: [check("test")] }) });
    assert.equal(plan.action, "fix");
    if (plan.action === "fix") assert.equal(plan.trigger, "ci");
  });

  it("waits, spending nothing, when the same check is red on the base branch", () => {
    const plan = planFeedback({
      maxFixRounds: 4,
      ledger: undefined,
      snapshot: snapshot({ checks: [check("test")], baseChecks: [check("test", { url: undefined })] }),
    });
    assert.deepEqual(plan, { action: "none" });
  });

  it("does not excuse a check that is green on the base", () => {
    const plan = planFeedback({
      maxFixRounds: 4,
      ledger: { jobId: "j", rounds: [], reruns: [`check:${HEAD}:test`] },
      snapshot: snapshot({ checks: [check("test")], baseChecks: [check("test", { conclusion: "success" })] }),
    });
    assert.equal(plan.action, "fix");
  });

  it("starts a round at once for a check that cannot be rerun", () => {
    const plan = planFeedback({ maxFixRounds: 4, ledger: undefined, snapshot: snapshot({ checks: [check("lint", { url: undefined })] }) });
    assert.equal(plan.action, "fix");
  });

  it("leaves a check out of a round that exists for a review, since the new head reruns CI", () => {
    const plan = planFeedback({
      maxFixRounds: 4,
      ledger: undefined,
      snapshot: snapshot({
        checks: [check("test")],
        reviews: [{ id: "r1", author: "someone", state: "CHANGES_REQUESTED", body: "rename", submittedAt: "2026-10-26T01:00:00.000Z" }],
      }),
    });
    assert.equal(plan.action, "fix");
    if (plan.action !== "fix") return;
    assert.deepEqual(plan.items.map((item) => item.kind), ["review"]);
  });
});

describe("which rounds use up maxFixRounds", () => {
  it("defaults to four", () => {
    assert.equal(DEFAULT_MAX_FIX_ROUNDS, 4);
  });

  it("counts a round that changed something, not one that committed nothing or only answered", () => {
    const ledger: FeedbackLedger = {
      jobId: "j",
      rounds: [round("unchanged", 1), round("answered", 2), round("answered", 3), round("pushed", 4), round("fixed", 5)],
    };
    assert.equal(roundsExhausted(ledger, 3), false);
    assert.equal(roundsExhausted(ledger, 2), true);
  });

  it("stops a job that never settles after three times the limit, whatever the rounds did", () => {
    const rounds = Array.from({ length: 6 }, (_, i) => round("unchanged", i + 1));
    assert.equal(roundsExhausted({ jobId: "j", rounds }, 2), true);
    assert.equal(roundsExhausted({ jobId: "j", rounds: rounds.slice(0, 5) }, 2), false);
  });

  it("only counts rounds since the last retry", () => {
    const ledger: FeedbackLedger = { jobId: "j", rounds: [round("pushed", 1), round("pushed", 2)], retryFrom: 2 };
    assert.equal(roundsExhausted(ledger, 2), false);
  });
});

describe("checkRunId", () => {
  it("reads an Actions run id and nothing else", () => {
    assert.equal(checkRunId(RUN), "123");
    assert.equal(checkRunId("https://github.com/o/r/actions/runs/123"), "123");
    assert.equal(checkRunId("https://ci.example.com/build/9"), undefined);
    assert.equal(checkRunId("https://github.com/o/r/actions/runs/12x/job/1"), undefined);
    assert.equal(checkRunId(undefined), undefined);
  });
});
