import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { HostError } from "./host.js";
import { jobBasename } from "./paths.js";
import { MAX_SUMMARY_CHARS } from "./pr-summary.js";

/**
 * Feedback ledger under `<kilnDir>/feedback/<jobId>.json`.
 * Job files stay free of stored state. Tick is the only writer.
 * A second tick that sees the same head sha and the same items does not
 * append a round. `at` is when the round was opened, so a later review can
 * be told from one this round already included.
 *
 * Kiln reads pull request state. It does not merge the pull request,
 * approve, or comment.
 */

const EXCERPT_LINES = 40;
const EXCERPT_CHARS = 2_000;

/** Starts every comment Kiln posts, so Kiln never mistakes its own reply, left under the operator's login, for feedback. */
export const KILN_MARKER = "<!-- kiln:";

export function isKilnMarked(body: string): boolean {
  return body.includes(KILN_MARKER);
}

/** What the fix agent did with one review thread. `fixed` carries the commit that fixed it. */
const DispositionSchema = z.object({
  status: z.enum(["fixed", "declined", "needs-you"]),
  sha: z.string().min(1).optional(),
  reason: z.string().min(1).optional(),
});

/** What Kiln has already posted to GitHub for one thread, so a retry never posts twice. */
const PostedSchema = z.object({
  reply: z.boolean().optional(),
  resolved: z.boolean().optional(),
});

const ItemSchema = z.object({
  kind: z.string().min(1),
  source: z.string().min(1),
  summary: z.string().min(1),
  url: z.string().min(1).optional(),
  /** The review thread this item is, when it is one (`kind: "thread"`). GraphQL node id. */
  threadId: z.string().min(1).optional(),
  disposition: DispositionSchema.optional(),
  posted: PostedSchema.optional(),
  /** What the operator did with a `needs-you` thread from the Inbox, so it stops waiting on them. */
  settled: z.enum(["fix", "decline", "later"]).optional(),
});

const RoundSchema = z.object({
  round: z.number().int().min(1),
  headSha: z.string().min(1),
  trigger: z.enum(["ci", "review", "conflict"]),
  items: z.array(ItemSchema).min(1),
  fixRunId: z.string().min(1).optional(),
  /**
   * `unchanged`: the fix run committed nothing, so the pull request head did not move.
   * `answered`: it committed nothing because every thread was declined or left to the operator, which is a result.
   */
  outcome: z.enum(["fixed", "pushed", "unchanged", "answered"]).optional(),
  /** When this round was opened. Review feedback newer than this can start another round. */
  at: z.string().min(1),
  /** The plain-language lead the fix agent wrote for the pull request, when its change made the old one wrong. */
  prSummary: z.string().min(1).optional(),
  /** What Kiln did with `prSummary`: replaced the lead in the pull request body, or left the body as it was. */
  summary: z.enum(["revised", "skipped"]).optional(),
});

const LedgerSchema = z.object({
  jobId: z.string().min(1),
  rounds: z.array(RoundSchema),
  /** Failing checks Kiln already reran once (their item sources). A second failure starts a round. */
  reruns: z.array(z.string().min(1)).optional(),
  /** Hash of the status comment Kiln last wrote on the pull request. */
  statusHash: z.string().min(1).optional(),
  /** A further round would pass `maxFixRounds`. The job is needs-human. */
  exhausted: z.boolean().optional(),
  /** Feedback Kiln could not classify. The job is needs-human. No fix is launched. */
  ambiguous: z.boolean().optional(),
  /** `kiln retry` set this to `rounds.length`. Only later rounds count against `maxFixRounds`. */
  retryFrom: z.number().int().min(0).optional(),
  /** The pull request conflicts with its base. Cleared once it reads `MERGEABLE` or Kiln pushes a merge. */
  conflict: z
    .object({ headSha: z.string().min(1), base: z.string().min(1), files: z.array(z.string()) })
    .optional(),
});

export type FeedbackItem = z.infer<typeof ItemSchema>;
export type ThreadDisposition = z.infer<typeof DispositionSchema>;
export type FeedbackRound = z.infer<typeof RoundSchema>;
export type FeedbackLedger = z.infer<typeof LedgerSchema>;

export interface FeedbackCheck {
  name: string;
  /** `completed`, or a not-yet-finished status such as `queued` or `in_progress`. */
  status: string;
  /** Conclusion for a completed check. Null while the check is still running. */
  conclusion: string | null;
  url?: string;
  /** Tail of the check log or the check's output text. Kiln truncates it. */
  logExcerpt?: string;
}

export interface FeedbackReview {
  id: string;
  author: string;
  /** `CHANGES_REQUESTED`, `APPROVED`, `COMMENTED`, `DISMISSED`, `PENDING`, or another GitHub state. */
  state: string;
  body: string;
  submittedAt: string;
  url?: string;
  /** The author is a GitHub App. See `FeedbackComment.isBot`. */
  isBot?: boolean;
}

export interface FeedbackComment {
  id: string;
  author: string;
  body: string;
  path?: string;
  line?: number;
  submittedAt: string;
  url?: string;
  resolved: boolean;
  /** GraphQL node id of the review thread this comment belongs to. Absent for conversation comments. */
  threadId?: string;
  /** The author is a GitHub App (GraphQL `__typename: Bot`), whatever the login looks like. */
  isBot?: boolean;
}

