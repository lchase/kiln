import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realPullRequestFeedback, type PullRequestFeedbackSource } from "./feedback.js";
import { isPublishableBranch } from "./pr-names.js";

/**
 * Git remote and GitHub CLI, behind one seam so tests can fake `gh` and point
 * `origin` at a local bare repo. Nothing here merges the pull request or
 * pushes the base branch. `mergeBaseIntoBranch` merges the base into the pull
 * request branch, never the other way.
 */
export class HostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostError";
  }
}

export type PullRequestState = "OPEN" | "MERGED" | "CLOSED";

export interface PullRequestRef {
  number: number;
  url: string;
  state: PullRequestState;
  mergedAt: string | null;
  head: string;
  base: string;
}

export interface GitHubHost {
  /** An existing pull request whose head branch is exactly `branch`, or null. */
  findByHead(checkout: string, branch: string): PullRequestRef | null;
  createDraft(input: {
    checkout: string;
    head: string;
    base: string;
    title: string;
    body: string;
  }): PullRequestRef;
  /** `gh pr view --json state,mergedAt`. Squash merges set `mergedAt`. */
  view(checkout: string, number: number): { state: PullRequestState; mergedAt: string | null };
  /**
   * Submit one pull request review as a comment.
   * The event is COMMENT. This does not approve, request changes, or merge,
   * and it does not leave a pending review.
   * Optional so older test doubles keep compiling. Production always sets it.
   */
  postCommentReview?(input: PullRequestCommentReview): PostedPullRequestReview;
  /**
   * Every file in one pull request, with the new-side lines GitHub can attach an inline comment to.
   * A file GitHub gave no patch for (binary, too large) maps to null: its lines are unknown.
   * A file that is not in the map is not in the pull request. Null when the list could not be read.
   * Optional like `postCommentReview`.
   */
  diffLines?(checkout: string, number: number): ReadonlyMap<string, ReadonlySet<number> | null> | null;
  /**
   * A review by the gh user on `commitId` whose body is one of `bodies`, or null. A post that answered 502
   * or timed out can still have created the review, so Kiln looks before it fails or posts again.
   * Null when none is found or the list cannot be read. Optional like `postCommentReview`.
   */
  findPostedReview?(input: { checkout: string; number: number; commitId: string; bodies: readonly string[] }): PostedPullRequestReview | null;
  /**
   * Reply in a review thread. `threadId` is the thread's GraphQL node id. Writes one comment and nothing else.
   * Optional so older test doubles keep compiling. Production always sets it.
   */
  replyToThread?(input: { checkout: string; threadId: string; body: string }): void;
  /** Mark a review thread resolved. Optional like `replyToThread`. */
  resolveThread?(input: { checkout: string; threadId: string }): void;
  /**
   * Write the one status comment: edit the pull request comment that carries `marker` and was written by the
   * gh user, or post it when there is none. Optional like `replyToThread`.
   */
  upsertStatusComment?(input: { checkout: string; number: number; marker: string; body: string }): { url: string };
  /** The pull request's description. Optional like `replyToThread`. */
  readPullRequestBody?(input: { checkout: string; number: number }): string;
  /** Replace the pull request's description. Optional like `replyToThread`. */
  writePullRequestBody?(input: { checkout: string; number: number; body: string }): void;
  /**
   * Rerun the failed jobs of one GitHub Actions run (`runId` is digits). Used once per failing check before it
   * costs a fix round. Optional like `replyToThread`.
   */
  rerunFailedChecks?(input: { checkout: string; runId: string }): void;
}

/** One inline comment. `line` is a line that was already in the draft. */
export interface PullRequestReviewComment {
  path: string;
  line: number;
  body: string;
}

/**
 * A submitted COMMENT review. `event` is not a field: the only review Kiln
 * submits is a comment.
 */
export interface PullRequestCommentReview {
  checkout: string;
  number: number;
  commitId: string;
  body: string;
  comments: readonly PullRequestReviewComment[];
}

export interface PostedPullRequestReview {
  id: string;
  url: string;
}

