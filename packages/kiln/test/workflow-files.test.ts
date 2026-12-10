import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { loadKilnConfig, type LoadedKilnConfig } from "../src/config.js";
import { writeJob } from "../src/jobs.js";
import {
  USER_WORKFLOW_NAME,
  WorkflowFileError,
  cloneWorkflow,
  copiedFromOf,
  deleteWorkflow,
  workflowDiff,
  MAX_WORKFLOW_BYTES,
  checkWorkflow,
  readWorkflowSource,
  saveWorkflow,
} from "../src/workflow-files.js";

const keep: string[] = [];
after(() => {
  for (const dir of keep) rmSync(dir, { recursive: true, force: true });
});

function kiln(extra: Record<string, unknown> = {}): LoadedKilnConfig {
  const dir = mkdtempSync(join(tmpdir(), "kiln-wffiles-"));
  keep.push(dir);
  const checkout = join(dir, "web");
  mkdirSync(checkout, { recursive: true });
  const kilnDir = join(dir, "home", ".kiln");
  mkdirSync(kilnDir, { recursive: true });
  const configPath = join(kilnDir, "kiln.config.json");
  writeFileSync(configPath, `${JSON.stringify({ adapter: "mock", repos: { web: { path: checkout, test: "npm test" } }, ...extra })}\n`);
  return loadKilnConfig(configPath, { home: join(dir, "home") });
}

const refused = (status: number) => (error: unknown) => error instanceof WorkflowFileError && error.statusCode === status;

describe("cloning a workflow", () => {
  it("writes a copy into the overlay folder with its origin on the first line", () => {
    const config = kiln();
    assert.deepEqual(cloneWorkflow(config, "fix", "my-fix"), { name: "my-fix", copiedFrom: "fix" });
    const text = readFileSync(join(config.overlay.workflowsDir, "my-fix.yaml"), "utf8");
    assert.equal(text.split("\n")[0], "# kiln: copied from fix");
    assert.equal(copiedFromOf(text), "fix");
    assert.ok(text.includes("kiln-fix") || text.includes("name:"));
  });

  it("still finds the origin after lines are added above it", () => {
    assert.equal(copiedFromOf("# my note\n# kiln: copied from fix\nname: x\n"), "fix");
    assert.equal(copiedFromOf("name: x\n# kiln: copied fromfix\n"), undefined);
  });

  it("copies one of your own workflows too, and refuses a name you already have", () => {
    const config = kiln();
    cloneWorkflow(config, "fix", "one");
    cloneWorkflow(config, "one", "two");
    assert.equal(copiedFromOf(readFileSync(join(config.overlay.workflowsDir, "two.yaml"), "utf8")), "one");
    assert.throws(() => cloneWorkflow(config, "fix", "one"), refused(409));
  });

  it("refuses built-in names, unknown sources, and names that could leave the folder", () => {
    const config = kiln();
    assert.throws(() => cloneWorkflow(config, "fix", "feature"), refused(409));
    assert.throws(() => cloneWorkflow(config, "nope", "ok"), refused(404));
    for (const bad of ["../evil", "a/b", "Upper", "-lead", "", "a".repeat(41), "dot.name"]) {
      assert.throws(() => cloneWorkflow(config, "fix", bad), refused(400), bad);
    }
    assert.throws(() => cloneWorkflow(config, 1, "ok"), refused(400));
    assert.equal(existsSync(join(config.overlay.workflowsDir, "evil.yaml")), false);
  });

  it("accepts the documented name pattern", () => {
    assert.ok(USER_WORKFLOW_NAME.test("db-change-2"));
    assert.ok(!USER_WORKFLOW_NAME.test("db_change"));
  });
});