/** One read of an open pull request. Tests stub this. The gh implementation only reads. */
export interface PullRequestFeedback {
  /**
   * Login of the authenticated gh user. That person opens the pull request,
   * so their inline comments count. A top-level note counts only with a `/kiln` prefix.
   */
  operatorLogin: string | null;
  headSha: string;
  checks: FeedbackCheck[];
  reviews: FeedbackReview[];
  comments: FeedbackComment[];
  /** GitHub's `mergeable`. Missing counts as `UNKNOWN`: no answer yet. */
  mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  /** `baseRefName`. */
  base?: string;
  /** Checks on the base branch's tip. A check red there is not this change's fault. Absent when unread. */
  baseChecks?: FeedbackCheck[];
  /** GitHub's `reviewDecision`: `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`, or absent when no review is required. */
  reviewDecision?: string;
}

export type FixTrigger = "ci" | "review" | "conflict";
export type ExhaustReason = "feedback-exhausted" | "pr-conflict";

export interface PullRequestFeedbackSource {
  /**
   * Pull request feedback for `prNumber`.
   * Implementations must not merge, approve, or post a comment.
   */
  read(checkout: string, prNumber: number): PullRequestFeedback;
}

export type FeedbackPlan =
  | { action: "none" }
  | { action: "fix"; headSha: string; trigger: FixTrigger; items: FeedbackItem[] }
  | { action: "conflict"; headSha: string; base?: string }
  /** Failing checks to rerun once before they cost a round. Nothing else is waiting on a fix. */
  | { action: "rerun"; headSha: string; checks: { name: string; source: string; url?: string }[] }
  | { action: "exhaust"; reason: ExhaustReason }
  | { action: "ambiguous" };

const FAILING = new Set(["failure", "timed_out", "startup_failure", "error"]);
const PASSING = new Set(["success", "neutral", "skipped", "cancelled"]);
const QUIET_REVIEW = new Set(["APPROVED", "COMMENTED", "DISMISSED", "PENDING"]);
/** A top-level operator note. The rest of the body is the fix instruction. */
const KILN_REQUEST = /^\/kiln\b\s*/;

export function feedbackLedgerPath(kilnDir: string, jobId: string): string {
  return join(kilnDir, "feedback", `${jobBasename(jobId)}.json`);
}

export function readFeedbackLedger(kilnDir: string, jobId: string): FeedbackLedger | "corrupt" | undefined {
  const path = feedbackLedgerPath(kilnDir, jobId);
  if (!existsSync(path)) return undefined;
  try {
    const parsed = LedgerSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    if (parsed.jobId !== jobId) return "corrupt";
    return parsed;
  } catch {
    return "corrupt";
  }
}