export interface GitRemote {
  /** `git fetch origin`. Updates remote-tracking refs and does not touch the worktree. */
  fetch(checkout: string): void;
  revParse(checkout: string, ref: string): string;
  /** SHA of `refs/heads/<branch>` on origin, or null when that branch is absent. */
  remoteBranchSha(checkout: string, branch: string): string | null;
  /**
   * Push `refs/heads/<branch>` to the same name on origin.
   * Refuses the base branch and any branch that is not `yak/<run-id>`.
   */
  pushBranch(checkout: string, branch: string, baseBranch: string): void;
  /**
   * Fast-forward `refs/heads/<target>` on origin to `refs/heads/<source>`.
   * `source` must be `yak/<run-id>`. `target` is that name or the readable
   * remote branch. Refuses the base branch and any force update. A
   * non-fast-forward is left for git to reject.
   */
  publishBranch(checkout: string, source: string, target: string, baseBranch: string): void;
  /** True when `ancestor` is an ancestor of `descendant` (or they are equal). */
  isAncestor(checkout: string, ancestor: string, descendant: string): boolean;
  /** Origin's default branch name, without the `origin/` prefix. */
  defaultBranch(checkout: string): string;
  /**
   * Merge `origin/<base>` into `headSha` in a throwaway worktree, run `test`,
   * and push the merge commit onto `refs/heads/<branch>`. No rebase, no force.
   * A rejected push throws. The worktree is always removed.
   */
  mergeBaseIntoBranch(checkout: string, input: MergeBaseInput): MergeBaseResult;
}

export interface MergeBaseInput {
  branch: string;
  base: string;
  headSha: string;
  /** Repo test command. Missing counts as `tests-failed`, so an agent takes over. */
  test?: string;
  timeoutMs: number;
}

export type MergeBaseResult =
  | { status: "pushed"; sha: string }
  | { status: "conflict"; files: string[] }
  | { status: "tests-failed"; output: string };

/** How a tick starts yak. Tests pass a stub. Production spawns the yak CLI. */
export interface AgentStart {
  cwd: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  logFd: number;
}

export interface ReviewRequest {
  repo: string;
  number: number;
  title: string;
  url: string;
  headSha: string;
}

/** GitHub label `review-requests` requires when the trigger sets none. */
export const DEFAULT_REVIEW_LABEL = "kiln-review";

/** `gh pr list --search` query. Opt-in: the pull request must carry `label`. */
export function reviewSearchQuery(label: string): string {
  const trimmed = label.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) throw new Error("Review label must be a single line.");
  return `review-requested:@me label:${quoteSearch(trimmed)}`;
}

export interface ReviewRequestSource {
  /**
   * Open pull requests where the authenticated user's review is requested
   * and the pull request carries `label` (default `kiln-review`).
   * Read-only. Uses the operator's gh auth. Does not post, approve, or merge.
   */
  list(repos: readonly { name: string; path: string; label?: string }[]): ReviewRequest[];
}

export interface KilnHost {
  github: GitHubHost;
  git: GitRemote;
  /** Read-only pull request feedback. Absent means this tick does not watch. */
  feedback?: PullRequestFeedbackSource;
  /**
   * Review-request listing. Absent means the hourly review trigger does not run.
   * `kiln tick` and `kiln serve` set this. Tests leave it off unless they stub it.
   */
  reviews?: ReviewRequestSource;
  /** Test seam for `yak run`. Absent means Kiln spawns yak. */
  startAgent?(spec: AgentStart): { pid: number };
}

export function defaultHost(): KilnHost {
  return { github: realGitHub, git: realGitRemote, feedback: realPullRequestFeedback };
}

/** One `view` answer, or the error it threw, and when it was read. */
export interface PullRequestViewEntry {
  at: number;
  view?: { state: PullRequestState; mergedAt: string | null };
  error?: unknown;
}

/** Keyed by checkout and pull request number. Share one between the hosts of a process. */
export type PullRequestViewCache = Map<string, PullRequestViewEntry>;

/**
 * How long `kiln serve` answers a page from the last pull request state it
 * read. Several default ticks long, so a slow or skipped tick does not send
 * a page request to gh. The tick always asks gh itself.
 */
export const PULL_REQUEST_VIEW_TTL_MS = 180_000;

/** What a page sees for a pull request the tick has not read yet. */
export const PULL_REQUEST_LOADING = "pull request state is still loading";

/**
 * Wrap `view` so a long-lived process does not run `gh pr view` for every
 * job on every request. `refresh` always asks gh and stores the answer:
 * the tick uses it, so its decisions are never stale. `read` answers from
 * the cache while the entry is younger than `ttlMs`, and asks gh otherwise:
 * page requests use it. A merged pull request stays merged, so that answer
 * is kept for the life of the process. An error is kept for `ttlMs` too, so
 * a gh outage does not put one failing call in front of every request.
 */
