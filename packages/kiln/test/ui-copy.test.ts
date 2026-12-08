import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cronPhrase } from "../ui/lib/time.js";

describe("plain copy in the UI", () => {
  it("reads common crons in words and leaves others as written", () => {
    assert.equal(cronPhrase("0 * * * *"), "every hour");
    assert.equal(cronPhrase("*/15 * * * *"), "every 15 minutes");
    assert.equal(cronPhrase("30 9 * * 1"), "30 9 * * 1");
  });
});