export function writeFeedbackLedger(kilnDir: string, ledger: FeedbackLedger): void {
  const path = feedbackLedgerPath(kilnDir, ledger.jobId);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(LedgerSchema.parse(ledger), null, 2)}\n`);
  renameSync(tmp, path);
}

/** A round that has not been marked fixed or pushed. Undefined once the ledger is closed. */
export function openFeedbackRound(ledger: FeedbackLedger | undefined): FeedbackRound | undefined {
  if (!ledger || ledger.exhausted || ledger.ambiguous) return undefined;
  return [...ledger.rounds].reverse().find((round) => round.outcome === undefined);
}

/** Rounds since the last manual retry. */
export function roundsSinceRetry(ledger: FeedbackLedger | undefined): FeedbackRound[] {
  return ledger?.rounds.slice(ledger.retryFrom ?? 0) ?? [];
}

/** Total rounds, counted or not, that stop a job whatever they did. A job that never settles still ends. */
const ROUND_CAP_FACTOR = 3;

/**
 * True when another round would pass `maxFixRounds`. Only rounds that changed something count: one that
 * committed nothing (`unchanged`) or only answered threads (`answered`) did not use up an attempt. A hard cap on
 * all rounds keeps a job that never settles from running forever.
 */
export function roundsExhausted(ledger: FeedbackLedger | undefined, maxFixRounds: number): boolean {
  const rounds = roundsSinceRetry(ledger);
  const changed = rounds.filter((round) => round.outcome !== "unchanged" && round.outcome !== "answered");
  return changed.length >= maxFixRounds || rounds.length >= maxFixRounds * ROUND_CAP_FACTOR;
}

/** The Actions run id in a check's details url, which `gh run rerun` takes. Other checks cannot be rerun. */
export function checkRunId(url: string | undefined): string | undefined {
  return url ? /\/actions\/runs\/(\d+)(?:\/|$)/.exec(url)?.[1] : undefined;
}

/** Last 40 lines, and at most 2000 characters, keeping the tail. */
export function truncateExcerpt(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const lines = trimmed.split(/\r?\n/).slice(-EXCERPT_LINES);
  let excerpt = lines.join("\n").trim();
  if (excerpt.length > EXCERPT_CHARS) excerpt = excerpt.slice(excerpt.length - EXCERPT_CHARS).trim();
  return excerpt;
}

/**
 * Kiln itself, and any GitHub App (`name[bot]`).
 * CI checks are not authors, so a failing check still counts.
 * The operator is not ignored: they open the pull request, and GitHub will
 * not let them request changes on it.
 */
export function isIgnoredAuthor(author: string, reviewBots: readonly string[] = [], isBot = false): boolean {
  const login = author.trim().toLowerCase();
  if (!login) return false;
  if (login === "kiln") return true;
  if (!isBot && !login.endsWith("[bot]")) return false;
  const name = botName(login);
  return !reviewBots.some((bot) => botName(bot) === name);
}

/**
 * GitHub shows a bot as `name[bot]` in its REST API but as plain `name` in GraphQL and `gh pr view`, which is where
 * Kiln reads from, so a login alone does not say whether an author is a bot: GraphQL's `__typename` does.
 * Compare names without the suffix.
 */
function botName(login: string): string {
  return login.trim().toLowerCase().replace(/\[bot\]$/, "");
}


function isOperator(author: string, operatorLogin: string | null): boolean {
  if (!operatorLogin) return false;
  return author.trim().toLowerCase() === operatorLogin.trim().toLowerCase();
}

/** Text after a leading `/kiln`, or undefined when the body is not a kiln request. */
function kilnRequest(body: string): string | undefined {
  const trimmed = body.trim();
  const match = KILN_REQUEST.exec(trimmed);
  if (!match) return undefined;
  const rest = trimmed.slice(match[0].length).trim();
  return rest.length > 0 ? rest : undefined;
}

/** An inline comment or any other comment that belongs to a review thread. */
function isThreadComment(comment: FeedbackComment): boolean {
  return Boolean(comment.path) || typeof comment.line === "number";
}

/**
 * What this tick should do with one pull request snapshot.
 * Pending checks are ignored. A failing check counts only on a head sha that
 * no round has already recorded. Review feedback counts when it is newer than
 * the last round and was not already an item. The same sha and the same item
 * source never return `fix` twice.
 */
export function planFeedback(input: {
  maxFixRounds: number;
  ledger: FeedbackLedger | undefined;
  snapshot: PullRequestFeedback;
  /** Bot logins the config lists as reviewers (`reviewBotsFor`). Their comments count like a person's. */
  reviewBots?: readonly string[];
}): FeedbackPlan {
  const bots = input.reviewBots ?? [];
  const ledger = input.ledger;
  if (ledger?.exhausted || ledger?.ambiguous) return { action: "none" };
  if (openFeedbackRound(ledger)) return { action: "none" };

  // A conflict comes before checks and reviews: CI on a branch that cannot merge says little.
  // A retry clears the stop, so only rounds since then count as already seen.
  if (input.snapshot.mergeable === "CONFLICTING") {
    const source = conflictSource(input.snapshot.headSha);
    const tried = roundsSinceRetry(ledger).some((round) => round.items.some((item) => item.source === source));
    if (!tried) {
      return {
        action: "conflict",
        headSha: input.snapshot.headSha,
        ...(input.snapshot.base ? { base: input.snapshot.base } : {}),
      };
    }
  }

  const seen = new Set<string>();
  for (const round of ledger?.rounds ?? []) {
    for (const item of round.items) seen.add(item.source);
  }
  const last = ledger?.rounds.at(-1);
  const lastAt = last ? Date.parse(last.at) : Number.NaN;
  const shaIsNew = !last || last.headSha !== input.snapshot.headSha;

  const isNew = (source: string, submittedAt: string | undefined): boolean => {
    if (seen.has(source)) return false;
    if (!last) return true;
    if (!submittedAt) return true;
    const at = Date.parse(submittedAt);
    if (!Number.isFinite(at) || !Number.isFinite(lastAt)) return true;
    return at > lastAt;
  };

  let ambiguous = false;
  const items: FeedbackItem[] = [];
  const reruns: { name: string; source: string; url?: string }[] = [];

  if (shaIsNew) {
    for (const check of input.snapshot.checks) {
      const status = normalize(check.status);
      const conclusion = check.conclusion ? normalize(check.conclusion) : null;
      if (isPending(status, conclusion)) continue;
      if (conclusion && PASSING.has(conclusion)) continue;
      if (conclusion && FAILING.has(conclusion)) {
        const source = `check:${input.snapshot.headSha}:${check.name}`;
        if (seen.has(source)) continue;
        // Triage before a round is spent. A check already red on the base branch is not this change's doing, so
        // it waits for the base to be fixed. Any other failure is rerun once (a flaky test passes the second
        // time); only a repeat failure starts a round. A check that cannot be rerun is taken as the change's.
        if (baseIsRed(input.snapshot.baseChecks, check.name)) continue;
        if (checkRunId(check.url) && !(ledger?.reruns ?? []).includes(source)) {
          reruns.push({ name: check.name, source, ...(check.url ? { url: check.url } : {}) });
          continue;
        }
        const excerpt = check.logExcerpt ? truncateExcerpt(check.logExcerpt) : "";
        const summary = excerpt ? `${check.name} failed\n\n${excerpt}` : `${check.name} failed`;
        items.push({
          kind: "check",
          source,
          summary,
          ...(check.url ? { url: check.url } : {}),
        });
        continue;
      }
      ambiguous = true;
    }
  }

  for (const review of input.snapshot.reviews) {
    if (isIgnoredAuthor(review.author, bots, review.isBot)) continue;
    const source = `review:${review.id}`;
    if (isOperator(review.author, input.snapshot.operatorLogin)) {
      const request = kilnRequest(review.body);
      if (!request || !isNew(source, review.submittedAt)) continue;
      items.push({
        kind: "review",
        source,
        summary: request,
        ...(review.url ? { url: review.url } : {}),
      });
      continue;
    }
    const state = review.state.trim().toUpperCase();
    if (QUIET_REVIEW.has(state)) continue;
    if (state !== "CHANGES_REQUESTED") {
      ambiguous = true;
      continue;
    }
    if (!isNew(source, review.submittedAt)) continue;
    const body = review.body.trim();
    items.push({
      kind: "review",
      source,
      summary: body ? `Changes requested\n\n${body}` : "Changes requested",
      ...(review.url ? { url: review.url } : {}),
    });
  }

  // One item per unresolved review thread, however many comments it has.
  const threads = new Map<string, FeedbackComment[]>();
  for (const comment of input.snapshot.comments) {
    if (!comment.threadId || comment.resolved) continue;
    threads.set(comment.threadId, [...(threads.get(comment.threadId) ?? []), comment]);
  }
  for (const [threadId, comments] of threads) {
    const latest = comments.at(-1)!;
    // The last word is Kiln's own reply, or a bot the repo does not list: nothing is waiting on a fix.
    if (isIgnoredAuthor(latest.author, bots, latest.isBot) || isKilnMarked(latest.body)) continue;
    // A new reply is a new source, so a thread that was answered and then replied to opens again.
    const source = `thread:${threadId}:${latest.id}`;
    if (!isNew(source, latest.submittedAt)) continue;
    const first = comments[0]!;
    const where = first.path ? (typeof first.line === "number" ? `${first.path}:${first.line}` : first.path) : "";
    // Comments from unlisted bots stay out of the agent's prompt, not just out of the trigger.
    const lines = comments
      .filter((comment) => !isIgnoredAuthor(comment.author, bots, comment.isBot))
      .map((comment) => `${comment.author || "someone"}: ${comment.body.trim()}`);
    const summary = [where, ...lines].filter((part) => part.length > 0).join("\n\n");
    items.push({
      kind: "thread",
      source,
      threadId,
      summary: summary || "Review thread",
      ...(first.url ? { url: first.url } : {}),
    });
  }

  for (const comment of input.snapshot.comments) {
    if (comment.threadId) continue;
    if (comment.resolved) continue;
    if (isIgnoredAuthor(comment.author, bots, comment.isBot) || isKilnMarked(comment.body)) continue;
    const source = `comment:${comment.id}`;
    if (!isNew(source, comment.submittedAt)) continue;
    const operator = isOperator(comment.author, input.snapshot.operatorLogin);
    let body = comment.body.trim();
    if (!isThreadComment(comment)) {
      // Top-level conversation notes are not review threads. Other people
      // still act through a review or an inline comment. The operator acts
      // here only with a `/kiln` request, and the prefix stays out of the prompt.
      if (!operator) continue;
      const request = kilnRequest(comment.body);
      if (!request) continue;
      body = request;
    }
    const where = comment.path ? (typeof comment.line === "number" ? `${comment.path}:${comment.line}` : comment.path) : "";
    const summary = [where, body].filter((part) => part.length > 0).join("\n\n") || "Review comment";
    items.push({
      kind: "comment",
      source,
      summary,
      ...(comment.url ? { url: comment.url } : {}),
    });
  }

  if (items.length === 0 && reruns.length > 0 && !ambiguous) {
    return { action: "rerun", headSha: input.snapshot.headSha, checks: reruns };
  }
  if (items.length === 0) return ambiguous ? { action: "ambiguous" } : { action: "none" };
  if (roundsExhausted(ledger, input.maxFixRounds)) return { action: "exhaust", reason: "feedback-exhausted" };
  const trigger = items.some((item) => item.kind === "check") ? "ci" : "review";
  return { action: "fix", headSha: input.snapshot.headSha, trigger, items };
}

function baseIsRed(baseChecks: readonly FeedbackCheck[] | undefined, name: string): boolean {
  return (baseChecks ?? []).some((check) => {
    const conclusion = check.conclusion ? normalize(check.conclusion) : null;
    return check.name === name && conclusion !== null && FAILING.has(conclusion);
  });
}

/** Item source for a conflict on one head commit. */
export function conflictSource(headSha: string): string {
  return `conflict:${headSha}`;
}

/** Item summary for a conflict round: the conflicting files, or the failing test output after a clean merge. */
export function conflictSummary(base: string, result: { files: readonly string[] } | { output: string }): string {
  if ("files" in result) {
    const files = result.files.map((file) => `- ${file}`).join("\n");
    return files ? `Conflicts with ${base}\n\n${files}` : `Conflicts with ${base}`;
  }
  const output = truncateExcerpt(result.output);
  return output ? `Tests failed after merging ${base}\n\n${output}` : `Tests failed after merging ${base}`;
}

/** Original spec plus the feedback items the fix agent has to address. */
export function feedbackSpec(spec: string, items: readonly FeedbackItem[], base?: string, currentSummary?: string): string {
  const blocks = items.map((item) => {
    const body = item.summary.trim();
    const head = item.threadId ? `### Thread \`${item.threadId}\`\n\n` : "";
    return head + (item.url ? `${body}\n\n${item.url}` : body);
  });
  const threadNote = items.some((item) => item.threadId)
    ? [
        "Each item headed `Thread` is one review thread. In your JSON result, `threads` lists every one of them by its id with one disposition:",
        "- `fixed`: you changed the code to address it.",
        "- `declined`: you did not change anything, and `reason` says why in a sentence a reviewer can read.",
        "- `needs-you`: a person has to decide, and `reason` says what the question is.",
        "A reply you do not agree with is a `declined`, not a silence. Do not leave a thread out.",
        "",
      ]
    : [];
  const conflict = items.some((item) => item.kind === "conflict")
    ? [
        `This pull request conflicts with its base branch \`${base ?? "the base"}\`.`,
        `Run \`git merge origin/${base ?? "<base>"}\` on the current branch. Do not rebase.`,
        "Resolve every conflict, keeping the intent of both sides. Run the repo's test command and make it pass.",
        "Commit the merge on the current branch.",
        "",
      ]
    : [];
  return [
    spec.trim(),
    "",
    "## Pull request feedback",
    "",
    ...(currentSummary
      ? ["The pull request description currently opens with this summary:", "", `> ${currentSummary.replace(/\n+/g, "\n> ")}`, ""]
      : []),
    ...conflict,
    "Address every item below. Commit on the current branch.",
    "Do not push. Do not force-push. Do not open a pull request. Do not approve one. Do not comment on one.",
    "",
    ...threadNote,
    blocks.join("\n\n"),
    "",
  ].join("\n");
}