describe("deleting a workflow", () => {
  it("removes a workflow of yours", () => {
    const config = kiln();
    cloneWorkflow(config, "fix", "gone");
    deleteWorkflow(config, "gone");
    assert.equal(existsSync(join(config.overlay.workflowsDir, "gone.yaml")), false);
  });

  it("deletes a workflow whose name is also an Object property", () => {
    const config = kiln();
    cloneWorkflow(config, "fix", "constructor");
    deleteWorkflow(config, "constructor");
    assert.equal(existsSync(join(config.overlay.workflowsDir, "constructor.yaml")), false);
  });

  it("refuses a built-in, an unknown name, and a bad name", () => {
    const config = kiln();
    assert.throws(() => deleteWorkflow(config, "fix"), refused(409));
    assert.throws(() => deleteWorkflow(config, "missing"), refused(404));
    assert.throws(() => deleteWorkflow(config, "../x"), refused(400));
  });

  it("refuses while a job names it", () => {
    const config = kiln();
    cloneWorkflow(config, "fix", "busy");
    writeJob(config, { workflow: "busy", repo: "web", specText: "# Do it\n", title: "Do it", dependsOn: [], source: { kind: "prompt", ref: "x" } });
    assert.throws(() => deleteWorkflow(config, "busy"), (error: unknown) => refused(409)(error) && /1 job/.test(String(error)));
  });

  it("refuses while a route or a sandbox setting names it", () => {
    const config = kiln({
      triggers: [{ id: "t1", kind: "schedule", cron: "0 9 * * *" }],
      routes: [{ id: "r1", trigger: "t1", action: "create", workflow: "used", repo: "web" }],
    });
    cloneWorkflow(config, "fix", "used");
    assert.throws(() => deleteWorkflow(config, "used"), (error: unknown) => refused(409)(error) && /1 route/.test(String(error)));
    assert.ok(existsSync(join(config.overlay.workflowsDir, "used.yaml")));
  });
});

describe("the diff against the original", () => {
  it("is empty for a fresh copy and shows an edit as a hunk without file paths", async () => {
    const config = kiln();
    cloneWorkflow(config, "fix", "diffy");
    assert.deepEqual(await workflowDiff(config, "diffy"), { copiedFrom: "fix", diff: "" });
    const file = join(config.overlay.workflowsDir, "diffy.yaml");
    writeFileSync(file, readFileSync(file, "utf8").replace("version:", "version: # edited\n#"));
    const { diff } = await workflowDiff(config, "diffy");
    assert.ok(diff.startsWith("@@"));
    assert.ok(diff.includes("+version: # edited"));
    assert.ok(!diff.includes(config.overlay.workflowsDir));
  });

  it("refuses a workflow that was not copied from a built-in", async () => {
    const config = kiln();
    mkdirSync(config.overlay.workflowsDir, { recursive: true });
    writeFileSync(join(config.overlay.workflowsDir, "hand.yaml"), "name: hand\n");
    await assert.rejects(workflowDiff(config, "hand"), refused(404));
    await assert.rejects(workflowDiff(config, "absent"), refused(404));
  });
});

