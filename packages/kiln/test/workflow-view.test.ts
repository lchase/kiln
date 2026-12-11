import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { loadKilnConfig, type LoadedKilnConfig } from "../src/config.js";
import { overlayMaterialize } from "../src/driver.js";
import { packageRoot } from "../src/paths.js";
import { yakCliPath } from "../src/report.js";
import {
  assertWorkflowName,
  leafStepIds,
  listWorkflowNames,
  materializeWorkflow,
  workflowEntries,
  workflowNamesNeedingTest,
} from "../src/workflow.js";
import { listWorkflowViews, scrub, workflowView, type WorkflowViewEntry } from "../src/workflow-view.js";

const root = packageRoot();
const keep: string[] = [];
const children: ChildProcess[] = [];
const SHIPPED = ["feature", "fix", "investigation", "review"];

after(() => {
  for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
  for (const dir of keep) rmSync(dir, { recursive: true, force: true });
});

function kilnHome(): { dir: string; home: string; config: LoadedKilnConfig; workflowsDir: string } {
  const dir = mkdtempSync(join(tmpdir(), "kiln-wfview-"));
  keep.push(dir);
  const home = join(dir, "home");
  const checkout = join(dir, "web");
  mkdirSync(checkout, { recursive: true });
  const kilnDir = join(home, ".kiln");
  mkdirSync(join(kilnDir, "skills", "local-skill"), { recursive: true });
  writeFileSync(join(kilnDir, "skills", "local-skill", "SKILL.md"), "---\nname: local-skill\ndescription: x\n---\nBody.\n");
  const configPath = join(kilnDir, "kiln.config.json");
  writeFileSync(
    configPath,
    `${JSON.stringify({ adapter: "mock", repos: { web: { path: checkout, test: "npm test" } } }, null, 2)}\n`,
  );
  const config = loadKilnConfig(configPath, { home });
  return { dir, home, config, workflowsDir: config.overlay.workflowsDir };
}

function userWorkflow(workflowsDir: string, name: string, steps: string[]): void {
  mkdirSync(workflowsDir, { recursive: true });
  writeFileSync(
    join(workflowsDir, `${name}.yaml`),
    [
      `name: ${name}`,
      'version: "1"',
      "inputSchema:",
      "  inline:",
      "    type: object",
      "    properties:",
      "      title: { type: string }",
      "    required: [title]",
      "steps:",
      ...steps,
      "",
    ].join("\n"),
  );
}

function agentStep(id: string, extra: string[] = [], tools = "[Read]"): string[] {
  return [
    `  - id: ${id}`,
    "    needs: [input]",
    "    agent:",
    "      prompt:",
    `        inline: "Do ${id}."`,
    `      tools: ${tools}`,
    ...extra.map((line) => `      ${line}`),
    `    produces: ${id}`,
  ];
}

