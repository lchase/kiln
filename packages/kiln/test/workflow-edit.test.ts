import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { editStep, stepChangeOf, StepEditError } from "../src/workflow-edit.js";

const feature = readFileSync(join(import.meta.dirname, "..", "..", "workflows", "feature.yaml"), "utf8");

/** Lines that differ, as `-old` / `+new`, so a test can say exactly what changed. */
function changed(before: string, after: string): string[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const out: string[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) out.push(`-${a[i] ?? ""}`, `+${b[i] ?? ""}`);
  return out;
}

test("changing a model touches that one line and keeps every comment", () => {
  const after = editStep(feature, "spec", { model: "sonnet" });
  assert.deepEqual(changed(feature, after), ["-      model: opus", "+      model: sonnet"]);
});

test("finds a step inside a loop body", () => {
  const after = editStep(feature, "build", { model: "sonnet" });
  assert.deepEqual(changed(feature, after), ["-            model: opus", "+            model: sonnet"]);
});

test("naming skills writes a one-line list, and null goes back to every skill", () => {
  const named = editStep(feature, "build", { skills: ["tdd", "review"] });
  assert.deepEqual(changed(feature, named), ["-            skills: [tdd]", "+            skills: [tdd, review]"]);
  const all = editStep(feature, "build", { skills: null });
  assert.equal(all, feature.replace("            skills: [tdd]\n", ""));
});

test("refuses a step that is not an agent, an unknown step, a bad model and a bad skill", () => {
  assert.throws(() => editStep(feature, "verify", { model: "opus" }), StepEditError);
  assert.throws(() => editStep(feature, "nope", { model: "opus" }), /no step nope/);
  assert.throws(() => editStep(feature, "spec", { model: "opus\nexec: x" }), /name like opus/);
  assert.throws(() => editStep(feature, "spec", { skills: ["a b"] }), /Skills are names/);
});

test("refuses text that is not valid YAML", () => {
  assert.throws(() => editStep("steps: [", "spec", { model: "opus" }), /Fix the YAML/);
});

test("reads a request body", () => {
  assert.deepEqual(stepChangeOf({ step: "spec", model: "opus" }), { step: "spec", change: { model: "opus" } });
  assert.deepEqual(stepChangeOf({ step: "spec", skills: null }), { step: "spec", change: { skills: null } });
  assert.throws(() => stepChangeOf({ step: "spec" }), /model or skills/);
  assert.throws(() => stepChangeOf({ step: "spec", skills: "tdd" }), /list of names/);
  assert.throws(() => stepChangeOf({ model: "opus" }), /Name the step/);
});
