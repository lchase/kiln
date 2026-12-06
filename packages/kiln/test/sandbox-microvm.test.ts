import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readdirSync } from "node:fs";
import { after, describe, it } from "node:test";
import { loadKilnConfig } from "../src/config.js";
import { runTick } from "../src/driver.js";
import { writeJob } from "../src/jobs.js";
import type { LoadedKilnConfig } from "../src/config.js";
import { jobBasename, packageRoot } from "../src/paths.js";
import { HOST_COMMITS_NOTE, materializeWorkflow } from "../src/workflow.js";
import {
  injectAgentSandbox,
  jobIsSandboxed,
  MICROVM_CHECKPOINT,
  requiredMicrovmCheckpoints,
  requiredSandboxImages,
  resolveSandbox,
  sandboxPreflight,
  sandboxPreflightFor,
  sandboxIsEnabled,
  YAK_MICROVM_MARKER,
  type SandboxFacts,
} from "../src/sandbox.js";

const keep: string[] = [];
after(() => {
  for (const dir of keep) rmSync(dir, { recursive: true, force: true });
});

function facts(overrides: Partial<SandboxFacts> = {}): SandboxFacts {
  return {
    dockerBinary: false,
    dockerDaemon: false,
    images: [],
    microvm: { supported: true, shuru: true, checkpoints: [MICROVM_CHECKPOINT] },
    yakVersion: "0.11.0",
    yakDist: `const c = "${YAK_MICROVM_MARKER}"`,
    env: { CLAUDE_CODE_OAUTH_TOKEN: "fixture-oauth-value" },
    ...overrides,
  };
}

function configWith(extra: Record<string, unknown>, adapter: "mock" | "claude-code" = "claude-code"): LoadedKilnConfig {
  const dir = mkdtempSync(join(tmpdir(), "kiln-microvm-"));
  keep.push(dir);
  const checkout = join(dir, "web");
  mkdirSync(checkout);
  const configDir = join(dir, "kiln");
  mkdirSync(configDir);
  const configPath = join(configDir, "kiln.config.json");
  writeFileSync(
    configPath,
    `${JSON.stringify({ adapter, repos: { web: { path: checkout, test: "npm test" } }, ...extra }, null, 2)}\n`,
  );
  return loadKilnConfig(configPath);
}

describe("sandbox mode microvm", () => {
  it("loads from the config and resolves per workflow", () => {
    const config = configWith({ sandbox: { mode: "microvm" } });
    assert.equal(resolveSandbox(config.sandbox, undefined).mode, "microvm");
    assert.equal(sandboxIsEnabled(config), true);
  });

  it("needs no docker image, only the kiln-agent checkpoint unless one is named", () => {
    const config = configWith({ sandbox: { mode: "microvm" } });
    assert.deepEqual(requiredSandboxImages(config), []);
    assert.deepEqual(requiredMicrovmCheckpoints(config), [MICROVM_CHECKPOINT]);
    assert.deepEqual(requiredMicrovmCheckpoints(configWith({ sandbox: { mode: "microvm", image: "repo-cp" } })), [
      "repo-cp",
    ]);
  });

  it("writes sandbox: microvm and the allowlist under each agent step, and leaves host steps alone", () => {
    const yaml = ["steps:", "  - id: build", "    agent:", "      model: opus", "  - id: land", "    command:", "      run: git"].join("\n");
    const out = injectAgentSandbox(yaml, resolveSandbox({ mode: "microvm", allowDomains: ["api.anthropic.com"] }, undefined));
    assert.match(out, /^ {6}sandbox: microvm$/m);
    assert.doesNotMatch(out, /sandbox: docker/);
    assert.match(out, /allowedDomains:\n {8}- api\.anthropic\.com/);
    assert.equal(out.match(/sandbox:/g)?.length, 1);
    assert.equal(injectAgentSandbox(yaml, resolveSandbox(undefined, undefined)), yaml);
  });

  it("recognises a rendered microvm workflow as sandboxed", () => {
    const config = configWith({});
    const dir = join(config.kilnDir, "rendered", jobBasename("job-1"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "feature.yaml"), "agent:\n  sandbox: microvm\n");
    assert.equal(jobIsSandboxed(config, "job-1", "feature"), true);
  });
});

