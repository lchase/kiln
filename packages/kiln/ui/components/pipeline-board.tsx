import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Track } from "@/components/job-card";
import { KindChip, unblocksText } from "@/components/kind-chip";
import { doneToday, fixRounds, moreText, needsYouSplit, quietLine } from "@/lib/pipeline-board";
import { ago } from "@/lib/time";
import type { CardView, InboxGlance } from "@/lib/types";
import { cn } from "@/lib/utils";

const CARD = "flex flex-col gap-2 rounded-lg border bg-card px-3.5 py-3 text-card-foreground";
const META = "text-xs leading-4 text-muted-foreground";
const CHIP = "inline-flex w-fit items-center rounded-sm bg-muted px-2 py-0.5 font-mono text-[11px] font-medium uppercase tracking-wider";
const dot = (parts: (string | undefined)[]) => parts.filter(Boolean).join(" · ");

function Lane({ id, label, count, accent, aside, children, className }: {
  id: string;
  label: string;
  count: number;
  accent?: boolean;
  aside?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section aria-label={label} data-column={id} className={cn("flex min-w-0 grow basis-52 flex-col gap-2.5", className)}>
      <header className="flex items-center justify-between border-b px-1 pb-1.5 text-[13px] text-muted-foreground">
        <h3 className={cn(accent && "text-human")}>{label}</h3>
        <span className="flex items-center gap-2 tabular-nums">
          {count}
          {aside}
        </span>
      </header>
      {children}
    </section>
  );
}

