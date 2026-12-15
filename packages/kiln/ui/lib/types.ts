import type { CostPart } from "./cost-bar.js";
/** The parts of GET /api/board the shell reads. Cards read more of it (see src/board-view.ts). */
export interface BoardPayload {
  inboxCount: number;
  handCount: number;
  history: unknown[];
  repos: { repo: string; jobs: unknown[] }[];
  paused: boolean;
  spend: { usd: number; cap: number | null; blocked: boolean; day: string };
  spendText: string;
  sandbox: string;
  tickSeconds: number | null;
  version: string;
  configError: string | null;
}

/** GET /api/pipeline. Mirrors src/pipeline-view.ts: keep the two in step. */
export type Column = "queued" | "running" | "needs-you" | "needs-hand" | "done";

export interface ChainPill {
  label: string;
  href?: string;
  state: "done" | "failed" | "current" | "human" | "upcoming";
  title: string;
}
export type ChainGroup =
  | { kind: "pill"; pill: ChainPill }
  | { kind: "quiet"; name: string; count: number; title: string }
  | { kind: "parallel"; pills: ChainPill[] };

export interface CardView {
  jobId: string;
  title: string;
  issueKey?: string;
  repo: string;
  repoTone: number;
  workflow: string;
  workflowLabel: string;
  state: string;
  column: Column;
  latestEventAt?: string;
  cost?: string;
  canRemove?: boolean;
  chain?: ChainGroup[];
  track?: { segs: { cls: "done" | "failed" | "current" | "upcoming"; label: string }[]; label: string };
  launchFix?: { repo: string; field: string };
  queued?: {
    position?: number;
    held: boolean;
    why: { kind: "waits" | "retry" | "plain" | "none"; text?: string; at?: string };
    blocked?: string;
  };
  running?: {
    step?: { label: string; meta: string; index: number; total: number; elapsed?: string };
    fallback?: { text?: string; retryAt?: string };
    liveness: { kind: string; label?: string };
    note?: string;
  };
  needsYou?: { sentence: string; pr: boolean; action: { href: string; label: string; external: boolean } };
  hand?: { reason: string; retry: boolean; review: boolean };
  done?: {
    outcome: { label: string; glyph: string };
    today: boolean;
    metrics: { cost?: string; runTime?: string; added?: number; removed?: number; files?: number; fixRounds?: number };
  };
}

export interface InboxGlance {
  jobId: string;
  issueKey?: string;
  kind: InboxKind;
  title: string;
  repo: string;
  repoTone: number;
  unblocks: number;
  since?: string;
}

export interface PipelineView {
  cards: CardView[];
  inbox: { total: number; items: InboxGlance[] };
  repos: string[];
  workflows: string[];
  counts: { running: number; needsYou: number; hand: number; queued: number };
  stats: { spendUsd: number; cap: number | null; runsStarted: number; runsFinished: number; runsFailed: number; interventions: number };
}

/** GET /api/inbox. Mirrors src/inbox-payload.ts: keep the two in step. */
export type InboxKind = "decide" | "merge" | "answer" | "stuck";

export interface InboxRow {
  jobId: string;
  title: string;
  repo: string;
  workflow: string;
  kind: InboxKind;
  reason: string;
  recommendation?: { verdict: string; why: string };
  meta: string;
  facts: { label: string; value: string }[];
  waitingOn: { jobId: string; title: string }[];
  unblocks: number;
  since?: string;
  pr?: { href: string; number?: number };
  decision?: { verdicts: { label: string; verdict: string }[]; html: string; approve: boolean; reject: boolean; revise: boolean; escalated?: boolean };
  asks?: { threadId: string; where?: string; reason: string; url?: string }[];
  failure?: { tag: string; step?: string; detailHtml: string; retry: boolean };
}

export interface InboxPayload {
  items: InboxRow[];
  counts: Record<InboxKind | "all", number>;
}

export interface JobFacts {
  repo: string;
  workflow: string;
  since?: string;
  attempt?: { n: number; max: number };
  cost?: string;
  costPartial: boolean;
  sandboxed?: boolean;
  pr?: { href: string; number?: number };
  branch?: string;
}

/** GET /api/jobs/:id/page. Mirrors src/job-page-view.ts: keep the two in step. */
export interface JobPageView {
  jobId: string;
  title: string;
  state: string;
  stateWord: string;
  tone: string;
  held: boolean;
  facts: JobFacts;
  /** The job's latest event time, stored as "seen" so the next visit can count what changed. */
  latest?: string;
  askHtml?: string;
  reason?: string;
  launchFix?: { repo: string; field: string };
  actions: Record<"approve" | "reject" | "revise" | "retry" | "release" | "next" | "hold" | "stop" | "remove", boolean>;
  progress?: { groups: ChainGroup[]; outcome?: string };
  decision?: NonNullable<InboxRow["decision"]>;
  failure?: NonNullable<InboxRow["failure"]> & { reason: string };
  now?: {
    step?: string;
    liveness: { kind: string; label?: string };
    lastActivityAt?: string;
    note?: string;
    command?: string;
    progress?: { index: number; total: number; elapsed?: string };
  };
  body: JobBody;
}

/** Mirrors src/job-body-view.ts: keep the two in step. */
export interface DiffFileRow {
  path: string;
  added: number;
  removed: number;
}

export interface StepRow {
  id: string;
  label: string;
  href?: string;
  round?: number;
  verdict?: string;
  time: string;
  cost: string;
  rounds?: string;
  model: string;
  produced?: { label: string; href: string };
}