function inspectSteps(name: string): unknown {
  const file = join(root, "workflows", `${name}.yaml`);
  const result = spawnSync(process.execPath, [yakCliPath(), "inspect", file], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return (JSON.parse(result.stdout) as { workflow: { steps: unknown } }).workflow.steps;
}

function viewOf(entry: WorkflowViewEntry) {
  assert.ok(entry.view, `${entry.name} has no view: ${entry.error ?? ""}`);
  return entry.view;
}

describe("workflow view model", () => {
  it("has one node per leaf step for every shipped workflow, and the feature loop and review group", async () => {
    const { config } = kilnHome();
    for (const name of SHIPPED) {
      const entry = await workflowView(config, name);
      assert.equal(entry.source, "built-in");
      assert.equal(entry.error, undefined, `${name}: ${entry.error ?? ""}`);
      assert.deepEqual(
        viewOf(entry).nodes.map((node) => node.id),
        leafStepIds(inspectSteps(name)),
      );
    }

    const view = viewOf(await workflowView(config, "feature"));
    const loopSteps = ["build", "verify", "security", "ux", "ui", "code", "standards", "merge"];
    const loop = view.containers.find((container) => container.kind === "loop" && container.id === "revise");
    assert.ok(loop && loop.kind === "loop");
    assert.deepEqual(loop.steps, loopSteps);
    assert.equal(loop.maxIterations, 2);
    assert.match(loop.until, /build\.status == "READY"/);
    for (const id of loopSteps) {
      assert.equal(view.nodes.find((node) => node.id === id)?.container, "revise", id);
    }
    assert.equal(view.nodes.find((node) => node.id === "spec")?.container, null);

    const reviews = view.containers.find(
      (container) => container.kind === "parallel" && container.steps.includes("security"),
    );
    assert.ok(reviews && reviews.kind === "parallel");
    assert.deepEqual(reviews.steps, ["security", "ux", "ui", "code", "standards"]);
    assert.equal(reviews.parent, "revise");

    const spec = view.nodes.find((node) => node.id === "spec");
    assert.equal(spec?.model, "opus");
    assert.deepEqual(spec?.schemaFields, ["goal", "design", "acceptance"]);
    assert.deepEqual(spec?.tools, ["Read", "Grep", "Glob", "Bash", "Write", "Skill"]);
    assert.deepEqual(view.edges.find((edge) => edge.to === "spec"), { from: "input", to: "spec", artifact: "input" });
    assert.deepEqual(
      view.edges.find((edge) => edge.to === "build" && edge.artifact === "merge"),
      { from: "merge", to: "build", artifact: "merge", previousRound: true },
    );
    assert.deepEqual(view.edges.find((edge) => edge.to === "verify" && edge.artifact === "build"), {
      from: "build",
      to: "verify",
      artifact: "build",
    });
    assert.deepEqual(view.edges.find((edge) => edge.to === "evidence" && edge.artifact === "rounds"), {
      from: "revise",
      to: "evidence",
      artifact: "rounds",
    });
    const verify = view.nodes.find((node) => node.id === "verify");
    assert.equal(verify?.kind, "command");
    assert.equal(verify?.prompt, null);
    assert.equal(JSON.stringify(view).includes("skillDirs"), false);
    assert.equal(JSON.stringify(view).includes(config.kilnDir), false);
  });

  it("reports skills as all, none, or the names", async () => {
    const { config, workflowsDir } = kilnHome();
    userWorkflow(workflowsDir, "skilled", [
      ...agentStep("absent"),
      ...agentStep("empty", ["skills: []"]),
      ...agentStep("named", ["skills: [tdd]"]),
    ]);
    const view = viewOf(await workflowView(config, "skilled"));
    const skills = Object.fromEntries(view.nodes.map((node) => [node.id, node.skills]));
    assert.deepEqual(skills, { absent: "all", empty: [], named: ["tdd"] });
    assert.deepEqual(view.nodes[0]?.prompt, { inline: "Do absent." });
    assert.deepEqual(view.nodes[0]?.schemaFields, []);

    const feature = viewOf(await workflowView(config, "feature"));
    assert.deepEqual(feature.nodes.find((node) => node.id === "build")?.skills, ["tdd"]);
  });

  it("splits each Kiln prompt into preamble and factory body that compose to the launch file", async () => {
    const { config } = kilnHome();
    for (const name of SHIPPED) {
      const view = viewOf(await workflowView(config, name));
      const launchDir = mkdtempSync(join(tmpdir(), "kiln-wfview-launch-"));
      keep.push(launchDir);
      const rendered = materializeWorkflow(launchDir, "launch", name, overlayMaterialize(config));
      const promptDir = join(launchDir, "rendered", "launch");
      const files = readdirSync(promptDir).filter((file) => file.endsWith(".md"));
      const agents = view.nodes.filter((node) => node.kind === "agent");
      assert.ok(agents.length > 0, name);
      for (const node of agents) {
        const prompt = node.prompt;
        assert.ok(prompt && "preamble" in prompt, `${name}/${node.id} prompt is not split`);
        assert.match(prompt.preambleRel, /^prompts\/kiln\/[a-z0-9-]+\.md$/);
        const composed =
          prompt.factory === null
            ? `${prompt.preamble.trimEnd()}\n`
            : `${prompt.preamble.trimEnd()}\n\n${prompt.factory.trimStart()}`;
        const stem = prompt.preambleRel.slice("prompts/kiln/".length, -".md".length);
        const file = files.find((item) => new RegExp(`^${stem}-[0-9a-f]{16}\\.md$`).test(item));
        assert.ok(file, `${name}/${node.id}: no launch prompt for ${stem}`);
        assert.equal(composed, readFileSync(join(promptDir, file), "utf8"), `${name}/${node.id}`);
        assert.ok(readFileSync(rendered, "utf8").includes(file));
      }
    }
  });

  it("gives every entry an error row when yak is missing or has no inspect command", async () => {
    const { dir, config } = kilnHome();
    const missing = await listWorkflowViews(config, { yakCli: join(dir, "no-such-yak.js") });
    const stub = join(dir, "old-yak.js");
    writeFileSync(stub, "console.error(\"error: unknown command 'inspect'\");\nprocess.exit(1);\n");
    chmodSync(stub, 0o755);
    const old = await listWorkflowViews(config, { yakCli: stub });
    for (const list of [missing, old]) {
      assert.deepEqual(
        list.map((entry) => entry.name),
        SHIPPED,
      );
      for (const entry of list) {
        assert.equal(entry.view, undefined);
        assert.match(entry.error ?? "", /installed yak has no `inspect` command/);
        assert.match(entry.error ?? "", /@lchase\/yak/);
      }
    }
  });

  it("lists a broken user workflow with its error and keeps the built-in views", async () => {
    const { config, workflowsDir, home } = kilnHome();
    mkdirSync(workflowsDir, { recursive: true });
    writeFileSync(join(workflowsDir, "broken.yaml"), "name: broken\nsteps: [\n  - id: x\n  : : :\n");
    userWorkflow(workflowsDir, "badtool", agentStep("odd", [], "[Read, Frobnicate]"));
    const list = await listWorkflowViews(config);
    assert.deepEqual(
      list.map((entry) => entry.name),
      ["badtool", "broken", ...SHIPPED],
    );
    const byName = new Map(list.map((entry) => [entry.name, entry]));
    assert.equal(byName.get("broken")?.source, "user");
    assert.ok(byName.get("broken")?.error);
    assert.equal(byName.get("broken")?.view, undefined);
    assert.match(byName.get("badtool")?.error ?? "", /Frobnicate/);
    for (const name of SHIPPED) {
      assert.ok(byName.get(name)?.view, `${name}: ${byName.get(name)?.error ?? ""}`);
      assert.equal(byName.get(name)?.error, undefined);
    }
    assert.equal(JSON.stringify(list).includes(home), false, "list leaks the home path");
  });

  it("shows a user file reusing a built-in name as an error entry without breaking the list", async () => {
    const { config, workflowsDir } = kilnHome();
    userWorkflow(workflowsDir, "feature", agentStep("only"));
    assert.deepEqual(
      workflowEntries(workflowsDir).filter((entry) => entry.name === "feature"),
      [
        { name: "feature", source: "built-in" },
        { name: "feature", source: "user", error: "reuses built-in name, rename it" },
      ],
    );
    assert.deepEqual(listWorkflowNames(workflowsDir), SHIPPED);
    assert.ok(workflowNamesNeedingTest(workflowsDir).includes("feature"));
    assert.throws(() => assertWorkflowName("feature", workflowsDir), /reuses a shipped workflow name/);
    assert.throws(
      () => materializeWorkflow(config.kilnDir, "j1", "feature", { workflowsDir }),
      /reuses a shipped workflow name/,
    );

    const list = await listWorkflowViews(config);
    const features = list.filter((entry) => entry.name === "feature");
    assert.equal(features.length, 2);
    assert.ok(features[0]?.view, features[0]?.error);
    assert.deepEqual(features[1], { name: "feature", source: "user", error: "reuses built-in name, rename it" });
    assert.deepEqual(await workflowView(config, "feature"), features[1]);
  });
});

interface RunningServe {
  url: string;
  child: ChildProcess;
}

function startServe(cwd: string, home: string): Promise<RunningServe> {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
  delete env.KILN_HOME;
  const child = spawn(process.execPath, [join(root, "dist", "cli.js"), "serve", "--port", "0", "--no-tick"], {
    cwd,
    env,
  });
  children.push(child);
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  let out = "";
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`serve did not listen\n${out}`)), 10_000);
    child.stdout?.on("data", (chunk: string) => {
      out += chunk;
      const match = out.match(/listening (http:\/\/127\.0\.0\.1:\d+)/);
      if (match?.[1]) {
        clearTimeout(timer);
        resolve({ url: match[1], child });
      }
    });
    child.stderr?.on("data", (chunk: string) => {
      out += chunk;
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`serve exited ${code}\n${out}`));
    });
  });
}

