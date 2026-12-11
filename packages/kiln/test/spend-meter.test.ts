import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { spendMeter } from "../ui/lib/spend-meter.js";

describe("the sidebar spend meter", () => {
  it("reads $6.40 of $25 as a quarter of the bar", () => {
    assert.deepEqual(spendMeter({ usd: 6.4, cap: 25, blocked: false }), { spent: "$6.40", cap: "$25", percent: 25.6, tone: "pass" });
  });

  it("turns amber near the cap and orange once the cap blocks runs", () => {
    assert.equal(spendMeter({ usd: 20, cap: 25, blocked: false }).tone, "changes");
    const stopped = spendMeter({ usd: 26, cap: 25, blocked: true });
    assert.equal(stopped.tone, "human");
    assert.equal(stopped.percent, 100);
  });

  it("shows only the amount when no cap is set", () => {
    assert.deepEqual(spendMeter({ usd: 3, cap: null, blocked: false }), { spent: "$3.00", tone: "pass" });
  });
});
