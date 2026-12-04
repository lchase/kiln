import assert from "node:assert/strict";
import test from "node:test";
import { boardPath, isWebUrl, sameOrigin, serveUrl } from "../links.mjs";

test("boardPath maps kiln:// links to board paths", () => {
  assert.equal(boardPath("kiln://jobs/abc-123"), "/jobs/abc-123");
  assert.equal(boardPath("kiln://job/abc%2F1"), "/jobs/abc%2F1");
  assert.equal(boardPath("kiln://jobs/"), "/");
  assert.equal(boardPath("kiln://settings"), "/");
  assert.equal(boardPath("https://evil.example/jobs/x"), "/");
  assert.equal(boardPath("not a url"), "/");
});

test("serveUrl finds the bound address in startup output", () => {
  assert.equal(serveUrl("kiln serve\n  url http://127.0.0.1:4172\n"), "http://127.0.0.1:4172");
  assert.equal(serveUrl("starting"), undefined);
});

test("sameOrigin compares parsed origins, not string prefixes", () => {
  const base = "http://127.0.0.1:4100";
  assert.equal(sameOrigin("http://127.0.0.1:4100/jobs/x", base), true);
  assert.equal(sameOrigin("http://127.0.0.1:4100.evil.com/", base), false);
  assert.equal(sameOrigin("http://127.0.0.1:41000/", base), false);
  assert.equal(sameOrigin("https://127.0.0.1:4100/", base), false);
  assert.equal(sameOrigin("garbage", base), false);
});

test("isWebUrl allows only http and https", () => {
  assert.equal(isWebUrl("https://github.com/x"), true);
  assert.equal(isWebUrl("http://example.com"), true);
  assert.equal(isWebUrl("file:///etc/passwd"), false);
  assert.equal(isWebUrl("ssh://host"), false);
  assert.equal(isWebUrl("nope"), false);
});