describe("workflow view error text", () => {
  it("replaces rendered paths with the workflow file name and drops other absolute paths", () => {
    const kilnDir = "/home/someone/.kiln";
    const text = scrub(
      `bad step in /home/someone/.kiln/views/rendered/spike/spike.yaml at /home/someone/.kiln/workflows/spike.yaml, see /opt/secret/thing.md`,
      { kilnDir },
      "spike",
    );
    assert.equal(text, "bad step in spike.yaml at <kiln>/workflows/spike.yaml, see <path>");
  });
});

describe("workflow JSON routes", () => {
  it("serve the list and one view without CSRF and without paths outside the Kiln dir", async () => {
    const { dir, home, workflowsDir } = kilnHome();
    userWorkflow(workflowsDir, "badtool", agentStep("odd", [], "[Read, Frobnicate]"));
    const serve = await startServe(dir, home);
    const repo = join(root, "..", "..");

    const list = await fetch(`${serve.url}/workflows.json`);
    assert.equal(list.status, 200);
    assert.match(list.headers.get("content-type") ?? "", /application\/json/);
    const listBody = await list.text();
    const parsed = JSON.parse(listBody) as { workflows: WorkflowViewEntry[] };
    assert.deepEqual(
      parsed.workflows.map((entry) => entry.name),
      ["badtool", ...SHIPPED],
    );

    const one = await fetch(`${serve.url}/workflows/feature.json`);
    assert.equal(one.status, 200);
    const oneBody = await one.text();
    const feature = JSON.parse(oneBody) as WorkflowViewEntry;
    assert.equal(feature.name, "feature");
    assert.ok(feature.view?.nodes.some((node) => node.id === "build"));

    const unknown = await fetch(`${serve.url}/workflows/nope.json`);
    assert.equal(unknown.status, 404);
    assert.ok((JSON.parse(await unknown.text()) as { error?: string }).error);
    const escape = await fetch(`${serve.url}/workflows/..%2Fx.json`);
    assert.equal(escape.status, 400);

    for (const body of [listBody, oneBody]) {
      assert.equal(body.includes("skillDirs"), false);
      assert.equal(body.includes(home), false, "body has the test home");
      assert.equal(body.includes(dir), false, "body has the temp dir");
      assert.equal(body.includes(repo), false, "body has the repo path");
      assert.equal(body.includes(root), false, "body has the package path");
    }
  });
});

