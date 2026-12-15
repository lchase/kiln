import type { ReactNode } from "react";
import {
  Ban,
  CircleCheck,
  CircleX,
  Clock,
  Coins,
  ExternalLink,
  FileDiff,
  Files,
  GitBranch,
  GitMerge,
  GitPullRequest,
  ListChecks,
  Lock,
  TriangleAlert,
  Wrench,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CardView } from "@/lib/types";
import { cn } from "@/lib/utils";

// Spelled out so Tailwind sees every class.
export const REPO_TEXT = ["", "text-repo-1", "text-repo-2", "text-repo-3", "text-repo-4", "text-repo-5", "text-repo-6"];
const SEG = { done: "bg-pass", failed: "bg-destructive", current: "bg-live animate-pulse", upcoming: "bg-border" } as const;
export const OUTCOME_ICON = { "circle-x": CircleX, ban: Ban, "git-merge": GitMerge, "circle-check": CircleCheck } as const;
const TIME = { hour: "numeric", minute: "2-digit" } as const;

export const clock = (iso: string) => new Date(iso).toLocaleTimeString([], TIME);

export function Track({ card, quiet }: { card: CardView; quiet?: boolean }) {
  if (!card.track) return null;
  return (
    <div className="flex gap-0.5" role="img" aria-label={card.track.label}>
      {card.track.segs.map((seg, index) => (
        <span key={index} title={seg.label} className={cn("h-1 flex-1 rounded-full", quiet && seg.cls === "current" ? "bg-changes" : SEG[seg.cls])} />
      ))}
    </div>
  );
}

/** Queue position, what the job waits for, and Held. Shared by the card and the List row. */
export function QueuedWhy({ q }: { q: NonNullable<CardView["queued"]> }) {
  return (
    <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      {q.position !== undefined && (
        <span className="rounded bg-muted px-1.5 font-mono">
          <span className="sr-only">Position </span>
          {q.position}
        </span>
      )}
      {q.why.kind === "waits" && (
        <span className="flex items-center gap-1">
          <Lock className="size-3" aria-hidden="true" />
          Waits for {q.why.text}
        </span>
      )}
      {q.why.kind === "retry" && q.why.at && <span>Retries {clock(q.why.at)}</span>}
      {q.why.kind === "plain" && <span>{q.why.text}</span>}
      {q.held && <span className="rounded border px-1.5">Held</span>}
    </p>
  );
}

/** The live step, how long it has run, and the liveness words. Shared by the card and the List row. */
export function RunningLine({ r }: { r: NonNullable<CardView["running"]> }) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-xs">
      {r.step ? (
        <>
          <span className="size-2 animate-pulse rounded-full bg-live" aria-hidden="true" />
          <span className="font-medium">{r.step.label}</span>
          <span className="text-muted-foreground">{r.step.meta}</span>
        </>
      ) : (
        <span className="text-muted-foreground">
          {r.fallback?.retryAt ? `Retrying ${clock(r.fallback.retryAt)}` : r.fallback?.text}
        </span>
      )}
      {r.liveness.label && (
        <span className={cn(r.liveness.kind === "stalled" ? "text-destructive" : "text-muted-foreground")}>
          {r.liveness.label}
        </span>
      )}
    </p>
  );
}

/** The repo with its branch icon, in the repo's own colour. The Board and the Table draw it the same way. */
export function RepoTag({ repo, tone }: { repo: string; tone: number }) {
  return (
    <span className={cn("flex min-w-0 items-center gap-1 text-xs", REPO_TEXT[tone])}>
      <GitBranch className="size-3 shrink-0" aria-hidden="true" />
      <span className="truncate font-medium">{repo}</span>
    </span>
  );
}

/** The source issue key (Jira jobs), so a card can be matched to its ticket. */
export function IssueChip({ issueKey }: { issueKey?: string }) {
  return issueKey ? (
    <span className="shrink-0 rounded border px-1.5 font-mono text-xs text-muted-foreground">{issueKey}</span>
  ) : null;
}

function Foot({ card }: { card: CardView }) {
  return (
    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
      <span className={cn("flex min-w-0 items-center gap-1", REPO_TEXT[card.repoTone])}>
        <GitBranch className="size-3 shrink-0" aria-hidden="true" />
        <span className="truncate">{card.repo}</span>
      </span>
      <span>{card.workflowLabel}</span>
    </div>
  );
}

function Shell({ card, children }: { card: CardView; children: ReactNode }) {
  return (
    <article
      id={`job-${card.jobId}`}
      data-job={card.jobId}
      data-state={card.state}
      className="flex flex-col gap-2 rounded-lg border bg-card p-3 text-sm"
    >
      <IssueChip issueKey={card.issueKey} />
      <a className="line-clamp-2 font-medium hover:underline" href={`/jobs/${encodeURIComponent(card.jobId)}`}>
        {card.title}
      </a>
      {children}
      <Foot card={card} />
    </article>
  );
}

function Cost({ card }: { card: CardView }) {
  return card.cost ? (
    <span className="text-xs text-muted-foreground">
      <span className="sr-only">Cost </span>
      {card.cost}
    </span>
  ) : null;
}

