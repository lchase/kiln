import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NODE_H, NODE_W, layoutWorkflow } from "../ui/lib/workflow-layout.js";

const node = (id: string, container: string | null = null) => ({ id, container });
const edge = (from: string, to: string, previousRound?: true) => ({ from, to, ...(previousRound ? { previousRound } : {}) });

// spec, then a loop of build, verify, two reviews and a merge, then evidence, approver, approve, land.
const nodes = [
  node("spec"),
  ...["build", "verify", "security", "ux", "merge"].map((id) => node(id, "revise")),
  node("evidence"),
  node("approver"),
  node("approve"),
  node("land"),
];
const edges = [
  edge("input", "spec"),
  edge("input", "build"),
  edge("spec", "build"),
  edge("merge", "build", true),
  edge("build", "verify"),
  ...["security", "ux"].flatMap((id) => [edge("spec", id), edge("build", id), edge("verify", id)]),
  ...["spec", "build", "verify", "security", "ux"].map((id) => edge(id, "merge")),
  edge("spec", "evidence"),
  edge("revise", "evidence"),
  edge("evidence", "approver"),
  edge("spec", "approver"),
  edge("revise", "approver"),
  edge("approver", "approve"),
  edge("approve", "land"),
];
const containers = [
  { kind: "loop", id: "revise", steps: ["build", "verify", "security", "ux", "merge"] },
  { kind: "parallel", id: "parallel-1", steps: ["security", "ux"] },
];

describe("the workflow layout", () => {
  const layout = layoutWorkflow(nodes, edges, containers);
  const at = (id: string) => layout.nodes.find((n) => n.id === id)!;
  const links = layout.links.map((l) => `${l.from}>${l.to}`).sort();

  it("puts each step one row below the last step it needs", () => {
    const row = (id: string) => (at(id).y - at("spec").y) / (at("build").y - at("spec").y);
    assert.deepEqual(["spec", "build", "verify", "security", "merge", "evidence", "approver", "approve", "land"].map(row), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
    assert.equal(at("security").y, at("ux").y);
    assert.notEqual(at("security").x, at("ux").x);
  });

  it("draws only direct dependencies, and no input or previous-round edges", () => {
    assert.deepEqual(links, [
      "approve>land",
      "approver>approve",
      "build>verify",
      "evidence>approver",
      "merge>evidence",
      "security>merge",
      "spec>build",
      "ux>merge",
      "verify>security",
      "verify>ux",
    ]);
  });

  it("boxes the loop around its steps and not the steps outside it", () => {
    assert.equal(layout.boxes.length, 1);
    const box = layout.boxes[0]!;
    for (const id of ["build", "verify", "security", "ux", "merge"]) {
      assert.ok(at(id).y >= box.y && at(id).y + NODE_H <= box.y + box.h, id);
    }
    for (const id of ["spec", "evidence", "land"]) assert.ok(at(id).y + NODE_H <= box.y || at(id).y >= box.y + box.h, id);
  });

  it("fits everything in the size it reports", () => {
    for (const placed of layout.nodes) assert.ok(placed.x + NODE_W <= layout.width && placed.y + NODE_H <= layout.height);
  });

  it("survives a workflow with no edges", () => {
    const flat = layoutWorkflow([node("a"), node("b")], [], []);
    assert.equal(flat.links.length, 0);
    assert.equal(flat.nodes.length, 2);
  });
});