export interface ArtifactRow {
  label: string;
  chip: string;
  tone: string;
  detail?: string;
  preview: string;
  open: boolean;
  html?: string;
  text?: string;
  href?: string;
}

export interface JobBody {
  open?: { id: string; label: string; href?: string; bits: string[]; events: LiveEvent[]; running: boolean };
  steps: StepRow[];
  /** Cost per step, in workflow order, for the cost bar. */
  costParts: CostPart[];
  result?: {
    pr?: { label: string; href?: string; sha?: string };
    verdict?: string;
    html?: string;
    notes: string[];
    findings?: { severity: string; file?: string; line?: number; comment: string }[];
    raw?: string;
  };
  changes: {
    branch?: string;
    base?: string;
    pr?: { label: string; href?: string };
    diffStat?: { html?: string; text?: string };
    files: DiffFileRow[];
    commits: { sha: string; subject: string; round?: number }[];
    unavailable?: string;
  };
  timeline: { label: string; entries: { ts: string; summary: string }[] }[];
  side: {
    start: ArtifactRow[];
    files?: { added: number; removed: number; files: DiffFileRow[] };
    rounds: { round: number; latest: boolean; rollup?: { text: string; tone: string }; entries: ArtifactRow[] }[];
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
  };
}

export interface LiveEvent {
  at: string;
  kind: string;
  summary: string;
  detail?: string;
}

/** GET /api/jobs/:id/steps/:step. Mirrors src/step-page-view.ts: keep the two in step. */
export interface StepNavRow {
  id: string;
  label: string;
  state: "done" | "running" | "failed" | "skipped" | "pending";
  note: string;
  href?: string;
  current: boolean;
}

export type StepNavItem = ({ kind: "step" } & StepNavRow) | { kind: "group"; label: string; rows: StepNavRow[] };

type Sections = { heading: string; html: string }[];

export type StepResultView =
  | { kind: "none" }
  | { kind: "spec"; sections: Sections }
  | { kind: "build"; status: string; sections: Sections }
  | { kind: "verify"; outcome: string; tail: string }
  | { kind: "review"; verdict: string; sections: Sections }
  | { kind: "evidence"; sections: Sections }
  | { kind: "approver"; decision: string; sections: Sections };

export interface StepPageView {
  jobId: string;
  title: string;
  state: string;
  stateWord: string;
  tone: string;
  held: boolean;
  facts: JobFacts;
  step: { id: string; label: string; bits: string[]; who: string; commands: number; files: number; running: boolean };
  nav: StepNavItem[];
  changesCount: number;
  hasLog: boolean;
  events: LiveEvent[];
  result: StepResultView;
}

/** GET /api/stats, /api/report, /api/triggers. Mirror src/board-view.ts and src/triggers.ts. */
export interface Spend { day: string; usd: number; cap: number | null; blocked: boolean }
export interface LedgerRow { repo: string; jobId: string; reasons: { reason: string; count: number }[]; total: number }
export interface StatsDoc {
  window: "today" | "7d" | "30d";
  since: string;
  spend: Spend;
  windowUsd: number;
  costByRepo: { repo: string; usd: number }[];
  costByWorkflow: { workflow: string; usd: number }[];
  runs: { started: number; finished: number; failed: number };
  failuresByClass: { class: string; count: number }[];
  interventions: { total: number; rows: LedgerRow[] };
}
export interface DayRun { jobId: string; repo: string; title: string; outcome: "running" | "ok" | "failed"; failureClass?: string; usd: number | null; at: string }
export interface DayReportDoc { day: string; spend: Spend; runs: DayRun[]; interventions: { total: number; rows: LedgerRow[] } }
export interface TriggerRowDoc {
  id: string;
  kind: string;
  enabled: boolean;
  schedule: string;
  label?: string;
  maxNew?: number;
  maxQueued?: number;
  repoLabels?: { repo: string; label: string }[];
  nextFire?: string;
  lastFire?: string;
  lastError?: string;
  lastErrorAt?: string;
  recent: { ts: string; event: string; summary: string }[];
}

/** One row of `GET /workflows.json`: a workflow with the shape of its steps, or the reason it could not be read. */
export interface WorkflowListEntry {
  name: string;
  source: "built-in" | "user";
  error?: string;
  /** For a workflow of yours: the one it was copied from. */
  copiedFrom?: string;
  view?: {
    nodes: { id: string; container: string | null }[];
    containers: { kind: string; id: string; steps: string[]; maxIterations?: number | null; parent?: string | null }[];
  };
}

/** The prompt a step uses, as `GET /workflows/<name>.json` returns it. */
export type WorkflowNodePrompt =
  | { preambleRel: string; preamble: string; factoryRel: string | null; factory: string | null }
  | { inline: string }
  | { file: string };

/** One step of a workflow, as `GET /workflows/<name>.json` returns it. */
export interface WorkflowStep {
  id: string;
  kind: string;
  model: string | null;
  needs: string[];
  produces: string | null;
  tools: string[] | null;
  skills: "all" | string[] | null;
  schemaFields: string[];
  schemaName?: string;
  prompt: WorkflowNodePrompt | null;
  container: string | null;
}

/** One workflow in full: every step, how they depend on each other, and the loops around them. */
export interface WorkflowDetail {
  name: string;
  source: "built-in" | "user";
  error?: string;
  view?: {
    nodes: WorkflowStep[];
    edges: { from: string; to: string; artifact: string; previousRound?: true }[];
    containers: (
      | { kind: "loop"; id: string; until: string; maxIterations: number | null; steps: string[] }
      | { kind: "map"; id: string; over: string; steps: string[] }
      | { kind: "parallel"; id: string; steps: string[]; parent: string | null }
    )[];
  };
}
