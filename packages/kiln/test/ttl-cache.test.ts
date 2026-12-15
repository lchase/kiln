import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ttlCached } from "../src/ttl-cache.js";

describe("ttlCached", () => {
  it("computes once per key inside the ttl, again after it, and remembers undefined", () => {
    const cache = new Map<string, { at: number; value: string | undefined }>();
    let calls = 0;
    const compute = (value: string | undefined) => () => {
      calls += 1;
      return value;
    };

    assert.equal(ttlCached(cache, "a", 100, 1_000, compute("one")), "one");
    assert.equal(ttlCached(cache, "a", 100, 1_099, compute("two")), "one");
    assert.equal(calls, 1);
    assert.equal(ttlCached(cache, "b", 100, 1_050, compute(undefined)), undefined);
    assert.equal(ttlCached(cache, "b", 100, 1_060, compute("x")), undefined);
    assert.equal(calls, 2);
    assert.equal(ttlCached(cache, "a", 100, 1_100, compute("two")), "two");
    assert.equal(calls, 3);
  });
});
