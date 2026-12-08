import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { readSettings, saveSettings } from "../src/settings.js";
import { changesOf, draftOf, formBody, minutesText, stallPayload, summary, themeBody, type SettingsDoc } from "../ui/lib/settings.js";

const keep: string[] = [];
after(() => {
  for (const dir of keep) rmSync(dir, { recursive: true, force: true });
});

function config(extra: Record<string, unknown>): { path: string; load: () => SettingsDoc } {
  const home = mkdtempSync(join(tmpdir(), "kiln-settings-form-"));
  keep.push(home);
  const checkout = join(home, "web");
  mkdirSync(checkout);
  const path = join(home, "kiln.config.json");
  writeFileSync(
    path,
    JSON.stringify({
      repos: { web: { path: checkout, test: "npm test" } },
      jira: { baseUrl: "https://example.atlassian.net", email: "dev@example.com" },
      overlay: { workflows: "wf" },
      triggers: [{ id: "sample", kind: "jira", repo: "web", every: "5m", label: "sample" }],
      ...extra,
    }),
  );
  return {
    path,
    load: () => {
      const read = readSettings(path, {}, home);
      assert.ok(read.ok);
      return read.document as unknown as SettingsDoc;
    },
  };
}

describe("settings form (new page)", () => {
  it("shows whole minutes as integers and keeps a non-minute stall timeout when it is not edited", () => {
    assert.equal(minutesText(900000), "15");
    assert.equal(minutesText(90000), "1.5");
    assert.equal(stallPayload("1.5", 90000), 90000);
    assert.equal(stallPayload("2", 90000), 120000);
    assert.equal(stallPayload("", 90000), undefined);
    assert.equal(stallPayload("soon", undefined), "soon");
  });

  it("saves an untouched draft without changing the file", () => {
    const { path, load } = config({ maxAttempts: 5, stallTimeoutMs: 90000, sandbox: { mode: "microvm" }, adapter: "mock", keepWorktrees: true });
    const before = readFileSync(path, "utf8");
    const doc = load();
    assert.deepEqual(changesOf(draftOf(doc), draftOf(doc)), []);
    const saved = saveSettings(path, formBody(doc, draftOf(doc)), undefined, {});
    assert.ok(saved.ok, JSON.stringify(saved));
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), JSON.parse(before));
  });

  it("writes edited limits and keeps repos, triggers, Jira and the overlay", () => {
    const { path, load } = config({ sandbox: { mode: "microvm", allowDomains: ["a.example"] } });
    const doc = load();
    const draft = { ...draftOf(doc), maxConcurrent: "4", dailyDollarCap: "12.5", stallTimeout: "20", maxAttempts: "2", keepWorktrees: true, sandboxOn: false, domains: "b.example c.example" };
    const saved = saveSettings(path, formBody(doc, draft), undefined, {});
    assert.ok(saved.ok, JSON.stringify(saved));
    const file = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    assert.equal(file.maxConcurrent, 4);
    assert.equal(file.dailyDollarCap, 12.5);
    assert.equal(file.stallTimeoutMs, 1200000);
    assert.equal(file.maxAttempts, 2);
    assert.equal(file.keepWorktrees, true);
    assert.deepEqual(file.sandbox, { mode: "off", allowDomains: ["b.example", "c.example"] });
    assert.deepEqual((file.triggers as { id: string }[]).map((trigger) => trigger.id), ["sample"]);
    assert.equal((file.jira as { baseUrl: string }).baseUrl, "https://example.atlassian.net");
    assert.deepEqual(file.overlay, { workflows: "wf" });
    assert.deepEqual(Object.keys(file.repos as object), ["web"]);
  });

  it("turns the sandbox back on as the mode the file had, and blanks clear a limit", () => {
    const { path, load } = config({ sandbox: { mode: "microvm" }, maxAttempts: 7 });
    const doc = load();
    const on = saveSettings(path, formBody(doc, draftOf(doc)), undefined, {});
    assert.ok(on.ok);
    assert.equal((JSON.parse(readFileSync(path, "utf8")) as { sandbox: { mode: string } }).sandbox.mode, "microvm");
    const next = load();
    const cleared = saveSettings(path, formBody(next, { ...draftOf(next), maxAttempts: "" }), undefined, {});
    assert.ok(cleared.ok);
    assert.equal("maxAttempts" in (JSON.parse(readFileSync(path, "utf8")) as object), false);
  });

  it("reports a bad number as a field error, and saves a theme on its own", () => {
    const { path, load } = config({ maxAttempts: 3 });
    const doc = load();
    const bad = saveSettings(path, formBody(doc, { ...draftOf(doc), maxAttempts: "many" }), undefined, {});
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.ok(bad.body.fields?.maxAttempts);
    const themed = saveSettings(path, themeBody(doc, "gruvbox"), undefined, {});
    assert.ok(themed.ok);
    const file = JSON.parse(readFileSync(path, "utf8")) as { board: { theme: string }; maxAttempts: number };
    assert.equal(file.board.theme, "gruvbox");
    assert.equal(file.maxAttempts, 3);
  });

  it("lists each changed field by section", () => {
    const doc = load();
    const saved = draftOf(doc);
    const changes = changesOf(saved, { ...saved, maxConcurrent: "9", adapter: "mock", domains: "x.example" });
    assert.equal(summary(changes), "in Limits and retries: Jobs at once, Agent; in Sandbox: Sites agents may reach");
    function load(): SettingsDoc {
      return config({}).load();
    }
  });
});
