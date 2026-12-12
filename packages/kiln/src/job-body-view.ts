import type { ActivityFeed } from "./activity.js";
import type { ArtifactEntry, ArtifactSet } from "./artifacts.js";
import type { DiffFile, JobDetail } from "./board-view.js";
import { formatCost, runningPhaseId, shortSha, startedPhaseIds, type JobView, type PhaseView } from "./job-view.js";
import { renderMarkdown } from "./markdown.js";
import type { PullRequestPanel } from "./pr-panel.js";
import {
  artifactLabel,
  hasUsage,
  MERGE_WORDS,
  nextSentence,
  REVIEW_IDS,
  REVIEW_WORDS,
  roundRollup,
  safeUrl,
  stepHref,
  stepStateBits,
  stepTimeText,
  type BoardClock,
} from "./view-helpers.js";

/** One step that is not running: a row of the steps table. */
export interface StepRowView {
  id: string;
  label: string;
  href?: string;
  round?: number;
  verdict?: string;
  time: string;
  cost: string;
  /** What each round cost, when the step ran more than once. */
  rounds?: string;
  model: string;
  /** Where the step's output is: a text page or the diff. */
  produced?: { label: string; href: string };
}

/** The running step: its name, how it is going, and the activity so far. */
export interface OpenStepView {
  id: string;
  label: string;
  href?: string;
  bits: string[];
  events: { at: string; kind: string; summary: string; detail?: string }[];
  /** A session is writing to it now, so the feed follows the latest line. */
  running: boolean;
}

export interface ResultView {
  /** A review's pull request line. */
  pr?: { label: string; href?: string; sha?: string };
  verdict?: string;
  html?: string;
  notes: string[];
  /** Set for a review, in severity order. */
  findings?: { severity: string; file?: string; line?: number; comment: string }[];
  raw?: string;
}

export interface ArtifactView {
  label: string;
  chip: string;
  tone: string;
  detail?: string;
  preview: string;
  open: boolean;
  /** Markdown the server rendered and escaped, else `text` as is. */
  html?: string;
  text?: string;
  /** Set when the artifact has a page of its own, so the rail links there instead of expanding. */
  href?: string;
}

export interface JobSideView {
  start: ArtifactView[];
  files?: { added: number; removed: number; files: DiffFile[] };
  rounds: { round: number; latest: boolean; rollup?: { text: string; tone: string }; entries: ArtifactView[] }[];
  pr?: {
    number?: number;
    href?: string;
    rows: { label: string; value: string; href?: string }[];
    checks: { name: string; href?: string; outcome: "failing" | "pending"; conclusion?: string }[];
    tally: string;
    noChecks: boolean;
    comments: { human: number; bot: number; open: { text: string; href?: string }[] };
    readAt: number;
  };
  next: string;
  links: { label: string; href: string }[];
  facts: { label: string; value: string }[];
}

/** One segment of the cost bar: what a step (or all the reviews) has cost so far. */
export interface CostPart {
  label: string;
  usd: number;
  /** The step is running now, so the number is still growing. */
  live?: boolean;
}

export interface JobBodyView {
  open?: OpenStepView;
  steps: StepRowView[];
  /** Cost per step, in workflow order, for the cost bar. Steps with no reported cost are left out. */
  costParts: CostPart[];
  result?: ResultView;
  changes: {
    branch?: string;
    base?: string;
    pr?: { label: string; href?: string };
    diffStat?: { html?: string; text?: string };
    files: DiffFile[];
    commits: { sha: string; subject: string; round?: number }[];
    unavailable?: string;
  };
  timeline: { label: string; entries: { ts: string; summary: string }[] }[];
  side: JobSideView;
}

function artifactOf(job: JobView, entry: ArtifactEntry, open: boolean): ArtifactView {
  return {
    label: artifactLabel(job, entry),
    chip: entry.chip,
    tone: entry.tone,
    ...(entry.detail ? { detail: entry.detail } : {}),
    preview: entry.preview,
    open,
    ...(entry.kind === "findings"
      ? { href: `/jobs/${encodeURIComponent(job.jobId)}/findings` }
      : entry.format === "markdown"
        ? { html: renderMarkdown(entry.body) }
        : { text: entry.body }),
  };
}