/**
 * The fix agent's `threads` list from its result, keyed by thread id. An entry that does not parse is dropped,
 * and one thread listed twice keeps its last word.
 */
export function parseThreadResults(result: unknown): Map<string, ThreadDisposition> {
  const out = new Map<string, ThreadDisposition>();
  const list = typeof result === "object" && result !== null ? (result as { threads?: unknown }).threads : undefined;
  if (!Array.isArray(list)) return out;
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    const parsed = DispositionSchema.safeParse({
      status: record.status,
      ...(typeof record.sha === "string" && record.sha.trim() ? { sha: record.sha.trim() } : {}),
      ...(typeof record.reason === "string" && record.reason.trim() ? { reason: record.reason.trim() } : {}),
    });
    if (id && parsed.success) out.set(id, parsed.data);
  }
  return out;
}

/** The fix agent's revised pull request lead, trimmed and capped, or undefined when it gave none. */
export function parsePrSummary(result: unknown): string | undefined {
  const raw = typeof result === "object" && result !== null ? (result as { prSummary?: unknown }).prSummary : undefined;
  const text = typeof raw === "string" ? raw.trim() : "";
  return text && text.length <= MAX_SUMMARY_CHARS ? text : undefined;
}

/**
 * Sets each thread item's disposition from what the fix agent said. A thread it left out is `needs-you`:
 * Kiln never reads silence as "done". `fixed` takes `pushedSha` when the agent gave no commit. With no `pushedSha`
 * nothing was committed, so a `fixed` claim cannot be true and becomes `needs-you` too.
 * Returns true when any item changed.
 */
