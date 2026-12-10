import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { costCaption, costSegments, costTotal } from "../ui/lib/cost-bar.js";

const parts = [
  { label: "Spec", usd: 0.2 },
  { label: "Build", usd: 0.6 },
  { label: "Evidence", usd: 0.2, live: true },
];

describe("the cost bar", () => {
  it("sizes each segment by its share and marks the running step", () => {
    const segments = costSegments(parts);
    assert.deepEqual(segments.map((s) => [s.label, Number(s.share.toFixed(2)), s.live]), [["Spec", 0.2, false], ["Build", 0.6, false], ["Evidence", 0.2, true]]);
  });

  it("totals and captions the parts, saying so for the running step", () => {
    assert.equal(costTotal(parts), "$1.00");
    assert.equal(costCaption(parts), "Spec $0.20 · Build $0.60 · Evidence $0.20 so far");
  });

  it("draws nothing when no step has a cost", () => {
    assert.deepEqual(costSegments([]), []);
    assert.deepEqual(costSegments([{ label: "Spec", usd: 0 }]), []);
  });
});
