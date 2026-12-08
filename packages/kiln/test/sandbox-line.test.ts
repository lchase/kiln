import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sandboxLine } from "../ui/lib/sandbox-line.js";

describe("sandboxLine", () => {
  it("shows the mode and the tick", () => {
    assert.equal(sandboxLine({ sandbox: "docker", tickSeconds: 30 }), "Sandbox: docker \u00b7 tick 30s");
  });
  it("drops the tick when it is off", () => {
    assert.equal(sandboxLine({ sandbox: "microvm", tickSeconds: null }), "Sandbox: microvm");
  });
  it("hides when the sandbox is off or unknown", () => {
    assert.equal(sandboxLine({ sandbox: "off", tickSeconds: 30 }), undefined);
    assert.equal(sandboxLine({ tickSeconds: 30 }), undefined);
  });
});