export function applyThreadResults(
  round: FeedbackRound,
  results: ReadonlyMap<string, ThreadDisposition>,
  pushedSha?: string,
): boolean {
  let changed = false;
  for (const item of round.items) {
    if (!item.threadId) continue;
    const said = results.get(item.threadId);
    const next: ThreadDisposition = !said
      ? { status: "needs-you", reason: "The fix agent did not say what it did with this thread." }
      : said.status === "fixed" && !pushedSha
        ? { status: "needs-you", reason: "The fix agent said this was fixed but committed nothing." }
        : { ...said, ...(said.status === "fixed" && !said.sha && pushedSha ? { sha: pushedSha } : {}) };
    if (JSON.stringify(item.disposition) !== JSON.stringify(next)) {
      item.disposition = next;
      changed = true;
    }
  }
  return changed;
}

/** Agent text for a public comment: no control characters, no @-mentions that would notify someone, bounded. */
export function cleanReply(text: string, max = 800): string {
  const flat = text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/@/g, "@\u200b")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** What Kiln says in a thread for one disposition, or undefined when it says nothing (`needs-you`). */
export function threadReply(disposition: ThreadDisposition, pushedSha?: string): string | undefined {
  if (disposition.status === "fixed") {
    const sha = (disposition.sha ?? pushedSha)?.slice(0, 7);
    return `${KILN_MARKER}reply -->\nFixed${sha ? ` in \`${sha}\`` : ""}.`;
  }
  if (disposition.status === "declined") {
    const reason = disposition.reason ? cleanReply(disposition.reason) : "";
    return `${KILN_MARKER}reply -->\nNot changing this${reason ? `: ${reason}` : "."}`;
  }
  return undefined;
}

/** The one status comment on the pull request, rebuilt from the ledger. */
export function statusBody(ledger: FeedbackLedger): string {
  const lines = [`${KILN_MARKER}status -->`, "**Kiln**", ""];
  for (const round of ledger.rounds) {
    const threads = round.items.filter((item) => item.threadId);
    const count = (status: ThreadDisposition["status"]) => threads.filter((item) => item.disposition?.status === status).length;
    const parts: string[] = [];
    if (threads.length > 0) {
      const fixed = count("fixed");
      const declined = count("declined");
      const needs = count("needs-you");
      parts.push(`${threads.length} review thread${threads.length === 1 ? "" : "s"}: ${fixed} fixed, ${declined} declined, ${needs} waiting on a person`);
    }
    const others = round.items.length - threads.length;
    if (others > 0) parts.push(`${others} other item${others === 1 ? "" : "s"}`);
    const outcome = round.outcome ? ` (${feedbackRoundLabel(round)})` : " (in progress)";
    lines.push(`- Round ${round.round}${outcome}: ${parts.join("; ") || "no items"}`);
  }
  return lines.join("\n");
}

/** A review thread Kiln left for a person: what it was asked, and why Kiln did not act on it. */
export interface OpenAsk {
  /** GraphQL node id of the review thread. */
  threadId: string;
  where?: string;
  reason: string;
  url?: string;
}

/**
 * Threads a fix round marked `needs-you` that no later round has taken up. A reply in the thread opens a new round
 * with the same thread id, so a later round for it ends the wait whatever it decided.
 */
export function openAsks(rounds: readonly FeedbackRound[]): OpenAsk[] {
  const asks: OpenAsk[] = [];
  rounds.forEach((round, index) => {
    for (const item of round.items) {
      if (!item.threadId || item.disposition?.status !== "needs-you" || item.settled) continue;
      const taken = rounds.slice(index + 1).some((later) => later.items.some((other) => other.threadId === item.threadId));
      if (taken) continue;
      const [first = "", blank, ...rest] = item.summary.split("\n");
      const where = blank === "" && rest.length > 0 && !/\s/.test(first) ? first : undefined;
      asks.push({ threadId: item.threadId, ...(where ? { where } : {}), reason: item.disposition.reason ?? "A person has to decide.", ...(item.url ? { url: item.url } : {}) });
    }
  });
  return asks;
}

/** One line for a disposition, for the round drawer. */
export function dispositionText(disposition: ThreadDisposition | undefined): string {
  if (!disposition) return "";
  const sha = disposition.sha ? ` ${disposition.sha.slice(0, 7)}` : "";
  const reason = disposition.reason ? `: ${disposition.reason}` : "";
  return `${disposition.status}${sha}${reason}`;
}

/** Chip text for one feedback round. Outcome, when set, follows the trigger. */
export function feedbackRoundLabel(round: {
  trigger: FixTrigger;
  outcome?: "fixed" | "pushed" | "unchanged" | "answered";
}): string {
  const trigger =
    round.trigger === "ci" ? "CI failed" : round.trigger === "conflict" ? "base conflict" : "changes requested";
  if (round.outcome === "pushed") return `${trigger} · pushed`;
  if (round.outcome === "fixed") return `${trigger} · fixed`;
  if (round.outcome === "unchanged") return `${trigger} · no change`;
  if (round.outcome === "answered") return `${trigger} · answered`;
  return trigger;
}

/** Drawer markdown for one round. Item urls become links. */
export function feedbackRoundText(round: FeedbackRound): string {
  const lines = [`# R${round.round}`, "", feedbackRoundLabel(round), ""];
  for (const item of round.items) {
    const [title, ...rest] = item.summary.split("\n");
    const head = (title ?? item.kind).trim();
    const said = dispositionText(item.disposition);
    const tail = said ? ` (${said})` : "";
    lines.push(item.url ? `- [${head}](${item.url})${tail}` : `- ${head}${tail}`);
    const body = rest.join("\n").trim();
    if (body) lines.push("", body);
    lines.push("");
  }
  return `${lines.join("\n").trim()}\n`;
}

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function isPending(status: string, conclusion: string | null): boolean {
  if (status === "completed") return false;
  if (conclusion && (FAILING.has(conclusion) || PASSING.has(conclusion))) return false;
  return true;
}