function resultOf(job: JobView): ResultView | undefined {
  const deliverable = job.deliverable;
  if (!deliverable) return undefined;
  if (deliverable.kind === "review") {
    const number = deliverable.prNumber ?? job.prNumber;
    const url = deliverable.prUrl ?? job.prUrl;
    const sha = deliverable.headSha ?? job.headSha;
    const href = url ? safeUrl(url) : undefined;
    return {
      ...(number || url || sha ? { pr: { label: number ? `${job.repo}#${number}` : "pull request", ...(href ? { href } : {}), ...(sha ? { sha: shortSha(sha) } : {}) } } : {}),
      ...(deliverable.verdict ? { verdict: deliverable.verdict } : {}),
      ...(deliverable.markdown ? { html: renderMarkdown(deliverable.markdown) } : {}),
      notes: [],
      findings: deliverable.findings.map((finding) => ({
        severity: finding.severity,
        ...(finding.file ? { file: finding.file } : {}),
        ...(finding.line !== undefined ? { line: finding.line } : {}),
        comment: finding.comment,
      })),
      ...(deliverable.raw ? { raw: deliverable.raw } : {}),
    };
  }
  return {
    ...(deliverable.markdown ? { html: renderMarkdown(deliverable.markdown) } : {}),
    notes: deliverable.notes.map((note) => note.replace(/(^|\s)#{1,6}\s+/g, "$1")),
  };
}

function producedOf(job: JobView, phase: PhaseView): StepRowView["produced"] {
  const id = encodeURIComponent(job.jobId);
  if (phase.id === "spec" && job.spec) return { label: "Read the spec", href: `/jobs/${id}/spec` };
  if ((REVIEW_IDS as readonly string[]).includes(phase.id) && job.findings) return { label: "Read the findings", href: `/jobs/${id}/findings` };
  if (phase.id === "explore" && job.findings) return { label: "Read the findings", href: `/jobs/${id}/findings` };
  if (phase.id === "build" || phase.id === "fix" || phase.id === "draft") return { label: "See the changes", href: "#changes" };
  return undefined;
}

/** fix-N and other phases outside the workflow's leaf plan have no step page. */
const hasStepPage = (job: JobView, phase: PhaseView) => job.steps.some((step) => step.id === phase.id);

function prCardOf(job: JobView, panel: PullRequestPanel): NonNullable<JobSideView["pr"]> {
  const href = job.prUrl ? safeUrl(job.prUrl) : undefined;
  const rows: { label: string; value: string; href?: string }[] = [{ label: "Head", value: panel.headSha.slice(0, 7) }];
  if (panel.mergeable) rows.push({ label: "Merge", value: MERGE_WORDS[panel.mergeable] });
  if (panel.reviewDecision) rows.push({ label: "Review", value: REVIEW_WORDS[panel.reviewDecision] ?? panel.reviewDecision });
  for (const review of panel.reviews) {
    const link = review.url ? safeUrl(review.url) : undefined;
    rows.push({ label: "Reviewer", value: `${review.author} · ${REVIEW_WORDS[review.state] ?? review.state.toLowerCase().replace(/_/g, " ")}`, ...(link ? { href: link } : {}) });
  }
  const checks = panel.checks.flatMap((check) => {
    if (check.outcome !== "failing" && check.outcome !== "pending") return [];
    const link = check.url ? safeUrl(check.url) : undefined;
    return [{ name: check.name, ...(link ? { href: link } : {}), outcome: check.outcome, ...(check.conclusion ? { conclusion: check.conclusion.toLowerCase() } : {}) }];
  });
  const passed = panel.checks.filter((check) => check.outcome === "passed").length;
  const skipped = panel.checks.filter((check) => check.outcome === "skipped").length;
  return {
    ...(job.prNumber ? { number: job.prNumber } : {}),
    ...(href ? { href } : {}),
    rows,
    checks,
    tally: [passed ? `${passed} passed` : "", skipped ? `${skipped} skipped` : ""].filter(Boolean).join(" · "),
    noChecks: panel.checks.length === 0,
    comments: {
      human: panel.comments.human,
      bot: panel.comments.bot,
      open: panel.comments.unresolved.map((thread) => {
        const link = thread.url ? safeUrl(thread.url) : undefined;
        return { text: [thread.author, thread.where].filter(Boolean).join(" · "), ...(link ? { href: link } : {}) };
      }),
    },
    readAt: panel.readAt,
  };
}

/**
 * The lower half of the job page as JSON: the steps, the result, the diff, the event history and the side rail.
 * Markdown is rendered and escaped here; everything else is data the page lays out.
 */
/** Steps with a reported cost, in workflow order. Reviews share one segment, and a step that ran again adds to its own. */
function costPartsOf(oldestFirst: readonly PhaseView[], openId: string | undefined): CostPart[] {
  const parts = new Map<string, CostPart>();
  for (const phase of oldestFirst) {
    if (phase.costUsd === undefined || !Number.isFinite(phase.costUsd) || phase.costUsd <= 0) continue;
    const label = (REVIEW_IDS as readonly string[]).includes(phase.id) ? "Reviews" : phase.label;
    const part = parts.get(label) ?? { label, usd: 0 };
    part.usd += phase.costUsd;
    if (phase.id === openId) part.live = true;
    parts.set(label, part);
  }
  return [...parts.values()];
}

export function buildJobBodyView(detail: JobDetail, feed: ActivityFeed, artifacts: ArtifactSet, clock: BoardClock): JobBodyView {
  const job = detail.job;
  const deciding = job.column === "needs-you" && job.inbox;
  const openId = runningPhaseId(job, feed);
  const startedIds = startedPhaseIds(job, feed);
  const firstOutput = (id: string) => feed.events.find((event) => event.phase === id)?.at;
  const startOf = (phase: PhaseView) => {
    const at = Date.parse(phase.startedAt ?? firstOutput(phase.id) ?? "");
    return Number.isFinite(at) ? at : phase.id === openId ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  };
  const ran = job.phases.filter((phase) => startedIds.has(phase.id));
  // A finished job lists the steps that did agent work. The rest (Land, Your decision) stay in the progress row.
  const worked = job.finished ? ran.filter((phase) => hasUsage(phase) || phase.verdict) : ran;
  const started = (worked.length > 0 ? worked : ran).sort((left, right) => startOf(right) - startOf(left));
  const openPhase = started.find((phase) => phase.id === openId);
  const events = openPhase ? feed.events.filter((event) => event.phase === openPhase.id) : [];
  const bits = openPhase ? stepStateBits(openPhase, clock, Boolean(openPhase.startedAt)) : [];
  if (openPhase) {
    const commands = events.filter((event) => event.kind === "command").length;
    bits.push(commands === 1 ? "1 command" : `${commands} commands`);
    if (hasUsage(openPhase)) bits.push([openPhase.model ?? "model unknown", formatCost(openPhase.costUsd)].filter(Boolean).join(", "));
  }
  const rows: StepRowView[] = started
    .filter((phase) => phase.id !== openId)
    .map((phase) => {
      const used = hasUsage(phase);
      const produced = producedOf(job, phase);
      return {
        id: phase.id,
        label: phase.label,
        ...(hasStepPage(job, phase) ? { href: stepHref(job, phase.id) } : {}),
        ...(phase.iteration !== undefined ? { round: phase.iteration } : {}),
        ...(phase.verdict ? { verdict: phase.verdict } : {}),
        time: stepTimeText(phase),
        cost: used ? (formatCost(phase.costUsd) ?? "cost unknown") : "",
        ...(phase.rounds && phase.rounds.length > 1
          ? { rounds: phase.rounds.map((item, index) => `round ${index + 1} ${formatCost(item.usd) ?? "cost unknown"}`).join(", ") }
          : {}),
        model: used ? `${phase.model ?? "model unknown"}${phase.modelSource === "workflow" ? " (configured)" : ""}` : "",
        ...(produced ? { produced } : {}),
      };
    });

  const changes = detail.changes;
  const diffStat = changes.diffStat
    ? /^#{1,6}\s/m.test(changes.diffStat)
      ? { html: renderMarkdown(changes.diffStat) }
      : { text: changes.diffStat }
    : undefined;
  const prHref = changes.prUrl ? safeUrl(changes.prUrl) : undefined;
  const files = changes.files ?? [];
  const rail = detail.rail;
  const facts: { label: string; value: string }[] = [];
  if (rail.issue) facts.push({ label: "Issue", value: rail.issue });
  if (rail.ci) facts.push({ label: "CI", value: rail.ci });
  if (rail.risk) facts.push({ label: "Risk", value: rail.risk });
  if (rail.fixRounds.used > 0) facts.push({ label: "Fix rounds", value: `${rail.fixRounds.used} / ${rail.fixRounds.cap}` });
  if (!job.finished && (rail.failureClass || rail.fingerprint)) facts.push({ label: "Failure", value: [rail.failureClass, rail.fingerprint].filter(Boolean).join(" · ") });
  const id = encodeURIComponent(job.jobId);
  const links: { label: string; href: string }[] = [];
  if (job.spec) links.push({ label: "Spec", href: `/jobs/${id}/spec` });
  if (job.log) links.push({ label: "Raw log", href: `/jobs/${id}/log` });
  if (job.findings) links.push({ label: "Findings", href: `/jobs/${id}/findings` });
  const result = !deciding ? resultOf(job) : undefined;

  return {
    ...(openPhase
      ? {
          open: {
            id: openPhase.id,
            label: openPhase.label,
            ...(hasStepPage(job, openPhase) ? { href: stepHref(job, openPhase.id) } : {}),
            bits,
            running: feed.running,
            events: events.map((event) => ({ at: event.at, kind: event.kind, summary: event.summary, ...(event.detail ? { detail: event.detail } : {}) })),
          },
        }
      : {}),
    steps: rows,
    costParts: costPartsOf(ran, openId),
    ...(result ? { result } : {}),
    changes: {
      ...(changes.branch ? { branch: changes.branch } : {}),
      ...(changes.base ? { base: changes.base } : {}),
      ...(changes.prNumber || prHref ? { pr: { label: changes.prNumber ? `PR #${changes.prNumber}` : "pull request", ...(prHref ? { href: prHref } : {}) } } : {}),
      ...(diffStat ? { diffStat } : {}),
      files,
      commits: changes.commits.map((commit) => ({ sha: commit.sha.slice(0, 12), subject: commit.subject, ...(commit.round !== undefined ? { round: commit.round } : {}) })),
      ...(changes.changesUnavailable ? { unavailable: changes.changesUnavailable } : {}),
    },
    timeline: job.timeline.map((run) => ({ label: run.runId ? `Run ${run.runId}` : "Job", entries: run.entries.map((entry) => ({ ts: entry.ts, summary: entry.summary })) })),
    side: {
      start: artifacts.start.map((entry) => artifactOf(job, entry, false)),
      ...(files.length > 0
        ? { files: { added: files.reduce((total, file) => total + file.added, 0), removed: files.reduce((total, file) => total + file.removed, 0), files } }
        : {}),
      rounds: artifacts.rounds.map((round) => {
        const roll = roundRollup(job, round.entries);
        return {
          round: round.round,
          latest: round.latest,
          ...(roll.text ? { rollup: roll } : {}),
          entries: round.entries.map((entry) => artifactOf(job, entry, entry.tone === "bad" || entry.tone === "warn" || (round.latest && entry.kind === "approver"))),
        };
      }),
      ...(detail.pullRequest ? { pr: prCardOf(job, detail.pullRequest) } : {}),
      next: nextSentence(job),
      links,
      facts,
    },
  };
}