export function cachedGitHub(
  github: GitHubHost,
  options: {
    cache: PullRequestViewCache;
    mode: "read" | "refresh";
    ttlMs?: number;
    /** `refresh` only: reuse an answer younger than this. The tick reads each pull request several times; 0 asks gh every time. */
    reuseMs?: number;
    /**
     * `read` only: answer from any cached entry however old, and never ask gh. A miss throws
     * `PULL_REQUEST_LOADING`. For a process whose tick keeps the cache fresh: a page that
     * asked gh itself froze the server for ~0.6s per open pull request.
     */
    stale?: boolean;
    now?: () => number;
  },
): GitHubHost {
  const ttlMs = options.ttlMs ?? PULL_REQUEST_VIEW_TTL_MS;
  const now = options.now ?? Date.now;
  return {
    ...github,
    view(checkout, number) {
      const key = `${checkout}\0${number}`;
      const hit = options.cache.get(key);
      if (hit?.view && (hit.view.state === "MERGED" || hit.view.mergedAt)) return hit.view;
      if (options.mode === "read" && options.stale) {
        if (!hit) throw new Error(PULL_REQUEST_LOADING);
        if (hit.view) return hit.view;
        throw hit.error;
      }
      const freshFor = options.mode === "read" ? ttlMs : (options.reuseMs ?? 0);
      if (hit && now() - hit.at < freshFor) {
        if (hit.view) return hit.view;
        throw hit.error;
      }
      try {
        const view = github.view(checkout, number);
        options.cache.set(key, { at: now(), view });
        return view;
      } catch (error) {
        options.cache.set(key, { at: now(), error });
        throw error;
      }
    },
  };
}

/** `kiln tick` and `kiln serve`. Review requests use the operator's gh auth. */
export function productionHost(): KilnHost {
  return { ...defaultHost(), reviews: { list: listReviewRequests } };
}

/**
 * Open pull requests awaiting the authenticated user's review, per registered repo.
 * The search is opt-in: a pull request must carry `label`, or `kiln-review` when
 * that is omitted. A remote that is not GitHub is skipped, so a local test origin does not call gh.
 */
export function listReviewRequests(repos: readonly { name: string; path: string; label?: string }[]): ReviewRequest[] {
  const found: ReviewRequest[] = [];
  for (const repo of repos) {
    if (!githubRemote(repo.path)) continue;
    const label = repo.label?.trim() || DEFAULT_REVIEW_LABEL;
    const result = spawnSync(
      ghBin(),
      [
        "pr",
        "list",
        "--search",
        reviewSearchQuery(label),
        "--state",
        "open",
        "--limit",
        "50",
        "--json",
        "number,title,url,headRefOid,labels",
      ],
      {
        cwd: repo.path,
        encoding: "utf8",
        timeout: 20_000,
        env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
      },
    );
    if (result.error || result.status !== 0) {
      throw new HostError(`Could not list review requests for ${repo.name}.`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout || "[]");
    } catch {
      throw new HostError("gh pr list returned data that is not JSON.");
    }
    if (!Array.isArray(parsed)) throw new HostError("gh pr list returned data that is not a list.");
    for (const item of parsed) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as { number?: unknown; title?: unknown; url?: unknown; headRefOid?: unknown; labels?: unknown };
      const number = typeof record.number === "number" ? record.number : Number.NaN;
      const sha = typeof record.headRefOid === "string" ? record.headRefOid.trim().toLowerCase() : "";
      if (!Number.isInteger(number) || number <= 0 || !/^[0-9a-f]{7,64}$/.test(sha)) continue;
      if (!carriesLabel(record.labels, label)) continue;
      const title = typeof record.title === "string" && record.title.trim() ? record.title.trim() : `PR ${number}`;
      const url = typeof record.url === "string" ? record.url : "";
      found.push({ repo: repo.name, number, title, url, headSha: sha });
    }
  }
  return found;
}

/** Missing `labels` trusts the search. A present list must include `label`. */
function carriesLabel(labels: unknown, label: string): boolean {
  if (labels === undefined) return true;
  if (!Array.isArray(labels)) return false;
  const want = label.trim().toLowerCase();
  return labels.some((item) => {
    if (typeof item === "string") return item.trim().toLowerCase() === want;
    if (typeof item !== "object" || item === null || !("name" in item)) return false;
    const name = (item as { name?: unknown }).name;
    return typeof name === "string" && name.trim().toLowerCase() === want;
  });
}