describe("editing a workflow of yours", () => {
  const mine = (config: LoadedKilnConfig, from = "fix", name = "mine") => {
    cloneWorkflow(config, from, name);
    return join(config.overlay.workflowsDir, `${name}.yaml`);
  };

  it("reads the text with a hash and the origin, and refuses a built-in", () => {
    const config = kiln();
    mine(config);
    const source = readWorkflowSource(config, "mine");
    assert.equal(source.copiedFrom, "fix");
    assert.match(source.base, /^[0-9a-f]{64}$/);
    assert.ok(source.text.startsWith("# kiln: copied from fix\n"));
    assert.throws(() => readWorkflowSource(config, "fix"), refused(409));
    assert.throws(() => readWorkflowSource(config, "absent"), refused(404));
  });

  it("checks text without writing it: a good edit draws, a bad one says why", async () => {
    const config = kiln();
    const file = mine(config);
    const before = readFileSync(file, "utf8");
    const good = await checkWorkflow(config, "mine", before);
    assert.equal(good.error, undefined);
    assert.ok(good.view?.nodes.length);
    const broken = await checkWorkflow(config, "mine", before.replace("steps:", "steps:\n  - id: a\n   kind: command"));
    assert.match(broken.error ?? "", /line \d+/);
    assert.equal(broken.view, undefined);
    assert.equal(readFileSync(file, "utf8"), before);
  });

  it("keeps two checks of one workflow apart, and leaves no rendered folders behind", async () => {
    const config = kiln();
    const file = mine(config);
    const text = readFileSync(file, "utf8");
    const broken = text.replace("steps:", "steps:\n  - id: a\n   kind: command");
    for (let round = 0; round < 3; round++) {
      const [good, bad] = await Promise.all([checkWorkflow(config, "mine", text), checkWorkflow(config, "mine", broken)]);
      assert.equal(good.error, undefined, "the good text is not judged as the broken text");
      assert.ok(good.view);
      assert.ok(bad.error);
    }
    const rendered = join(config.kilnDir, "views", "rendered");
    const left = existsSync(rendered) ? readdirSync(rendered).filter((entry) => entry.startsWith("edit-")) : [];
    assert.deepEqual(left, []);
  });

  it("warns, without refusing, when a step the original had is gone", async () => {
    const config = kiln();
    mine(config, "feature", "lean");
    const text = readWorkflowSource(config, "lean").text;
    assert.deepEqual((await checkWorkflow(config, "lean", text)).warnings, []);
    const at = text.indexOf("  - id: land");
    assert.ok(at > 0);
    const result = await checkWorkflow(config, "lean", text.slice(0, at));
    assert.equal(result.error, undefined);
    assert.deepEqual(result.warnings, ["land is in feature but not here. Kiln may rely on it."]);
  });

  it("saves good text, returns the new hash, and leaves no side file", async () => {
    const config = kiln();
    const file = mine(config);
    const opened = readWorkflowSource(config, "mine");
    const edited = opened.text.replace("# kiln: copied from fix\n", "# kiln: copied from fix\n# my note\n");
    const saved = await saveWorkflow(config, "mine", edited, opened.base);
    assert.equal(readFileSync(file, "utf8"), edited);
    assert.equal(saved.base, readWorkflowSource(config, "mine").base);
    assert.deepEqual(readdirSync(config.overlay.workflowsDir).filter((entry) => entry.endsWith(".tmp")), []);
  });

  it("refuses text yak rejects, and leaves the file as it was", async () => {
    const config = kiln();
    const file = mine(config);
    const opened = readWorkflowSource(config, "mine");
    await assert.rejects(saveWorkflow(config, "mine", opened.text.replace("steps:", "steps:\n  - id: a\n   kind: command"), opened.base), refused(422));
    assert.equal(readFileSync(file, "utf8"), opened.text);
  });

  it("refuses a save when the file changed since it was opened", async () => {
    const config = kiln();
    const file = mine(config);
    const opened = readWorkflowSource(config, "mine");
    writeFileSync(file, `${opened.text}# changed elsewhere\n`);
    await assert.rejects(saveWorkflow(config, "mine", opened.text, opened.base), refused(409));
    assert.ok(readFileSync(file, "utf8").endsWith("# changed elsewhere\n"));
  });

  it("refuses a built-in, a missing workflow, oversize text, and a missing hash", async () => {
    const config = kiln();
    mine(config);
    const { text, base } = readWorkflowSource(config, "mine");
    await assert.rejects(saveWorkflow(config, "fix", text, base), refused(409));
    await assert.rejects(saveWorkflow(config, "absent", text, base), refused(404));
    await assert.rejects(saveWorkflow(config, "../x", text, base), refused(400));
    await assert.rejects(saveWorkflow(config, "mine", "x".repeat(MAX_WORKFLOW_BYTES + 1), base), refused(400));
    await assert.rejects(saveWorkflow(config, "mine", text, undefined), refused(400));
    await assert.rejects(saveWorkflow(config, "mine", 5, base), refused(400));
  });
});
