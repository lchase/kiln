import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stepStrip, stepTitle } from "../ui/lib/step-strip.js";

describe("the step strip", () => {
  it("shows one segment per top-level step", () => {
    const nodes = [{ id: "spec", container: null }, { id: "land", container: null }];
    assert.deepEqual(stepStrip(nodes, []), [{ label: "Spec" }, { label: "Land" }]);
  });

  it("folds a loop into one dashed group, with the rest counted", () => {
    const nodes = [
      { id: "spec", container: null },
      ...["build", "verify", "security", "ux", "ui"].map((id) => ({ id, container: "rounds" })),
      { id: "approver", container: null },
    ];
    const loop = { kind: "loop", id: "rounds", steps: ["build", "verify", "security", "ux", "ui"], maxIterations: 3 };
    const strip = stepStrip(nodes, [loop]);
    assert.deepEqual(strip.map((s) => s.label), ["Spec", "Build · Verify · Security · +2", "Approver"]);
    assert.equal(strip[1]!.group, true);
    assert.match(strip[1]!.title ?? "", /Repeats up to 3 times/);
  });

  it("joins a top-level parallel group but ignores one inside a loop", () => {
    const nodes = [{ id: "a", container: null }, { id: "b", container: null }, { id: "c", container: null }];
    const strip = stepStrip(nodes, [{ kind: "parallel", id: "parallel-1", steps: ["a", "b"], parent: null }]);
    assert.deepEqual(strip.map((s) => s.label), ["A · B", "C"]);
  });

  it("titles ids in words", () => {
    assert.equal(stepTitle("merged-review"), "Merged review");
  });
});