function QueuedCard({ card }: { card: CardView }) {
  const q = card.queued;
  if (!q) return null;
  const waits = q.why.kind === "waits";
  const chip = q.held ? "Held" : waits ? "Waits for 1" : q.why.kind === "plain" ? q.why.text : undefined;
  return (
    <article data-job={card.jobId} className={cn(CARD, waits && "border-dashed")}>
      {chip && <span className={cn(CHIP, "text-muted-foreground", waits && "text-changes")}>{chip}</span>}
      <a className="line-clamp-2 text-sm font-medium leading-[19px] hover:underline" href={`/jobs/${encodeURIComponent(card.jobId)}`}>{card.title}</a>
      <span className={META}>{dot([card.repo, card.workflowLabel])}</span>
      {waits && (
        <span className="flex items-center gap-1.5 text-xs text-foreground">
          <ArrowRight className="size-3 shrink-0 text-changes" aria-hidden="true" />
          after {q.why.text}
        </span>
      )}
      {q.why.kind === "retry" && q.why.at && <span className={META}>Retries {new Date(q.why.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>}
      {q.blocked && <span className="text-xs text-human">{q.blocked}</span>}
    </article>
  );
}

function RunningCard({ card }: { card: CardView }) {
  const r = card.running;
  if (!r) return null;
  const quiet = quietLine(r);
  const headline = quiet || r.note;
  const where = r.step ? [r.step.label, `step ${r.step.index} of ${r.step.total}`, r.step.elapsed] : [r.fallback?.text];
  return (
    <a data-job={card.jobId} href={`/jobs/${encodeURIComponent(card.jobId)}`} className={cn(CARD, "hover:border-foreground/40")}>
      <Track card={card} quiet={Boolean(quiet)} />
      <span className="line-clamp-2 text-sm font-medium leading-[19px]">{card.title}</span>
      {headline && <span className={cn("line-clamp-2 text-xs leading-4", quiet ? "text-changes" : "text-foreground")}>{headline}</span>}
      <span className={META}>{dot([card.repo, ...where, card.cost])}</span>
    </a>
  );
}

function NeedsYouCard({ item }: { item: InboxGlance }) {
  return (
    <a data-job={item.jobId} href={`/inbox?job=${encodeURIComponent(item.jobId)}`} className={cn(CARD, "hover:border-foreground/40")}>
      <KindChip kind={item.kind} />
      <span className="line-clamp-2 text-sm font-medium leading-[19px]">{item.title}</span>
      <span className={META}>{dot([item.repo, unblocksText(item.unblocks), ago(item.since)])}</span>
    </a>
  );
}

function DoneCard({ card }: { card: CardView }) {
  const d = card.done;
  if (!d) return null;
  const sad = card.state !== "done";
  return (
    <article data-job={card.jobId} data-state={card.state} className={cn(CARD, "bg-transparent")}>
      <a className={cn("line-clamp-2 text-sm leading-[19px] hover:underline", sad && "text-muted-foreground")} href={`/jobs/${encodeURIComponent(card.jobId)}`}>
        {dot([d.outcome.label, card.title])}
      </a>
      <span className={META}>{dot([card.repo, d.metrics.cost, fixRounds(d.metrics.fixRounds)])}</span>
    </article>
  );
}

const slim = (label: string, compact: boolean, count: number) => compact && count === 0 && label;

/** The Board: Queued, Running, Needs you (the Inbox's top rows), Done today. Empty lanes collapse when `compact`. */
export function PipelineBoard({ cards, inbox, compact, olderCount, doneAll, onToggleDone }: {
  cards: CardView[];
  inbox: InboxGlance[];
  compact: boolean;
  olderCount: number;
  doneAll: boolean;
  onToggleDone: () => void;
}) {
  const col = (id: string) => cards.filter((c) => c.column === id);
  const queued = col("queued");
  const running = col("running");
  const { shown, more } = needsYouSplit(inbox);
  const done = doneAll ? cards.filter((c) => c.column === "done") : doneToday(cards);
  const lanes = [
    { id: "queued", label: "Queued", n: queued.length },
    { id: "running", label: "Running", n: running.length },
    { id: "needs-you", label: "Needs you", n: inbox.length },
    { id: "done", label: doneAll ? "Done" : "Done today", n: done.length },
  ];
  return (
    <div className="flex flex-wrap items-start gap-4">
      {lanes.map((l) => slim(l.label, compact, l.n) ? (
        <section key={l.id} aria-label={l.label} data-column={l.id} className="flex w-12 flex-col items-center gap-2 py-1 text-xs text-muted-foreground [writing-mode:vertical-rl]">
          <span>{l.label}</span>
          <span>0</span>
        </section>
      ) : l.id === "queued" ? (
        <Lane key={l.id} id={l.id} label={l.label} count={l.n}>
          {queued.map((c) => <QueuedCard key={c.jobId} card={c} />)}
          {l.n === 0 && <p className={META}>Nothing queued.</p>}
        </Lane>
      ) : l.id === "running" ? (
        <Lane key={l.id} id={l.id} label={l.label} count={l.n}>
          {running.map((c) => <RunningCard key={c.jobId} card={c} />)}
          {l.n === 0 && <p className={META}>Nothing running.</p>}
        </Lane>
      ) : l.id === "needs-you" ? (
        <Lane key={l.id} id={l.id} label={l.label} count={l.n} accent aside={<a className="text-live hover:underline" href="/inbox">Open Inbox</a>}>
          {shown.map((i) => <NeedsYouCard key={i.jobId} item={i} />)}
          {more > 0 && <p className={cn(META, "px-1")}>{moreText(more)}</p>}
          {l.n === 0 && <p className={META}>Nothing needs you.</p>}
        </Lane>
      ) : (
        <Lane key={l.id} id={l.id} label={l.label} count={l.n} className="basis-44 grow-[0.8]">
          {done.map((c) => <DoneCard key={c.jobId} card={c} />)}
          {l.n === 0 && <p className={META}>Nothing finished today.</p>}
          {(olderCount > 0 || doneAll) && (
            <button type="button" aria-pressed={doneAll} onClick={onToggleDone} className="self-start px-1 text-xs text-muted-foreground hover:text-foreground hover:underline">
              {doneAll ? "Show today only" : `Show ${olderCount} older`}
            </button>
          )}
        </Lane>
      ))}
    </div>
  );
}

/** One Inbox row in the Table: a highlighted band with the kind, the title and a way in. */
export function NeedsYouBand({ item }: { item: InboxGlance }) {
  return (
    <section
      data-job={item.jobId}
      aria-label={`Needs you: ${item.title}`}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-human/50 bg-human/10 px-4 py-3"
    >
      <KindChip kind={item.kind} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h3 className="break-words text-sm font-semibold">{item.title}</h3>
        <span className={META}>{dot([item.repo, unblocksText(item.unblocks), ago(item.since)])}</span>
      </div>
      <Button asChild variant="outline">
        <a href={`/inbox?job=${encodeURIComponent(item.jobId)}`}>Open in Inbox</a>
      </Button>
    </section>
  );
}
