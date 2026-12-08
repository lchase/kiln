import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inboxKey, type Offers } from "../ui/lib/inbox-keys.js";

const decide: Offers = { primary: "approve", revise: true, reject: true };
const failed: Offers = { primary: "retry", revise: false, reject: false };
const merge: Offers = { revise: false, reject: false };

describe("inboxKey", () => {
  it("arms approve on the first a and runs it on the second", () => {
    assert.deepEqual(inboxKey("a", decide, undefined), { armed: "approve" });
    assert.deepEqual(inboxKey("a", decide, "approve"), { armed: undefined, run: "approve" });
  });
  it("arms and confirms reject the same way", () => {
    assert.deepEqual(inboxKey("r", decide, undefined), { armed: "reject" });
    assert.deepEqual(inboxKey("r", decide, "reject"), { armed: undefined, run: "reject" });
  });
  it("switches the armed button when the other key is pressed", () => {
    assert.deepEqual(inboxKey("r", decide, "approve"), { armed: "reject" });
  });
  it("confirms the armed button with Enter and does nothing on Enter when nothing is armed", () => {
    assert.deepEqual(inboxKey("Enter", decide, "reject"), { armed: undefined, run: "reject" });
    assert.equal(inboxKey("Enter", decide, undefined), undefined);
  });
  it("cancels with Escape only when armed", () => {
    assert.deepEqual(inboxKey("Escape", decide, "approve"), { armed: undefined });
    assert.equal(inboxKey("Escape", decide, undefined), undefined);
  });
  it("v focuses the note, o opens the job", () => {
    assert.deepEqual(inboxKey("v", decide, "approve"), { armed: undefined, focusNote: true });
    assert.deepEqual(inboxKey("o", merge, undefined), { armed: undefined, open: true });
  });
  it("a on a failed job arms Retry", () => {
    assert.deepEqual(inboxKey("a", failed, undefined), { armed: "retry" });
  });
  it("ignores keys the item does not offer", () => {
    assert.equal(inboxKey("a", merge, undefined), undefined);
    assert.equal(inboxKey("r", failed, undefined), undefined);
    assert.equal(inboxKey("v", failed, undefined), undefined);
    assert.equal(inboxKey("x", decide, undefined), undefined);
  });
});