describe("workflow page and file routes", () => {
  it("answer a review thread only with the CSRF token, a known action and a thread that is waiting", async () => {
    const { dir, home } = kilnHome();
    const serve = await startServe(dir, home);
    const shell = await (await fetch(`${serve.url}/`)).text();
    const token = /data-csrf="([^"]+)"/.exec(shell)?.[1];
    assert.ok(token);
    const send = (body: unknown, withToken: boolean, raw?: string) =>
      fetch(`${serve.url}/api/jobs/nojob/thread`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(withToken ? { "X-Kiln-CSRF": token } : {}) },
        body: raw ?? JSON.stringify(body),
      });
    assert.equal((await send({ threadId: "T", action: "decline" }, false)).status, 403);
    assert.equal((await send({ threadId: "T", action: "merge" }, true)).status, 400);
    assert.equal((await send({ action: "fix" }, true)).status, 400);
    assert.equal((await send({ threadId: "T", action: "fix", note: "x".repeat(2001) }, true)).status, 400);
    assert.equal((await send(undefined, true, "not json")).status, 400);
    assert.equal((await send({ threadId: "T", action: "later" }, true)).status, 404);
  });

  it("serve the page, and clone, diff and delete only with the CSRF token", async () => {
    const { dir, home, workflowsDir } = kilnHome();
    const serve = await startServe(dir, home);
    assert.equal((await fetch(`${serve.url}/workflows/feature`)).status, 200);
    assert.equal((await fetch(`${serve.url}/workflows/nope`)).status, 404);

    const send = (path: string, body: unknown, token?: string) =>
      fetch(`${serve.url}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { "X-Kiln-CSRF": token } : {}) },
        body: JSON.stringify(body),
      });
    assert.equal((await send("/api/workflows/clone", { from: "fix", name: "mine" })).status, 403);
    assert.equal(existsSync(join(workflowsDir, "mine.yaml")), false);

    const shell = await (await fetch(`${serve.url}/`)).text();
    const token = /data-csrf="([^"]+)"/.exec(shell)?.[1];
    assert.ok(token, "the shell carries the CSRF token");

    assert.equal((await send("/api/workflows/clone", { from: "fix", name: "mine" }, token)).status, 200);
    assert.equal((await send("/api/workflows/clone", { from: "fix", name: "../escape" }, token)).status, 400);
    assert.equal((await send("/api/workflows/clone", { from: "fix", name: "feature" }, token)).status, 409);
    const diff = await fetch(`${serve.url}/api/workflows/mine/diff`);
    assert.deepEqual(await diff.json(), { copiedFrom: "fix", diff: "" });
    const listed = (await (await fetch(`${serve.url}/workflows.json`)).json()) as { workflows: (WorkflowViewEntry & { copiedFrom?: string })[] };
    assert.equal(listed.workflows.find((entry) => entry.name === "mine")?.copiedFrom, "fix");

    // The editor: read the text, check it without saving, and save it with the hash it opened with.
    assert.equal((await fetch(`${serve.url}/workflows/mine/edit`)).status, 200);
    assert.equal((await fetch(`${serve.url}/workflows/nope/edit`)).status, 404);
    const opened = (await (await fetch(`${serve.url}/api/workflows/mine/source`)).json()) as { text: string; base: string; copiedFrom: string };
    assert.equal(opened.copiedFrom, "fix");
    assert.equal((await fetch(`${serve.url}/api/workflows/fix/source`)).status, 409);
    const put = (name: string, body: unknown, withToken = true) =>
      fetch(`${serve.url}/api/workflows/${name}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...(withToken ? { "X-Kiln-CSRF": token } : {}) },
        body: JSON.stringify(body),
      });
    assert.equal((await send("/api/workflows/mine/check", { text: opened.text })).status, 403);
    const good = (await (await send("/api/workflows/mine/check", { text: opened.text }, token)).json()) as { view?: { nodes: unknown[] }; error?: string };
    assert.ok(good.view?.nodes.length && !good.error);
    const bad = (await (await send("/api/workflows/mine/check", { text: "steps: [" }, token)).json()) as { error?: string };
    assert.ok(bad.error);
    // The step panel: a pure text change, so nothing is written until the editor saves.
    assert.equal((await send("/api/workflows/mine/step", { text: opened.text, step: "build", model: "sonnet" })).status, 403);
    const stepped = await send("/api/workflows/mine/step", { text: opened.text, step: "build", model: "sonnet" }, token);
    assert.equal(stepped.status, 200);
    const steppedText = ((await stepped.json()) as { text: string }).text;
    assert.equal(steppedText, opened.text.replace("      model: opus", "      model: sonnet"));
    assert.equal(readFileSync(join(workflowsDir, "mine.yaml"), "utf8"), opened.text, "the file on disk is not touched");
    assert.equal((await send("/api/workflows/mine/step", { text: opened.text, step: "land", model: "sonnet" }, token)).status, 400);
    assert.equal((await send("/api/workflows/mine/step", { text: opened.text, step: "build", skills: ["a b"] }, token)).status, 400);
    assert.equal((await send("/api/workflows/fix/step", { text: opened.text, step: "build", model: "sonnet" }, token)).status, 409);
    assert.equal((await put("mine", { text: opened.text, base: opened.base }, false)).status, 403);
    assert.equal((await put("mine", { text: "steps: [", base: opened.base })).status, 422);
    assert.equal((await put("fix", { text: opened.text, base: opened.base })).status, 409);
    const edited = `# a note\n${opened.text}`;
    const saved = await put("mine", { text: edited, base: opened.base });
    assert.equal(saved.status, 200);
    assert.equal(readFileSync(join(workflowsDir, "mine.yaml"), "utf8"), edited);
    assert.equal((await put("mine", { text: edited, base: opened.base })).status, 409, "the old base is stale after a save");

    assert.equal((await send("/api/workflows/delete", { name: "fix" }, token)).status, 409);
    assert.equal((await send("/api/workflows/delete", { name: "mine" }, token)).status, 200);
    assert.equal(existsSync(join(workflowsDir, "mine.yaml")), false);
  });
});