export type CheckOutcome = "failing" | "pending" | "passed" | "skipped";

/**
 * One check as the pull request panel groups it. A conclusion GitHub adds later
 * that Kiln does not know is `pending`: planFeedback does not act on it either.
 */
export function checkOutcome(check: FeedbackCheck): CheckOutcome {
  const status = normalize(check.status);
  const conclusion = check.conclusion ? normalize(check.conclusion) : null;
  if (isPending(status, conclusion)) return "pending";
  if (conclusion && FAILING.has(conclusion)) return "failing";
  if (conclusion === "skipped" || conclusion === "neutral" || conclusion === "cancelled") return "skipped";
  if (conclusion && PASSING.has(conclusion)) return "passed";
  return conclusion ? "pending" : "passed";
}

export const realPullRequestFeedback: PullRequestFeedbackSource = {
  read(checkout, prNumber) {
    const operatorLogin = ghLogin(checkout);
    const repo = ghRepo(checkout);
    const view = ghJson(checkout, ["pr", "view", String(prNumber), "--json", "headRefOid,statusCheckRollup,reviews,url,mergeable,baseRefName,reviewDecision"]);
    const headSha = stringField(view, "headSha") || stringField(view, "headRefOid");
    if (!/^[0-9a-f]{40}$/.test(headSha)) {
      throw new HostError(`gh pr view did not return a head sha for pull request #${prNumber}.`);
    }
    const prUrl = stringField(view, "url");
    const checks = checksFrom(view);
    attachCheckExcerpts(checkout, repo, headSha, checks);
    const { comments, botReviewIds } = threadsFrom(checkout, repo, prNumber);
    const reviews = reviewsFrom(view, prUrl).map((review) =>
      botReviewIds.has(review.id) ? { ...review, isBot: true } : review,
    );
    const raw = stringField(view, "mergeable");
    const mergeable = raw === "MERGEABLE" || raw === "CONFLICTING" ? raw : "UNKNOWN";
    const base = stringField(view, "baseRefName");
    const reviewDecision = stringField(view, "reviewDecision");
    const failing = checks.some((check) => check.conclusion !== null && FAILING.has(normalize(check.conclusion)));
    const baseChecks = failing && base ? readBaseChecks(checkout, repo, base) : undefined;
    return {
      operatorLogin,
      headSha,
      checks,
      reviews,
      comments,
      mergeable,
      ...(base ? { base } : {}),
      ...(baseChecks ? { baseChecks } : {}),
      ...(reviewDecision ? { reviewDecision } : {}),
    };
  },
};

