import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { errorMark, firstLine } from "../ui/lib/yaml-errors.js";

const text = ["name: x", 'version: "1"', "steps:", "  - id: build", "    kind: command", "  - id: land", "    kind: command"].join("\n");
const lineOf = (offset: number) => text.slice(0, offset).split("\n").length;

describe("yaml error markers", () => {
  it("marks the line a syntax error names", () => {
    const mark = errorMark(text, "Sequence item without - indicator at line 5, column 1:\n\n  - id: a");
    assert.equal(lineOf(mark.from), 5);
    assert.equal(text.slice(mark.from, mark.to), "    kind: command");
  });

  it("marks the id line of the step a message names", () => {
    const mark = errorMark(text, 'step "land": needs artifact "nope" but no step produces it');
    assert.equal(text.slice(mark.from, mark.to), "  - id: land");
  });

  it("falls back to the first line, and clamps a line past the end", () => {
    assert.deepEqual(errorMark(text, "something else"), { from: 0, to: 7 });
    assert.equal(lineOf(errorMark(text, "at line 99").from), 7);
    assert.deepEqual(errorMark("", "at line 3"), { from: 0, to: 0 });
  });

  it("does not take a step name as a pattern", () => {
    assert.deepEqual(errorMark(text, 'step "a.*": bad'), { from: 0, to: 7 });
  });

  it("gives the first line of a message", () => {
    assert.equal(firstLine("\n\nfirst\nsecond"), "first");
  });
});
