import { CircleCheck, Eye, ExternalLink, Hourglass, Play, TriangleAlert } from "lucide-react";
import { Fix, IssueChip, OUTCOME_ICON, QueuedWhy, REPO_TEXT, RunningLine } from "@/components/job-card";
import { PhaseChain } from "@/components/phase-chain";
import { Button } from "@/components/ui/button";
import type { CardView } from "@/lib/types";
import { cn } from "@/lib/utils";

function Title({ card, className }: { card: CardView; className?: string }) {
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <IssueChip issueKey={card.issueKey} />
      <a className={cn("min-w-0 break-words font-medium hover:underline", className)} href={`/jobs/${encodeURIComponent(card.jobId)}`}>
        {card.title}
      </a>
    </span>
  );
}

function Cost({ card }: { card: CardView }) {
  return <span className="w-14 shrink-0 text-right text-xs text-muted-foreground">{card.cost && (<><span className="sr-only">Cost </span>{card.cost}</>)}</span>;
}

function Row({ card, icon, children, action }: { card: CardView; icon: React.ReactNode; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <article id={`job-${card.jobId}`} data-job={card.jobId} data-state={card.state} className="flex items-start gap-3 px-3 py-2.5 text-sm">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-baseline gap-x-3">
          <Title card={card} />
          <span className={cn("text-xs", REPO_TEXT[card.repoTone])}>{card.repo}</span>
          <span className="text-xs text-muted-foreground">{card.workflowLabel}</span>
        </span>
        {children}
      </div>
      <Cost card={card} />
      <span className="flex min-w-16 shrink-0 justify-end gap-2">{action}</span>
    </article>
  );
}

/** One row of the List view. The lane (column) decides what the row says and which action it offers. */
export function JobRow({
  card,
  onRetry,
  retrying,
  onQueue,
}: {
  card: CardView;
  onRetry?: (id: string) => void;
  retrying?: boolean;
  /** Run next, Hold and Release on a queued row. Without it the row has no queue buttons. */
  onQueue?: (id: string, action: "next" | "hold" | "release") => void;
}) {
  switch (card.column) {
    case "queued":
      return card.queued ? (
        <Row
          card={card}
          icon={<Hourglass className="size-4 text-muted-foreground" aria-hidden="true" />}
          action={
            onQueue && card.queued.position !== undefined ? (
              card.queued.held ? (
                <Button size="sm" variant="outline" onClick={() => onQueue(card.jobId, "release")}>Release</Button>
              ) : (
                <>
                  <Button size="sm" variant="outline" onClick={() => onQueue(card.jobId, "next")}>Run next</Button>
                  <Button size="sm" variant="outline" onClick={() => onQueue(card.jobId, "hold")}>Hold</Button>
                </>
              )
            ) : undefined
          }
        >
          <QueuedWhy q={card.queued} />
          {card.queued.blocked && <p className="text-xs text-human">{card.queued.blocked}</p>}
          <Fix card={card} />
        </Row>
      ) : null;
    case "running":
      return card.running ? (
        <Row card={card} icon={<Play className="size-4 text-live" aria-hidden="true" />}>
          <RunningLine r={card.running} />
          {card.running.note && <p className="line-clamp-2 text-xs text-muted-foreground">{card.running.note}</p>}
          {card.chain && <PhaseChain groups={card.chain} />}
        </Row>
      ) : null;
    case "needs-hand": {
      const h = card.hand;
      if (!h) return null;
      return (
        <Row
          card={card}
          icon={<TriangleAlert className="size-4 text-human" aria-hidden="true" />}
          action={
            <>
              {h.retry && onRetry && (
                <Button size="sm" variant="outline" disabled={retrying} onClick={() => onRetry(card.jobId)}>
                  {retrying ? "Retrying…" : "Retry"}
                </Button>
              )}
              {h.review && (
                <Button asChild size="sm" variant="outline">
                  <a href={`/jobs/${encodeURIComponent(card.jobId)}`}>Review</a>
                </Button>
              )}
            </>
          }
        >
          <p className="break-words text-xs text-human">{h.reason}</p>
          <Fix card={card} />
          {card.chain && <PhaseChain groups={card.chain} />}
        </Row>
      );
    }
    case "done": {
      const d = card.done;
      if (!d) return null;
      const Icon = OUTCOME_ICON[d.outcome.glyph as keyof typeof OUTCOME_ICON] ?? CircleCheck;
      return (
        <Row card={card} icon={<Icon className={cn("size-4", card.state === "done" ? "text-pass" : "text-muted-foreground")} aria-hidden="true" />}>
          <p className="text-xs text-muted-foreground">
            <span className={cn(card.state === "done" && "text-pass")}>{d.outcome.label}</span>
            {d.metrics.runTime && `, ${d.metrics.runTime}`}
          </p>
        </Row>
      );
    }
    default:
      return null;
  }
}

/** A job waiting on a decision: a highlighted band with the reason, the steps, and a Review button. */
export function AskBand({ card }: { card: CardView }) {
  const n = card.needsYou;
  if (!n) return null;
  return (
    <section
      id={`job-${card.jobId}`}
      data-job={card.jobId}
      data-state={card.state}
      aria-label={`Needs you: ${card.title}`}
      className="flex items-start gap-4 rounded-lg border border-human/50 bg-human/10 p-4"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <p className="flex items-center gap-1.5 text-xs font-medium text-human">
          <Eye className="size-3.5" aria-hidden="true" />
          Needs you
        </p>
        <h3 className="break-words font-semibold">
          <a className="hover:underline" href={`/jobs/${encodeURIComponent(card.jobId)}`}>
            {card.title}
          </a>
        </h3>
        <p className="break-words text-sm">
          {n.sentence}
          {card.cost ? `. ${card.cost} so far` : ""}.
        </p>
        {card.chain && <PhaseChain groups={card.chain} />}
      </div>
      <Button asChild>
        <a href={n.action.href} {...(n.action.external ? { target: "_blank", rel: "noopener" } : {})}>
          {n.action.label}
          {n.action.external && <ExternalLink aria-hidden="true" />}
        </a>
      </Button>
    </section>
  );
}