/** Checks on the base branch's tip, read only when something is failing. An unreadable answer is no answer. */
function readBaseChecks(checkout: string, repo: { owner: string; name: string }, base: string): FeedbackCheck[] | undefined {
  const result = runGh(checkout, ["api", `repos/${repo.owner}/${repo.name}/commits/${encodeURIComponent(base)}/check-runs`, "--paginate"]);
  if (result.status !== 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    const pages = Array.isArray(parsed) ? parsed : [parsed];
    const checks: FeedbackCheck[] = [];
    for (const page of pages) {
      const list = typeof page === "object" && page !== null ? (page as Record<string, unknown>).check_runs : undefined;
      if (!Array.isArray(list)) continue;
      for (const entry of list) {
        if (typeof entry !== "object" || entry === null) continue;
        const record = entry as Record<string, unknown>;
        const name = stringField(record, "name");
        if (name) checks.push({ name, status: stringField(record, "status") || "completed", conclusion: stringField(record, "conclusion") || null });
      }
    }
    return checks;
  } catch {
    return undefined;
  }
}

function ghLogin(checkout: string): string {
  const result = runGh(checkout, ["api", "user", "--jq", ".login"]);
  const login = result.stdout.trim();
  if (result.status !== 0 || !login || /\s/.test(login)) {
    throw new HostError(
      `Could not read the gh login. Kiln will not act on pull request feedback until gh api user works. ${result.stderr.trim()}`.trim(),
    );
  }
  return login;
}

function ghRepo(checkout: string): { owner: string; name: string } {
  const result = runGh(checkout, ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
  const name = result.stdout.trim();
  const [owner, repo] = name.split("/");
  if (result.status !== 0 || !owner || !repo || name.split("/").length !== 2) {
    throw new HostError(`Could not read owner/name for ${checkout}: ${result.stderr.trim() || name || "gh repo view failed"}`);
  }
  return { owner, name: repo };
}

function ghJson(checkout: string, args: string[]): Record<string, unknown> {
  const result = runGh(checkout, args);
  if (result.status !== 0) {
    throw new HostError(`Could not read the pull request: ${(result.stderr || result.stdout).trim() || "gh failed"}`);
  }
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new HostError("gh pr view returned data that is not a JSON object.");
  }
}

function checksFrom(view: Record<string, unknown>): FeedbackCheck[] {
  const rollup = view.statusCheckRollup;
  if (!Array.isArray(rollup)) return [];
  const checks: FeedbackCheck[] = [];
  for (const entry of rollup) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const name = stringField(record, "name") || stringField(record, "context");
    if (!name) continue;
    const status = stringField(record, "status") || (stringField(record, "state") ? "completed" : "");
    const conclusion = stringField(record, "conclusion") || stringField(record, "state") || null;
    const url = stringField(record, "detailsUrl") || stringField(record, "targetUrl") || undefined;
    if (stringField(record, "state").toUpperCase() === "PENDING") {
      checks.push({ name, status: "pending", conclusion: null, ...(url ? { url } : {}) });
      continue;
    }
    checks.push({
      name,
      status: status || "completed",
      conclusion: conclusion && conclusion.toUpperCase() !== "PENDING" ? conclusion : null,
      ...(url ? { url } : {}),
    });
  }
  return checks;
}

function attachCheckExcerpts(
  checkout: string,
  repo: { owner: string; name: string },
  headSha: string,
  checks: FeedbackCheck[],
): void {
  const failing = checks.filter((check) => {
    const conclusion = check.conclusion ? normalize(check.conclusion) : null;
    return conclusion !== null && FAILING.has(conclusion);
  });
  if (failing.length === 0) return;
  const result = runGh(checkout, [
    "api",
    `repos/${repo.owner}/${repo.name}/commits/${headSha}/check-runs`,
    "--paginate",
  ]);
  if (result.status !== 0) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return;
  }
  const runs = checkRunList(parsed);
  for (const check of failing) {
    const match = runs.find((run) => run.name === check.name);
    if (!match) continue;
    const excerpt = truncateExcerpt([match.summary, match.text].filter(Boolean).join("\n\n"));
    if (excerpt) check.logExcerpt = excerpt;
  }
}

function checkRunList(parsed: unknown): { name: string; summary: string; text: string }[] {
  const pages = Array.isArray(parsed) ? parsed : [parsed];
  const runs: { name: string; summary: string; text: string }[] = [];
  for (const page of pages) {
    if (typeof page !== "object" || page === null) continue;
    const list = (page as Record<string, unknown>).check_runs;
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (typeof entry !== "object" || entry === null) continue;
      const record = entry as Record<string, unknown>;
      const name = stringField(record, "name");
      if (!name) continue;
      const output = record.output;
      const summary =
        typeof output === "object" && output !== null ? stringField(output as Record<string, unknown>, "summary") : "";
      const text =
        typeof output === "object" && output !== null ? stringField(output as Record<string, unknown>, "text") : "";
      runs.push({ name, summary, text });
    }
  }
  return runs;
}

