import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { hostGitRefusal, untrustedWorktreeGit } from "../src/worktree-git.js";

const keep: string[] = [];
after(() => {
  for (const dir of keep) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

function repo(name: string, root: string): { main: string; wt: string } {
  const main = join(root, name);
  mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  writeFileSync(join(main, "a"), "a");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "init");
  const wt = join(main, ".wt");
  git(main, "worktree", "add", "-q", "-b", name, wt);
  return { main, wt };
}

describe("untrustedWorktreeGit", () => {
  const root = mkdtempSync(join(tmpdir(), "kiln-wtgit-"));
  keep.push(root);

  it("accepts a linked worktree registered by its repo", () => {
    assert.equal(untrustedWorktreeGit(repo("ok", root).wt), undefined);
  });

  it("refuses a plain checkout and a directory with no .git", () => {
    assert.match(untrustedWorktreeGit(repo("plain", root).main) ?? "", /plain checkout/);
    const bare = join(root, "none");
    mkdirSync(bare);
    assert.match(untrustedWorktreeGit(bare) ?? "", /has no \.git/);
  });

  it("refuses a .git file naming another repo's worktree", () => {
    const mine = repo("mine", root);
    const theirs = repo("theirs", root);
    writeFileSync(join(mine.wt, ".git"), readFileSync(join(theirs.wt, ".git"), "utf8"));
    assert.match(untrustedWorktreeGit(mine.wt) ?? "", /belongs to another worktree/);
  });

  it("refuses a forged git dir inside the worktree, even one named like a registered worktree", () => {
    const { wt } = repo("forged", root);
    const fake = join(wt, "worktrees", "x");
    mkdirSync(fake, { recursive: true });
    writeFileSync(join(fake, "gitdir"), join(wt, ".git"));
    writeFileSync(join(wt, ".git"), `gitdir: ${fake}\n`);
    assert.match(untrustedWorktreeGit(wt) ?? "", /inside the worktree/);
  });

  it("refuses a garbled or dangling .git file", () => {
    const { wt } = repo("garbled", root);
    writeFileSync(join(wt, ".git"), "nonsense\n");
    assert.match(untrustedWorktreeGit(wt) ?? "", /no gitdir line/);
    writeFileSync(join(wt, ".git"), `gitdir: ${join(root, "missing")}\n`);
    assert.match(untrustedWorktreeGit(wt) ?? "", /does not name a registered worktree/);
  });
});

describe("hostGitRefusal", () => {
  const root = mkdtempSync(join(tmpdir(), "kiln-wtgit-refusal-"));
  keep.push(root);
  const microvm = { sandbox: { mode: "microvm" as const }, workflowSandbox: {} };
  const docker = { sandbox: { mode: "docker" as const }, workflowSandbox: {} };
  const perWorkflow = { sandbox: {}, workflowSandbox: { fix: { mode: "microvm" as const } } };

  it("refuses a forged worktree when a workflow runs in a microVM, and lets a real one through", () => {
    const { wt } = repo("forge", root);
    assert.equal(hostGitRefusal(microvm, wt), undefined);
    writeFileSync(join(wt, ".git"), `gitdir: ${join(wt, "evil")}\n`);
    assert.ok(hostGitRefusal(microvm, wt));
    assert.ok(hostGitRefusal(perWorkflow, wt));
  });

  it("changes nothing without a microVM, including for a plain checkout", () => {
    const { main } = repo("plain2", root);
    assert.equal(hostGitRefusal(docker, main), undefined);
    assert.equal(hostGitRefusal({ sandbox: {}, workflowSandbox: {} }, main), undefined);
  });
});
