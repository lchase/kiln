import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { readSettings, saveSettings } from "../src/settings.js";
import { blankRepo, blankRoute, blankTrigger, changesOf, commitRow, draftOf, flushEditor, formBody, jiraConnected, minutesText, stallPayload, summary, themeBody, withEditors, type SettingsDoc } from "../ui/lib/settings.js";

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

describe("settings form: repos, triggers, routes, Jira, overlay", () => {
  it("adds, edits and removes a repo and writes it", () => {
    const { path, load } = config({});
    const doc = load();
    const checkout = (doc.repos.web as { path: string }).path;
    let draft = draftOf(doc);
    // Add: an editor holds the row until Done, and is left out of the bar while it has no name.
    let editors = { repo: { index: null as number | null, row: { ...blankRepo(), path: checkout } } };
    assert.deepEqual(changesOf(draftOf(doc), withEditors(draft, editors)), []);
    editors = { repo: { index: null, row: { ...blankRepo(), name: "api", path: checkout, test: "make test", deliver: "pr" as never, base: "dev" } } };
    assert.deepEqual(changesOf(draftOf(doc), withEditors(draft, editors)).map((c) => c.field), ["api added"]);
    const flushed = flushEditor(draft, editors, "repo");
    assert.equal(flushed.error, undefined);
    draft = flushed.draft;
    const saved = saveSettings(path, formBody(doc, draft), undefined, {});
    assert.ok(saved.ok, JSON.stringify(saved));
    const file = JSON.parse(readFileSync(path, "utf8")) as { repos: Record<string, Record<string, unknown>> };
    assert.deepEqual(Object.keys(file.repos).sort(), ["api", "web"]);
    assert.equal(file.repos.api?.deliver, "pr");
    assert.equal(file.repos.api?.base, "dev");
    // Edit then remove.
    const next = load();
    const edited = draftOf(next);
    edited.repos = edited.repos.filter((repo) => repo.name !== "api").map((repo) => ({ ...repo, test: "npm run check" }));
    assert.deepEqual(changesOf(draftOf(next), edited).map((c) => c.field), ["api removed", "web test command"]);
    const again = saveSettings(path, formBody(next, edited), undefined, {});
    assert.ok(again.ok, JSON.stringify(again));
    const after = JSON.parse(readFileSync(path, "utf8")) as { repos: Record<string, { test: string }> };
    assert.deepEqual(Object.keys(after.repos), ["web"]);
    assert.equal(after.repos.web?.test, "npm run check");
  });

  it("refuses a repo with no name or a duplicate name, and a route with no trigger", () => {
    const { load } = config({});
    const draft = draftOf(load());
    const noName = flushEditor(draft, { repo: { index: null, row: blankRepo() } }, "repo");
    assert.equal(noName.error, "Name is required.");
    const dup = flushEditor(draft, { repo: { index: null, row: { ...blankRepo(), name: "web" } } }, "repo");
    assert.equal(dup.error, "A repo named web is already in the list.");
    assert.equal(commitRow(draft.routes, { index: null, row: { ...blankRoute(), id: "r" } }, (row) => row.id, "route", (row) => (row.trigger ? undefined : "Trigger is required.")).ok, false);
    const renamed = flushEditor(draft, { repo: { index: 0, row: { ...(draft.repos[0] as typeof draft.repos[number]), name: "renamed" } } }, "repo");
    assert.deepEqual(renamed.draft.repos.map((repo) => repo.name), ["renamed"]);
  });

  it("writes a trigger and a route, keeping only the fields of the trigger's kind", () => {
    const { path, load } = config({});
    const doc = load();
    const draft = draftOf(doc);
    draft.triggers.push({ ...blankTrigger(), id: "nightly", kind: "schedule", cron: "0 3 * * *", label: "kiln", maxNew: "2", jql: "stale" });
    draft.routes.push({ ...blankRoute(), id: "nightly-create", trigger: "nightly", workflow: "feature", repo: "web" });
    assert.deepEqual(changesOf(draftOf(doc), draft).map((c) => c.field), ["trigger nightly added", "route nightly-create added"]);
    const saved = saveSettings(path, formBody(doc, draft), undefined, {});
    assert.ok(saved.ok, JSON.stringify(saved));
    const file = JSON.parse(readFileSync(path, "utf8")) as { triggers: Record<string, unknown>[]; routes: Record<string, unknown>[] };
    const nightly = file.triggers.find((trigger) => trigger.id === "nightly");
    assert.deepEqual(nightly, { id: "nightly", kind: "schedule", cron: "0 3 * * *", label: "kiln", maxNew: 2 });
    assert.ok(file.triggers.some((trigger) => trigger.id === "sample"));
    assert.deepEqual(file.routes, [{ id: "nightly-create", trigger: "nightly", action: "create", workflow: "feature", repo: "web" }]);
  });

  it("writes Jira and overlay fields, and reports the section for each", () => {
    const { path, load } = config({});
    const doc = load();
    const draft = { ...draftOf(doc), jiraAcceptance: "customfield_1", overlayPrompts: "prompts", overlayPaths: "~/a\n\n ~/b " };
    assert.equal(summary(changesOf(draftOf(doc), draft)), "in Jira: Acceptance field; in Local workflows and skills: Prompt overrides, More skill folders");
    const saved = saveSettings(path, formBody(doc, draft), undefined, {});
    assert.ok(saved.ok, JSON.stringify(saved));
    const file = JSON.parse(readFileSync(path, "utf8")) as { jira: Record<string, string>; overlay: Record<string, unknown> };
    assert.equal(file.jira.acceptanceField, "customfield_1");
    assert.deepEqual(file.overlay, { workflows: "wf", prompts: "prompts", skillPaths: ["~/a", "~/b"] });
  });
});

describe("settings form: Jira state and blank limits", () => {
  it("calls Jira connected only with a base URL, an email, and a token", () => {
    const all = { baseUrl: "https://example.atlassian.net", email: "dev@example.com", token: "set in file" };
    assert.equal(jiraConnected(all), true);
    assert.equal(jiraConnected({ ...all, token: "set in env" }), true);
    assert.equal(jiraConnected({ ...all, baseUrl: "" }), false);
    assert.equal(jiraConnected({ ...all, email: "  " }), false);
    assert.equal(jiraConnected({ ...all, token: "not set" }), false);
  });

  it("removes a blank spending cap from the file rather than saving 0", () => {
    const { path, load } = config({ dailyDollarCap: 5 });
    const doc = load();
    assert.equal(draftOf(doc).dailyDollarCap, "5");
    const saved = saveSettings(path, formBody(doc, { ...draftOf(doc), dailyDollarCap: "" }), undefined, {});
    assert.ok(saved.ok, JSON.stringify(saved));
    assert.equal("dailyDollarCap" in (JSON.parse(readFileSync(path, "utf8")) as object), false);
  });
});