function quoteSearch(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function githubRemote(checkout: string): boolean {
  const result = gitResult(checkout, ["remote", "get-url", "origin"]);
  if (result.status !== 0) return false;
  const url = result.stdout.trim();
  return /github\.com[:/]/i.test(url);
}

const YAK_BRANCH = /^yak\/[A-Za-z0-9._-]+$/;

function assertYakBranch(branch: string, baseBranch: string): void {
  if (branch === baseBranch || branch === `refs/heads/${baseBranch}`) {
    throw new HostError(`Refusing to push ${branch}: that is the base branch.`);
  }
  if (!YAK_BRANCH.test(branch)) {
    throw new HostError(`Refusing to push ${branch}: kiln only pushes yak/<run-id>.`);
  }
}

const gitEnv = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_TERMINAL_PROMPT: "0" });

function gitResult(checkout: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync("git", args, { cwd: checkout, encoding: "utf8", env: gitEnv() });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr || result.error?.message || "",
  };
}

export const realGitRemote: GitRemote = {
  fetch(checkout) {
    const result = gitResult(checkout, ["fetch", "origin"]);
    if (result.status !== 0) {
      throw new HostError(`Could not fetch origin in ${checkout}: ${result.stderr.trim() || "git fetch failed"}`);
    }
  },

  revParse(checkout, ref) {
    const result = gitResult(checkout, ["rev-parse", "--verify", ref]);
    const sha = result.stdout.trim();
    if (result.status !== 0 || !/^[0-9a-f]{40}$/.test(sha)) {
      throw new HostError(
        `Could not resolve ${ref} in ${checkout}: ${(result.stderr || result.stdout || "no such ref").trim()}`,
      );
    }
    return sha;
  },

  remoteBranchSha(checkout, branch) {
    const result = gitResult(checkout, ["ls-remote", "--heads", "origin", `refs/heads/${branch}`]);
    if (result.status !== 0) {
      throw new HostError(
        `Could not look up origin/${branch} in ${checkout}: ${result.stderr.trim() || "git ls-remote failed"}`,
      );
    }
    const line = result.stdout
      .split("\n")
      .map((item) => item.trim())
      .find((item) => item.endsWith(`refs/heads/${branch}`));
    if (!line) return null;
    const sha = line.split(/\s+/)[0] ?? "";
    return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
  },

  pushBranch(checkout, branch, baseBranch) {
    if (branch === baseBranch || branch === `refs/heads/${baseBranch}`) {
      throw new HostError(`Refusing to push ${branch}: that is the base branch.`);
    }
    if (!/^yak\/[A-Za-z0-9._-]+$/.test(branch)) {
      throw new HostError(`Refusing to push ${branch}: kiln only pushes yak/<run-id>.`);
    }
    const result = gitResult(checkout, [
      "push",
      "origin",
      `refs/heads/${branch}:refs/heads/${branch}`,
    ]);
    if (result.status !== 0) {
      throw new HostError(`Could not push ${branch}: ${result.stderr.trim() || "git push failed"}`);
    }
  },

  publishBranch(checkout, source, target, baseBranch) {
    assertYakBranch(source, baseBranch);
    if (target === baseBranch || target === `refs/heads/${baseBranch}`) {
      throw new HostError(`Refusing to push ${target}: that is the base branch.`);
    }
    if (source.includes("+") || target.includes("+")) {
      throw new HostError(`Refusing to push ${target}: kiln does not force-push.`);
    }
    if (!isPublishableBranch(target)) {
      throw new HostError(`Refusing to push ${target}: that branch name is not safe.`);
    }
    const result = gitResult(checkout, ["push", "origin", `refs/heads/${source}:refs/heads/${target}`]);
    if (result.status !== 0) {
      throw new HostError(`Could not push ${source} onto ${target}: ${result.stderr.trim() || "git push failed"}`);
    }
  },

  isAncestor(checkout, ancestor, descendant) {
    const result = gitResult(checkout, ["merge-base", "--is-ancestor", ancestor, descendant]);
    return result.status === 0;
  },

  mergeBaseIntoBranch(checkout, input) {
    const { branch, base, headSha } = input;
    if (branch === base || branch === `refs/heads/${base}`) {
      throw new HostError(`Refusing to push ${branch}: that is the base branch.`);
    }
    if (!isPublishableBranch(branch) || !isPublishableBranch(base)) {
      throw new HostError(`Refusing to merge ${base} into ${branch}: that branch name is not safe.`);
    }
    if (!/^[0-9a-f]{40}$/.test(headSha)) throw new HostError(`Refusing to merge onto ${headSha}: not a commit sha.`);
    realGitRemote.fetch(checkout);
    const dir = mkdtempSync(join(tmpdir(), "kiln-merge-"));
    const added = gitResult(checkout, ["worktree", "add", "--detach", dir, headSha]);
    if (added.status !== 0) {
      rmSync(dir, { recursive: true, force: true });
      throw new HostError(`Could not check out ${headSha}: ${added.stderr.trim() || "git worktree add failed"}`);
    }
    try {
      const merged = gitResult(dir, ["merge", "--no-ff", "--no-edit", `origin/${base}`]);
      if (merged.status !== 0) {
        const files = gitResult(dir, ["diff", "--name-only", "--diff-filter=U"]).stdout
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean);
        if (files.length === 0) {
          throw new HostError(`Could not merge origin/${base}: ${(merged.stderr || merged.stdout).trim() || "git merge failed"}`);
        }
        return { status: "conflict", files };
      }
      const sha = realGitRemote.revParse(dir, "HEAD");
      if (sha === headSha) throw new HostError(`${branch} already contains origin/${base}. Waiting for GitHub to agree.`);
      if (!input.test?.trim()) return { status: "tests-failed", output: "No test command is set for this repo." };
      // ponytail: the suite runs inside the tick. Move it to a background job if suites get slow.
      const tested = spawnSync("sh", ["-c", input.test], {
        cwd: dir,
        encoding: "utf8",
        env: gitEnv(),
        timeout: input.timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (tested.status !== 0) {
        const timedOut = tested.error && (tested.error as NodeJS.ErrnoException).code === "ETIMEDOUT";
        const output = [tested.stdout, tested.stderr, timedOut ? `Timed out after ${input.timeoutMs} ms.` : ""]
          .filter(Boolean)
          .join("\n");
        return { status: "tests-failed", output: output || `Test command exited ${tested.status ?? "on a signal"}.` };
      }
      const pushed = gitResult(dir, ["push", "origin", `HEAD:refs/heads/${branch}`]);
      if (pushed.status !== 0) {
        throw new HostError(`Could not push the merge onto ${branch}: ${pushed.stderr.trim() || "git push failed"}`);
      }
      return { status: "pushed", sha };
    } finally {
      gitResult(checkout, ["worktree", "remove", "--force", dir]);
      rmSync(dir, { recursive: true, force: true });
    }
  },

  defaultBranch(checkout) {
    const symbolic = gitResult(checkout, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
    if (symbolic.status === 0) {
      const name = symbolic.stdout.trim().replace(/^origin\//, "");
      if (name && !name.includes(" ")) return name;
    }
    const listed = gitResult(checkout, ["ls-remote", "--symref", "origin", "HEAD"]);
    if (listed.status === 0) {
      const match = listed.stdout.match(/^ref:\s+refs\/heads\/(\S+)\s+HEAD/m);
      const name = match?.[1];
      if (name) return name;
    }
    throw new HostError(
      `Could not discover origin's default branch in ${checkout}. Pass --base when you register the repo.`,
    );
  },
};

function ghBin(): string {
  return process.env.KILN_GH && process.env.KILN_GH.length > 0 ? process.env.KILN_GH : "gh";
}

function runGh(checkout: string, args: string[], input?: string): { status: number; stdout: string; stderr: string } {
  const bin = ghBin();
  const result = spawnSync(bin, args, {
    cwd: checkout,
    encoding: "utf8",
    input,
    env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
  });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new HostError(
        `gh is not installed (looked for ${bin}). Install the GitHub CLI from https://cli.github.com/ and run gh auth login, then run kiln tick again.`,
      );
    }
    throw new HostError(`Could not run gh: ${result.error.message}`);
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function ghFailure(stderr: string, stdout: string): HostError {
  const detail = (stderr || stdout).trim() || "gh failed";
  const auth = /auth|login|token|credential/i.test(detail);
  const hint = auth
    ? "Run gh auth login, then run kiln tick again."
    : "Fix gh, then run kiln tick again.";
  return new HostError(`Could not open a pull request: ${detail} ${hint}`);
}

function asState(value: unknown): PullRequestState {
  if (value === "MERGED" || value === "CLOSED" || value === "OPEN") return value;
  return "OPEN";
}

function asMergedAt(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

interface GhPull {
  number?: unknown;
  url?: unknown;
  state?: unknown;
  mergedAt?: unknown;
  headRefName?: unknown;
  baseRefName?: unknown;
}

function toRef(raw: GhPull, fallback: { head: string; base: string }): PullRequestRef | null {
  const number = typeof raw.number === "number" ? raw.number : Number.NaN;
  const url = typeof raw.url === "string" ? raw.url : "";
  if (!Number.isInteger(number) || number <= 0 || !url) return null;
  return {
    number,
    url,
    state: asState(raw.state),
    mergedAt: asMergedAt(raw.mergedAt),
    head: typeof raw.headRefName === "string" && raw.headRefName.length > 0 ? raw.headRefName : fallback.head,
    base: typeof raw.baseRefName === "string" && raw.baseRefName.length > 0 ? raw.baseRefName : fallback.base,
  };
}

export const realGitHub: GitHubHost = {
  findByHead(checkout, branch) {
    const result = runGh(checkout, [
      "pr",
      "list",
      "--head",
      branch,
      "--state",
      "all",
      "--limit",
      "30",
      "--json",
      "number,url,state,mergedAt,headRefName,baseRefName",
    ]);
    if (result.status !== 0) throw ghFailure(result.stderr, result.stdout);
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout || "[]");
    } catch {
      throw new HostError(`gh pr list returned data that is not JSON.`);
    }
    if (!Array.isArray(parsed)) throw new HostError(`gh pr list returned data that is not a list.`);
    const matches = parsed
      .map((item) => toRef(item as GhPull, { head: branch, base: "" }))
      .filter((item): item is PullRequestRef => item !== null && item.head === branch);
    const open = matches.find((item) => item.state === "OPEN");
    if (open) return open;
    const merged = matches.find((item) => item.state === "MERGED" || item.mergedAt);
    if (merged) return merged;
    return matches.sort((left, right) => right.number - left.number)[0] ?? null;
  },

  createDraft(input) {
    const dir = mkdtempSync(join(tmpdir(), "kiln-pr-"));
    const bodyFile = join(dir, "body.md");
    writeFileSync(bodyFile, input.body);
    try {
      const result = runGh(input.checkout, [
        "pr",
        "create",
        "--draft",
        "--head",
        input.head,
        "--base",
        input.base,
        "--title",
        input.title.replace(/[\r\n]+/g, " ").trim(),
        "--body-file",
        bodyFile,
      ]);
      if (result.status !== 0) throw ghFailure(result.stderr, result.stdout);
      const url = result.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("http"))
        .at(-1);
      const number = Number(url?.match(/\/pull\/(\d+)\s*$/)?.[1]);
      if (!url || !Number.isInteger(number)) {
        throw new HostError(`gh pr create did not return a pull request URL: ${result.stdout.trim()}`);
      }
      return { number, url, state: "OPEN", mergedAt: null, head: input.head, base: input.base };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },

  view(checkout, number) {
    const result = runGh(checkout, ["pr", "view", String(number), "--json", "state,mergedAt"]);
    if (result.status !== 0) throw ghFailure(result.stderr, result.stdout);
    let parsed: GhPull;
    try {
      parsed = JSON.parse(result.stdout) as GhPull;
    } catch {
      throw new HostError(`gh pr view returned data that is not JSON.`);
    }
    return { state: asState(parsed.state), mergedAt: asMergedAt(parsed.mergedAt) };
  },

  postCommentReview(input) {
    return submitCommentReview(input);
  },

  diffLines(checkout, number) {
    return pullRequestDiffLines(checkout, number);
  },

  findPostedReview(input) {
    return findPostedPullRequestReview(input);
  },

  replyToThread(input) {
    graphql(
      input.checkout,
      "mutation($threadId: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) { comment { id } } }",
      { threadId: input.threadId, body: input.body },
      "reply in the review thread",
    );
  },

  resolveThread(input) {
    graphql(
      input.checkout,
      "mutation($threadId: ID!) { resolveReviewThread(input: { threadId: $threadId }) { thread { id } } }",
      { threadId: input.threadId },
      "resolve the review thread",
    );
  },

  upsertStatusComment(input) {
    return upsertStatusComment(input);
  },

  readPullRequestBody(input) {
    const repo = githubOwnerRepo(input.checkout);
    const result = runGh(input.checkout, ["api", `repos/${repo.owner}/${repo.name}/pulls/${input.number}`, "--jq", ".body // \"\""]);
    if (result.status !== 0) {
      throw new HostError(`Could not read the pull request description: ${(result.stderr || result.stdout).trim() || "gh api failed"}`);
    }
    return result.stdout.replace(/\n$/, "");
  },

  writePullRequestBody(input) {
    const repo = githubOwnerRepo(input.checkout);
    const sent = runGh(
      input.checkout,
      ["api", "--method", "PATCH", `repos/${repo.owner}/${repo.name}/pulls/${input.number}`, "--input", "-"],
      JSON.stringify({ body: input.body }),
    );
    if (sent.status !== 0) {
      throw new HostError(`Could not update the pull request description: ${(sent.stderr || sent.stdout).trim() || "gh api failed"}`);
    }
  },

  rerunFailedChecks(input) {
    if (!/^\d+$/.test(input.runId)) throw new HostError(`Not a run id: ${input.runId}`);
    const result = runGh(input.checkout, ["run", "rerun", input.runId, "--failed"]);
    if (result.status !== 0) {
      throw new HostError(`Could not rerun the failed checks: ${(result.stderr || result.stdout).trim() || "gh failed"}`);
    }
  },
};

/** One GraphQL call with string variables. The mutation text is fixed; only variables vary. */
function graphql(checkout: string, query: string, variables: Record<string, string>, what: string): unknown {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [key, value] of Object.entries(variables)) args.push("-f", `${key}=${value}`);
  const result = runGh(checkout, args);
  if (result.status !== 0) {
    throw new HostError(`Could not ${what}: ${(result.stderr || result.stdout).trim() || "gh api graphql failed"}`);
  }
  try {
    const parsed = JSON.parse(result.stdout) as { errors?: { message?: string }[] };
    if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
      throw new HostError(`Could not ${what}: ${parsed.errors.map((e) => e.message ?? "error").join("; ")}`);
    }
    return parsed;
  } catch (error) {
    if (error instanceof HostError) throw error;
    throw new HostError(`gh api graphql returned data that is not JSON (${what}).`);
  }
}

