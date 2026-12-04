import assert from "node:assert/strict";
import test from "node:test";
import { boardPath, serveUrl } from "../links.mjs";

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