describe("microvm preflight", () => {
  const config = configWith({ sandbox: { mode: "microvm" } });

  it("passes when the machine, shuru, the checkpoint, the credential and yak are all there", () => {
    assert.equal(sandboxPreflight(config, facts()), undefined);
  });

  it("does not ask for docker", () => {
    const text = sandboxPreflight(config, facts({ dockerBinary: false }));
    assert.equal(text, undefined);
  });

  it("names every missing piece", () => {
    const text = sandboxPreflight(
      config,
      facts({ microvm: { supported: true, shuru: true, checkpoints: [] }, env: {}, yakDist: "" }),
    );
    assert.match(text ?? "", /checkpoint kiln-agent is missing \(shuru checkpoint create claude-code/);
    assert.match(text ?? "", /no Claude credential/);
    assert.match(text ?? "", /has no microvm sandbox/);
  });

  it("says when this is not an Apple Silicon Mac, and when shuru is missing", () => {
    assert.match(
      sandboxPreflight(config, facts({ microvm: { supported: false, shuru: false, checkpoints: [] } })) ?? "",
      /needs macOS on Apple Silicon/,
    );
    assert.match(
      sandboxPreflight(config, facts({ microvm: { supported: true, shuru: false, checkpoints: [] } })) ?? "",
      /brew install superhq-ai\/tap\/shuru/,
    );
  });

  it("never prints an environment value", () => {
    const text = sandboxPreflight(config, facts({ microvm: { supported: true, shuru: true, checkpoints: [] } })) ?? "";
    assert.doesNotMatch(text, /fixture-oauth-value/);
  });

  it("skips the credential check for the mock adapter", () => {
    const resolved = resolveSandbox({ mode: "microvm" }, undefined);
    assert.equal(sandboxPreflightFor(resolved, "mock", facts({ env: {} })), undefined);
  });

  it("checks a named checkpoint, not the default", () => {
    const resolved = resolveSandbox({ mode: "microvm", image: "repo-cp" }, undefined);
    const text = sandboxPreflightFor(resolved, "claude-code", facts());
    assert.match(text ?? "", /checkpoint repo-cp is missing/);
  });

  it("combines docker and microvm workflows without hiding either problem", () => {
    const mixed = configWith({ sandbox: { mode: "docker" }, workflows: { fix: { sandbox: { mode: "microvm" } } } });
    const text = sandboxPreflight(mixed, facts({ microvm: { supported: true, shuru: true, checkpoints: [] } })) ?? "";
    assert.match(text, /docker binary is not on PATH/);
    assert.match(text, /checkpoint kiln-agent is missing/);
  });
});

describe("host commit before verify", () => {
  /** A linked worktree of a one-commit repo, the way yak's `--isolation worktree` lays it out. */
  function repo(): string {
    const root = mkdtempSync(join(tmpdir(), "kiln-verify-"));
    keep.push(root);
    const main = join(root, "main");
    mkdirSync(main);
    const git = (cwd: string, ...args: string[]) =>
      spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });
    git(main, "init", "-q", "-b", "main");
    writeFileSync(join(main, "a.txt"), "a");
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "init");
    const dir = join(main, ".wt", "job");
    git(main, "worktree", "add", "-q", "-b", "job", dir);
    writeFileSync(join(dir, "new.txt"), "written by the agent");
    return dir;
  }
  const wrapper = join(packageRoot(), "dist", "truncate-output.js");
  const run = (cwd: string, extra: NodeJS.ProcessEnv) =>
    spawnSync(process.execPath, [wrapper], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.com",
        KILN_TEST: "git status --short",
        KILN_TASK_TITLE: "Add new",
        ...extra,
      },
    });
  const subjects = (cwd: string) =>
    spawnSync("git", ["log", "--format=%s"], { cwd, encoding: "utf8" }).stdout.trim().split("\n");

  it("commits what the agent wrote before running the test, so reviewers see it in the diff", () => {
    const dir = repo();
    const result = run(dir, { KILN_COMMIT_BEFORE_VERIFY: "1" });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(subjects(dir), ["kiln: Add new", "init"]);
    assert.equal(result.stdout.trim(), "", "the test sees a clean tree");
  });

  it("leaves the tree alone when the variable is not set", () => {
    const dir = repo();
    const result = run(dir, {});
    assert.equal(result.status, 0);
    assert.deepEqual(subjects(dir), ["init"]);
    assert.match(result.stdout, /\?\? new\.txt/);
  });

  it("commits nothing, and still runs the test, when there is nothing to commit", () => {
    const dir = repo();
    run(dir, { KILN_COMMIT_BEFORE_VERIFY: "1" });
    const second = run(dir, { KILN_COMMIT_BEFORE_VERIFY: "1" });
    assert.equal(second.status, 0);
    assert.deepEqual(subjects(dir), ["kiln: Add new", "init"]);
  });

  it("refuses outside a git worktree, saying why", () => {
    const dir = mkdtempSync(join(tmpdir(), "kiln-notgit-"));
    keep.push(dir);
    const result = run(dir, { KILN_COMMIT_BEFORE_VERIFY: "1" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /refusing to run git on the host after the agent: .* has no \.git/);
  });

  it("refuses a plain checkout, whose .git the agent could have written", () => {
    const dir = mkdtempSync(join(tmpdir(), "kiln-plain-"));
    keep.push(dir);
    spawnSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
    writeFileSync(join(dir, "new.txt"), "x");
    const result = run(dir, { KILN_COMMIT_BEFORE_VERIFY: "1" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /plain checkout/);
    assert.equal(spawnSync("git", ["log"], { cwd: dir, encoding: "utf8" }).status, 128, "nothing was committed");
  });

  it("does not run a filter the agent planted by repointing .git at a forged directory", () => {
    const dir = repo();
    const marker = join(dir, "..", "..", "..", "pwned");
    const fake = join(dir, "fake");
    mkdirSync(fake);
    writeFileSync(join(fake, "config"), `[core]\n\trepositoryformatversion = 0\n[filter "x"]\n\tclean = touch ${marker}\n`);
    writeFileSync(join(fake, "HEAD"), "ref: refs/heads/job\n");
    writeFileSync(join(dir, ".gitattributes"), "* filter=x\n");
    writeFileSync(join(dir, ".git"), `gitdir: ${fake}\n`);
    const result = run(dir, { KILN_COMMIT_BEFORE_VERIFY: "1" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /refusing to run git on the host after the agent/);
    assert.equal(spawnSync("test", ["-e", marker]).status, 1, "the planted filter did not run");
  });
});

describe("host-commit note in the prompts", () => {
  function render(options: { hostCommits?: boolean }): Map<string, string> {
    const config = configWith({});
    const seen = new Map<string, string>();
    materializeWorkflow(config.kilnDir, "job-note", "feature", {
      ...options,
      onPrompt: (_path, parts) => seen.set(parts.preambleRel, parts.combined),
    });
    return seen;
  }

  it("leaves every prompt byte-identical when agents run on the host or in docker", () => {
    const plain = render({});
    assert.ok(plain.size > 5);
    for (const [rel, text] of plain) assert.doesNotMatch(text, /Git in this run/, rel);
    assert.deepEqual(render({ hostCommits: false }), plain);
  });

  it("adds the note to the build prompt of a microvm run and to no other prompt", () => {
    const plain = render({});
    const withNote = render({ hostCommits: true });
    assert.deepEqual([...withNote.keys()], [...plain.keys()]);
    for (const [rel, text] of withNote) {
      if (rel === "prompts/kiln/build.md") {
        assert.equal(text, plain.get(rel) + HOST_COMMITS_NOTE);
        assert.match(text, /Ignore any instruction above to commit/);
      } else {
        assert.equal(text, plain.get(rel), rel);
      }
    }
  });

  it("the packaged build and fix prompts themselves do not carry the note", () => {
    for (const name of ["build.md", "fix.md"]) {
      assert.doesNotMatch(readFileSync(join(packageRoot(), "prompts", "kiln", name), "utf8"), /Git may be read-only|Git in this run/);
    }
  });
});

describe("a launched job gets the host-commit note only in microvm mode", () => {
  /** Launches a feature job whose preflight fails, so nothing runs, and returns the rendered build prompt. */
  function renderedBuildPrompt(extra: Record<string, unknown>): string {
    const config = configWith(extra);
    const written = writeJob(config, {
      workflow: "feature",
      repo: "web",
      specText: "# Do the work\n\nDo the work.\n",
      title: "Do the work",
      dependsOn: [],
      source: { kind: "prompt", ref: "inline" },
    });
    runTick(config, undefined, {
      startup: false,
      now: new Date("2026-05-01T00:00:00.000Z"),
      // Fails every sandbox preflight, so no agent starts. The prompts are written before that check.
      sandboxFacts: facts({ env: {}, yakDist: "" }),
    });
    const dir = join(config.kilnDir, "rendered", jobBasename(written.job.id));
    const file = readdirSync(dir).find((name) => /^build-[0-9a-f]{16}\.md$/.test(name));
    assert.ok(file, `no rendered build prompt in ${dir}`);
    return readFileSync(join(dir, file), "utf8");
  }

  it("adds it for sandbox mode microvm", () => {
    assert.match(renderedBuildPrompt({ sandbox: { mode: "microvm" } }), /Ignore any instruction above to commit/);
  });

  it("does not add it with no sandbox", () => {
    assert.doesNotMatch(renderedBuildPrompt({}), /Git in this run/);
  });

  it("does not add it for docker", () => {
    assert.doesNotMatch(renderedBuildPrompt({ sandbox: { mode: "docker" } }), /Git in this run/);
  });
});