/**
 * Edit the comment that has `marker` and was written by the gh user, else post a new one. Only the user's own
 * comment is ever edited, so a comment from someone else that happens to quote the marker is left alone.
 */
export function upsertStatusComment(input: {
  checkout: string;
  number: number;
  marker: string;
  body: string;
}): { url: string } {
  const repo = githubOwnerRepo(input.checkout);
  const who = runGh(input.checkout, ["api", "user", "--jq", ".login"]);
  const login = who.stdout.trim();
  if (who.status !== 0 || !login) throw new HostError("Could not read the gh login to find Kiln's status comment.");
  const listed = runGh(input.checkout, [
    "api",
    "--paginate",
    `repos/${repo.owner}/${repo.name}/issues/${input.number}/comments`,
    "--jq",
    ".[] | {id, login: .user.login, body}",
  ]);
  if (listed.status !== 0) {
    throw new HostError(`Could not list pull request comments: ${(listed.stderr || listed.stdout).trim() || "gh api failed"}`);
  }
  let existing: string | undefined;
  for (const line of listed.stdout.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as { id?: number; login?: string; body?: string };
      if (row.login === login && typeof row.body === "string" && row.body.includes(input.marker) && row.id) {
        existing = String(row.id);
        break;
      }
    } catch {
      // A line that is not a comment row is skipped.
    }
  }
  const path = existing
    ? `repos/${repo.owner}/${repo.name}/issues/comments/${existing}`
    : `repos/${repo.owner}/${repo.name}/issues/${input.number}/comments`;
  const sent = runGh(
    input.checkout,
    ["api", "--method", existing ? "PATCH" : "POST", path, "--input", "-"],
    JSON.stringify({ body: input.body }),
  );
  if (sent.status !== 0) {
    throw new HostError(`Could not write the status comment: ${(sent.stderr || sent.stdout).trim() || "gh api failed"}`);
  }
  let url = "";
  try {
    url = String((JSON.parse(sent.stdout) as { html_url?: unknown }).html_url ?? "");
  } catch {
    // The comment was written; the url is only for the log.
  }
  return { url };
}

