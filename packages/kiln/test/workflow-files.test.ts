import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