function reviewsFrom(view: Record<string, unknown>, prUrl: string): FeedbackReview[] {
  if (!Array.isArray(view.reviews)) return [];
  const reviews: FeedbackReview[] = [];
  for (const entry of view.reviews) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const id = reviewId(record);
    if (!id) continue;
    const author = authorLogin(record.author);
    const state = stringField(record, "state") || "COMMENTED";
    const body = stringField(record, "body");
    const submittedAt = stringField(record, "submittedAt");
    const url = stringField(record, "url") || reviewUrl(prUrl, id);
    reviews.push({
      id,
      author,
      state,
      body,
      submittedAt,
      ...(url ? { url } : {}),
    });
  }
  return reviews;
}

const THREADS_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      comments(first: 100) {
        nodes {
          id
          body
          createdAt
          url
          author { login __typename }
        }
      }
      reviews(first: 100) {
        nodes {
          id
          author { login __typename }
        }
      }
      reviewThreads(first: 100) {
        nodes {
          id
          isResolved
          comments(first: 20) {
            nodes {
              id
              body
              createdAt
              url
              path
              line
              author { login __typename }
            }
          }
        }
      }
    }
  }
}`.trim();

interface ThreadRead {
  comments: FeedbackComment[];
  /** Node ids of the reviews whose author is a GitHub App. */
  botReviewIds: Set<string>;
}

function threadsFrom(checkout: string, repo: { owner: string; name: string }, prNumber: number): ThreadRead {
  const result = runGh(checkout, [
    "api",
    "graphql",
    "-f",
    `query=${THREADS_QUERY}`,
    "-f",
    `owner=${repo.owner}`,
    "-f",
    `name=${repo.name}`,
    "-F",
    `number=${prNumber}`,
  ]);
  if (result.status !== 0) {
    throw new HostError(
      `Could not read review threads for pull request #${prNumber}: ${(result.stderr || result.stdout).trim() || "gh api graphql failed"}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new HostError("gh api graphql returned data that is not JSON.");
  }
  const comments: FeedbackComment[] = [];
  const botReviewIds = new Set<string>();
  const reviewNodes = dig(parsed, ["data", "repository", "pullRequest", "reviews", "nodes"]);
  if (Array.isArray(reviewNodes)) {
    for (const node of reviewNodes) {
      if (typeof node !== "object" || node === null) continue;
      const record = node as Record<string, unknown>;
      if (dig(record, ["author", "__typename"]) === "Bot" && typeof record.id === "string") botReviewIds.add(record.id);
    }
  }
  const conversation = dig(parsed, ["data", "repository", "pullRequest", "comments", "nodes"]);
  if (Array.isArray(conversation)) {
    for (const node of conversation) {
      const comment = commentFrom(node, false);
      if (comment) comments.push(comment);
    }
  }
  const threads = dig(parsed, ["data", "repository", "pullRequest", "reviewThreads", "nodes"]);
  if (!Array.isArray(threads)) return { comments, botReviewIds };
  for (const thread of threads) {
    if (typeof thread !== "object" || thread === null) continue;
    const resolved = (thread as Record<string, unknown>).isResolved === true;
    const threadId = stringField(thread as Record<string, unknown>, "id");
    const nodes = dig(thread, ["comments", "nodes"]);
    if (!Array.isArray(nodes)) continue;
    for (const node of nodes) {
      const comment = commentFrom(node, resolved);
      if (comment) comments.push({ ...comment, ...(threadId ? { threadId } : {}) });
    }
  }
  return { comments, botReviewIds };
}

function commentFrom(node: unknown, resolved: boolean): FeedbackComment | undefined {
  if (typeof node !== "object" || node === null) return undefined;
  const record = node as Record<string, unknown>;
  const id = stringField(record, "id");
  if (!id) return undefined;
  const line = typeof record.line === "number" ? record.line : undefined;
  const path = stringField(record, "path");
  const url = stringField(record, "url");
  return {
    id,
    author: authorLogin(record.author),
    body: stringField(record, "body"),
    ...(path ? { path } : {}),
    ...(line !== undefined ? { line } : {}),
    submittedAt: stringField(record, "createdAt"),
    ...(url ? { url } : {}),
    resolved,
    ...(dig(record, ["author", "__typename"]) === "Bot" ? { isBot: true } : {}),
  };
}

function reviewId(record: Record<string, unknown>): string {
  if (typeof record.id === "string" && record.id.length > 0) return record.id;
  if (typeof record.id === "number" && Number.isFinite(record.id)) return String(record.id);
  return "";
}

function reviewUrl(prUrl: string, id: string): string | undefined {
  const numeric = /\/(\d+)$/.exec(id)?.[1] ?? (/^\d+$/.test(id) ? id : "");
  if (!prUrl || !numeric) return undefined;
  return `${prUrl}#pullrequestreview-${numeric}`;
}

function authorLogin(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null && "login" in value) {
    const login = (value as { login?: unknown }).login;
    return typeof login === "string" ? login : "";
  }
  return "";
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}

function dig(value: unknown, path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (typeof current !== "object" || current === null || !(key in current)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function runGh(checkout: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const bin = process.env.KILN_GH && process.env.KILN_GH.length > 0 ? process.env.KILN_GH : "gh";
  const result = spawnSync(bin, args, {
    cwd: checkout,
    encoding: "utf8",
    env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error && (result.error as NodeJS.ErrnoException).code === "ENOENT") {
    throw new HostError(
      `gh is not installed (looked for ${bin}). Install the GitHub CLI from https://cli.github.com/ and run gh auth login, then run kiln tick again.`,
    );
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr || result.error?.message || "" };
}