/**
 * `POST /repos/{owner}/{repo}/pulls/{number}/reviews` with `event: COMMENT`.
 * One call submits the review. There is no pending-review step, no approve,
 * and no merge.
 */
export function submitCommentReview(input: PullRequestCommentReview): PostedPullRequestReview {
  const repo = githubOwnerRepo(input.checkout);
  const event = "COMMENT" as const;
  const payload: {
    commit_id: string;
    body: string;
    event: "COMMENT";
    comments?: { path: string; body: string; line: number; side: "RIGHT" }[];
  } = {
    commit_id: input.commitId,
    body: input.body,
    event,
  };
  if (input.comments.length > 0) {
    payload.comments = input.comments.map((comment) => ({
      path: comment.path,
      body: comment.body,
      line: comment.line,
      side: "RIGHT" as const,
    }));
  }
  const result = runGh(
    input.checkout,
    ["api", "--method", "POST", `repos/${repo.owner}/${repo.name}/pulls/${input.number}/reviews`, "--input", "-"],
    JSON.stringify(payload),
  );
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout).trim() || "gh api failed";
    throw new HostError(`Could not post the pull request review: ${detail}`);
  }
  let parsed: { id?: unknown; html_url?: unknown };
  try {
    parsed = JSON.parse(result.stdout) as { id?: unknown; html_url?: unknown };
  } catch {
    throw new HostError("gh api returned data that is not a pull request review.");
  }
  const id = typeof parsed.id === "number" || typeof parsed.id === "string" ? String(parsed.id) : "";
  const url = typeof parsed.html_url === "string" ? parsed.html_url.trim() : "";
  if (!id || !url) throw new HostError("gh api did not return a review id and URL.");
  return { id, url };
}