export function Fix({ card }: { card: CardView }) {
  if (!card.launchFix) return null;
  const href = `/settings/repos?${new URLSearchParams({ repo: card.launchFix.repo, field: card.launchFix.field })}`;
  return (
    <a className="text-xs underline" href={href}>
      Edit {card.launchFix.repo} in Settings
    </a>
  );
}

export function JobCard({ card, onRetry, retrying }: { card: CardView; onRetry: (id: string) => void; retrying: boolean }) {
  switch (card.column) {
    case "queued": {
      const q = card.queued;
      if (!q) return null;
      return (
        <Shell card={card}>
          <QueuedWhy q={q} />
          {q.blocked && <p className="text-xs text-human">{q.blocked}</p>}
          <Fix card={card} />
        </Shell>
      );
    }
    case "running": {
      const r = card.running;
      if (!r) return null;
      return (
        <Shell card={card}>
          <Track card={card} />
          <RunningLine r={r} />
          {r.note && <p className="line-clamp-2 text-xs text-muted-foreground">{r.note}</p>}
        </Shell>
      );
    }
    case "needs-you": {
      const n = card.needsYou;
      if (!n) return null;
      const Icon = n.pr ? GitPullRequest : ListChecks;
      return (
        <Shell card={card}>
          <Track card={card} />
          <p className="flex items-start gap-1.5 text-xs">
            <Icon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
            <span>{n.sentence}</span>
          </p>
          <div className="flex items-center justify-between">
            <Cost card={card} />
            <Button asChild size="sm" variant="outline" className="ml-auto">
              <a href={n.action.href} {...(n.action.external ? { target: "_blank", rel: "noopener" } : {})}>
                {n.action.label}
                {n.action.external && <ExternalLink aria-hidden="true" />}
              </a>
            </Button>
          </div>
        </Shell>
      );
    }
    case "needs-hand": {
      const h = card.hand;
      if (!h) return null;
      return (
        <Shell card={card}>
          <Track card={card} />
          <p className="flex items-start gap-1.5 text-xs">
            <TriangleAlert className="mt-0.5 size-3 shrink-0 text-human" aria-hidden="true" />
            <span>{h.reason}</span>
          </p>
          <Fix card={card} />
          <div className="flex items-center justify-between gap-2">
            <Cost card={card} />
            <span className="ml-auto flex gap-2">
              {h.retry && (
                <Button size="sm" variant="outline" disabled={retrying} onClick={() => onRetry(card.jobId)}>
                  {retrying ? "Retrying…" : "Retry"}
                </Button>
              )}
              {h.review && (
                <Button asChild size="sm" variant="outline">
                  <a href={`/jobs/${encodeURIComponent(card.jobId)}`}>Review</a>
                </Button>
              )}
            </span>
          </div>
        </Shell>
      );
    }
    case "done": {
      const d = card.done;
      if (!d) return null;
      const Icon = OUTCOME_ICON[d.outcome.glyph as keyof typeof OUTCOME_ICON] ?? CircleCheck;
      const m = d.metrics;
      return (
        <article
          id={`job-${card.jobId}`}
          data-job={card.jobId}
          data-state={card.state}
          className="flex flex-col gap-1.5 rounded-lg border bg-card p-3 text-sm"
        >
          <span className="flex items-center gap-2">
            <IssueChip issueKey={card.issueKey} />
            <a className="line-clamp-1 font-medium hover:underline" href={`/jobs/${encodeURIComponent(card.jobId)}`}>
              {card.title}
            </a>
          </span>
          <p className="flex items-center justify-between gap-2 text-xs">
            <span className={cn("flex items-center gap-1", card.state === "done" ? "text-pass" : "text-muted-foreground")}>
              <Icon className="size-3" aria-hidden="true" />
              {d.outcome.label}
            </span>
            <span className="flex items-center gap-2 text-muted-foreground">
              <span className={cn("flex items-center gap-1", REPO_TEXT[card.repoTone])}>
                <GitBranch className="size-3" aria-hidden="true" />
                {card.repo}
              </span>
              {card.workflowLabel}
            </span>
          </p>
          <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
            {m.cost && (
              <span className="flex items-center gap-1" title="Cost">
                <Coins className="size-3" aria-hidden="true" />
                {m.cost}
              </span>
            )}
            {m.runTime && (
              <span className="flex items-center gap-1" title="Run time">
                <Clock className="size-3" aria-hidden="true" />
                {m.runTime}
              </span>
            )}
            {m.added !== undefined && (
              <span className="flex items-center gap-1" title="Lines added and removed">
                <FileDiff className="size-3" aria-hidden="true" />
                <span className="text-pass">+{m.added}</span> <span className="text-destructive">-{m.removed}</span>
              </span>
            )}
            {m.files !== undefined && (
              <span className="flex items-center gap-1" title="Files changed">
                <Files className="size-3" aria-hidden="true" />
                {m.files}
              </span>
            )}
            {m.fixRounds !== undefined && (
              <span className="flex items-center gap-1" title="Fix rounds">
                <Wrench className="size-3" aria-hidden="true" />
                {m.fixRounds}
              </span>
            )}
          </p>
        </article>
      );
    }
  }
}

