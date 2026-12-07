import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { LoadedKilnConfig } from "./config.js";
import { sandboxTargets } from "./sandbox.js";

/**
 * Names why git should not be run on the host in `cwd`, or `undefined` when it is safe to.
 *
 * An agent in a microVM can write the worktree, including its `.git` file. A forged one points git at a
 * directory the agent controls, whose config can name a filter or fsmonitor command that the host would then
 * run on `git add`. Only a linked worktree registered by a real repo is accepted: its private dir is
 * `<common>/worktrees/<name>`, outside the worktree, and git's back-reference in it (`gitdir`, which the
 * agent cannot write because the common dir is mounted read-only) names this worktree's `.git`.
 * A plain checkout is refused: its `.git` directory would be inside the agent's writable tree.
 */
export function untrustedWorktreeGit(cwd: string): string | undefined {
  const dotGit = join(cwd, ".git");
  const stat = statSync(dotGit, { throwIfNoEntry: false });
  if (!stat) return `${cwd} has no .git`;
  if (stat.isDirectory()) return `${cwd} is a plain checkout, so its .git directory is writable by the agent`;
  const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"));
  if (!match) return "its .git file has no gitdir line";
  let gitdir: string;
  let backRef: string;
  let realCwd: string;
  try {
    gitdir = realpathSync(resolve(cwd, match[1]!.trim()));
    backRef = realpathSync(readFileSync(join(gitdir, "gitdir"), "utf8").trim());
    realCwd = realpathSync(cwd);
  } catch {
    return "its .git file does not name a registered worktree";
  }
  const worktrees = dirname(gitdir);
  const commonDir = dirname(worktrees);
  const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent + sep);
  if (basename(worktrees) !== "worktrees") return "its git dir is not <common>/worktrees/<name>";
  if (inside(gitdir, realCwd) || inside(commonDir, realCwd)) return "its git dir is inside the worktree";
  if (backRef !== join(realCwd, ".git")) return "that git dir belongs to another worktree";
  return undefined;
}

/**
 * The guard every host git call on an agent-written worktree goes through. A microVM agent can rewrite the
 * worktree's `.git`, so when any workflow runs in a microVM the host refuses to run git there unless
 * `untrustedWorktreeGit` accepts it. With no microVM configured nothing changes.
 */
export function hostGitRefusal(config: Pick<LoadedKilnConfig, "sandbox" | "workflowSandbox">, cwd: string): string | undefined {
  if (!sandboxTargets(config).some((target) => target.mode === "microvm")) return undefined;
  return untrustedWorktreeGit(cwd);
}