function findPostedPullRequestReview(input: {
  checkout: string;
  number: number;
  commitId: string;
  bodies: readonly string[];
}): PostedPullRequestReview | null {
  try {
    const repo = githubOwnerRepo(input.checkout);
    const me = runGh(input.checkout, ["api", "user", "--jq", ".login"]).stdout.trim();
    if (!me) return null;
    const result = runGh(input.checkout, [
      "api",
      "--paginate",
      `repos/${repo.owner}/${repo.name}/pulls/${input.number}/reviews?per_page=100`,
      "--jq",
      ".[] | [.id, .user.login, .commit_id, .html_url, .body] | @json",
    ]);
    if (result.status !== 0) return null;
    const wanted = input.bodies.map((body) => body.trim());
    for (const row of result.stdout.split("\n")) {
      if (!row.trim()) continue;
      const [id, login, commit, url, body] = JSON.parse(row) as [unknown, unknown, unknown, unknown, unknown];
      if (login !== me || commit !== input.commitId || typeof body !== "string") continue;
      if (!wanted.includes(body.trim())) continue;
      if ((typeof id === "number" || typeof id === "string") && typeof url === "string") return { id: String(id), url };
    }
    return null;
  } catch {
    return null;
  }
}

/** New-side lines in a unified patch: added and context lines, which are the ones a RIGHT-side comment can hit. */
export function patchNewLines(patch: string): Set<number> {
  const lines = new Set<number>();
  let next = 0;
  for (const row of patch.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(row);
    if (hunk) {
      next = Number(hunk[1]);
      continue;
    }
    if (next === 0 || row.startsWith("-") || row.startsWith("\\")) continue;
    lines.add(next);
    next += 1;
  }
  return lines;
}

function pullRequestDiffLines(checkout: string, number: number): Map<string, Set<number> | null> | null {
  try {
    const repo = githubOwnerRepo(checkout);
    const result = runGh(checkout, [
      "api",
      "--paginate",
      `repos/${repo.owner}/${repo.name}/pulls/${number}/files?per_page=100`,
      "--jq",
      ".[] | [.filename, .patch] | @json",
    ]);
    if (result.status !== 0) return null;
    const files = new Map<string, Set<number> | null>();
    for (const row of result.stdout.split("\n")) {
      if (!row.trim()) continue;
      const [name, patch] = JSON.parse(row) as [unknown, unknown];
      if (typeof name === "string") files.set(name, typeof patch === "string" ? patchNewLines(patch) : null);
    }
    return files;
  } catch {
    return null;
  }
}

function githubOwnerRepo(checkout: string): { owner: string; name: string } {
  const result = runGh(checkout, ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
  const name = result.stdout.trim();
  const [owner, repo] = name.split("/");
  if (result.status !== 0 || !owner || !repo || name.split("/").length !== 2) {
    throw new HostError(
      `Could not read owner/name for the review: ${(result.stderr || result.stdout).trim() || name || "gh repo view failed"}`,
    );
  }
  return { owner, name: repo };
}
