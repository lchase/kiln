/** The parts of GET /api/board the shell reads. Cards read more of it (see src/board-view.ts). */
export interface BoardPayload {
  inboxCount: number;
  handCount: number;
  history: unknown[];
  repos: { repo: string; jobs: unknown[] }[];
  paused: boolean;
  spend: { usd: number; cap: number | null; blocked: boolean; day: string };
  spendText: string;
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
  repo: string;
  repoTone: number;
  workflow: string;
  workflowLabel: string;
  state: string;
  column: Column;
  latestEventAt?: string;
  cost?: string;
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
    step?: { label: string; meta: string };
    fallback?: { text?: string; retryAt?: string };
    liveness: { kind: string; label?: string };
    note?: string;
  };
  needsYou?: { sentence: string; pr: boolean; action: { href: string; label: string; external: boolean } };
  hand?: { reason: string; retry: boolean; review: boolean };
  done?: {
    outcome: { label: string; glyph: string };
    metrics: { cost?: string; runTime?: string; added?: number; removed?: number; files?: number; fixRounds?: number };
  };
}

export interface PipelineView {
  cards: CardView[];
  repos: string[];
  workflows: string[];
  counts: { running: number; needsYou: number; hand: number };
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
  recommendation?: string;
  unblocks: number;
  since?: string;
  pr?: { href: string; number?: number };
  decision?: { verdicts: { label: string; verdict: string }[]; html: string; approve: boolean; reject: boolean; revise: boolean };
  failure?: { tag: string; step?: string; detailHtml: string; retry: boolean };
}

export interface InboxPayload {
  items: InboxRow[];
  counts: Record<InboxKind | "all", number>;
}

/** GET /api/jobs/:id/page. Mirrors src/job-page-view.ts: keep the two in step. */
export interface JobPageView {
  jobId: string;
  title: string;
  state: string;
  stateWord: string;
  tone: string;
  held: boolean;
  facts: {
    repo: string;
    workflow: string;
    since?: string;
    attempt?: { n: number; max: number };
    cost?: string;
    costPartial: boolean;
    pr?: { href: string; number?: number };
    branch?: string;
  };
  askHtml?: string;
  reason?: string;
  launchFix?: { repo: string; field: string };
  actions: Record<"approve" | "reject" | "revise" | "retry" | "release" | "next" | "hold" | "stop" | "remove", boolean>;
  progress?: { groups: ChainGroup[]; outcome?: string };
  decision?: NonNullable<InboxRow["decision"]>;
  failure?: NonNullable<InboxRow["failure"]> & { reason: string };
  now?: { step?: string; liveness: { kind: string; label?: string }; lastActivityAt?: string; note?: string; command?: string };
}
