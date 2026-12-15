import { ArrowRight, Ban, CircleCheck, CircleX, GitBranch, GitMerge, Hourglass, Lock, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Track } from "@/components/job-card";
import { KindChip, unblocksText } from "@/components/kind-chip";
import { doneToday, fixRounds, moreText, needsYouSplit, quietLine } from "@/lib/pipeline-board";
import { ago } from "@/lib/time";
import type { CardView, InboxGlance } from "@/lib/types";
import { cn } from "@/lib/utils";

const CARD = "flex flex-col gap-2.5 rounded-lg border bg-card p-3.5 text-card-foreground shadow-xs";
const LINK_CARD = "transition-colors hover:border-foreground/40";
const META = "text-xs leading-4 text-muted-foreground";
const CHIP = "inline-flex w-fit shrink-0 items-center rounded-sm bg-muted px-2 py-0.5 font-mono text-[11px] font-medium uppercase tracking-wider text-muted-foreground";
const TITLE = "line-clamp-3 text-[15px] font-semibold leading-5";
/** An empty lane: a dashed slot where a card would go, so the lane keeps its shape. */
function EmptySlot({ icon: Icon, text, good }: { icon: typeof Hourglass; text: string; good?: boolean }) {
  return (
    <div className="flex min-h-24 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed px-3 py-4 text-center">
      <Icon className={cn("size-4", good ? "text-pass" : "text-muted-foreground")} aria-hidden="true" />
      <p className={META}>{text}</p>
    </div>
  );
}
const dot = (parts: (string | undefined)[]) => parts.filter(Boolean).join(" · ");

/** The lane's dot and subtitle: one colour per kind of wait, the same ones the job page uses. */
const LANE_DOT: Record<string, string> = { queued: "bg-muted-foreground", running: "bg-live", "needs-you": "bg-human", done: "bg-pass" };

function Lane({ id, label, note, count, aside, children, className }: {
  id: string;
  label: string;
  note: string;
  count: number;
  aside?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section aria-label={label} data-column={id} className={cn("flex min-w-0 grow basis-52 flex-col gap-3", count === 0 && "grow-0 basis-44", className)}>
      <header className="flex flex-col gap-0.5 px-0.5">
        <div className="flex items-center gap-2">
          <span className={cn("size-2 rounded-full", LANE_DOT[id])} aria-hidden="true" />
          <h3 className="text-xs font-semibold uppercase tracking-wider">{label}</h3>
          <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">{count}</span>
          {aside && <span className="ml-auto text-xs">{aside}</span>}
        </div>
        <p className={META}>{note}</p>
      </header>
      {children}
    </section>
  );
}

/** A card's top row: what kind of job on the left, its state on the right. */
function Top({ left, state, tone }: { left: React.ReactNode; state?: React.ReactNode; tone?: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      {left}
      {state && <span className={cn("flex items-center gap-1 text-xs font-medium", tone ?? "text-muted-foreground")}>{state}</span>}
    </div>
  );
}

/** A card's kind chip, with the source issue key beside it when the job came from Jira. */
const Lead = ({ chip, issueKey }: { chip: React.ReactNode; issueKey?: string }) => (
  <span className="flex min-w-0 items-center gap-2">
    {chip}
    {issueKey && <span className="truncate font-mono text-xs text-muted-foreground">{issueKey}</span>}
  </span>
);

const WorkflowChip = ({ card }: { card: CardView }) => <Lead chip={<span className={CHIP}>{card.workflowLabel}</span>} issueKey={card.issueKey} />;

/** A card's last row: the repo, then the small facts. */
function Foot({ repo, parts }: { repo: string; parts: (string | undefined)[] }) {
  return (
    <span className={cn(META, "flex items-center gap-1.5 border-t pt-2.5")}>
      <GitBranch className="size-3 shrink-0" aria-hidden="true" />
      <span className="truncate font-medium text-foreground">{repo}</span>
      {parts.filter(Boolean).map((part) => (
        <span key={part} className="shrink-0 before:mr-1.5 before:content-['·']">{part}</span>
      ))}
    </span>
  );
}

function QueuedCard({ card }: { card: CardView }) {
  const q = card.queued;
  if (!q) return null;
  const waits = q.why.kind === "waits";
  const state = q.held ? "Held" : waits ? "Waiting" : q.why.kind === "plain" ? q.why.text : undefined;
  return (
    <article data-job={card.jobId} className={cn(CARD, waits && "border-dashed")}>
      <Top
        left={<WorkflowChip card={card} />}
        state={state && <>{waits ? <Lock className="size-3" aria-hidden="true" /> : <Hourglass className="size-3" aria-hidden="true" />}{state}</>}
        tone={waits || q.held ? "text-changes" : undefined}
      />
      <a className={cn(TITLE, "hover:underline")} href={`/jobs/${encodeURIComponent(card.jobId)}`}>{card.title}</a>
      {waits && (
        <span className="flex items-center gap-1.5 text-xs text-changes">
          <ArrowRight className="size-3 shrink-0" aria-hidden="true" />
          after {q.why.text}
        </span>
      )}
      {q.why.kind === "retry" && q.why.at && <span className={META}>Retries {new Date(q.why.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>}
      {q.blocked && <span className="text-xs text-human">{q.blocked}</span>}
      <Foot repo={card.repo} parts={[q.position !== undefined ? `#${q.position} in line` : undefined]} />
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
    <a data-job={card.jobId} href={`/jobs/${encodeURIComponent(card.jobId)}`} className={cn(CARD, LINK_CARD)}>
      <Top
        left={<WorkflowChip card={card} />}
        state={<><span className={cn("size-1.5 rounded-full", quiet ? "bg-changes" : "animate-pulse bg-live")} aria-hidden="true" />{quiet ? "quiet" : "live"}</>}
        tone={quiet ? "text-changes" : "text-live"}
      />
      <span className={TITLE}>{card.title}</span>
      <Track card={card} quiet={Boolean(quiet)} />
      {headline && <span className={cn("line-clamp-2 text-xs leading-4", quiet ? "text-changes" : "text-live")}>{headline}</span>}
      <span className={cn(META, "truncate")}>{dot(where)}</span>
      <Foot repo={card.repo} parts={[card.cost]} />
    </a>
  );
}

function NeedsYouCard({ item }: { item: InboxGlance }) {
  return (
    <a data-job={item.jobId} href={`/inbox?job=${encodeURIComponent(item.jobId)}`} className={cn(CARD, LINK_CARD)}>
      <Top left={<Lead chip={<KindChip kind={item.kind} />} issueKey={item.issueKey} />} state={ago(item.since)} />
      <span className={TITLE}>{item.title}</span>
      {unblocksText(item.unblocks) && <span className="text-xs text-human">{unblocksText(item.unblocks)}</span>}
      <Foot repo={item.repo} parts={[]} />
    </a>
  );
}

/** A finished job's outcome, drawn the way the job page does: icon and colour say how it ended. */
const OUTCOME: Record<string, { Icon: typeof Play; tone: string }> = {
  "git-merge": { Icon: GitMerge, tone: "text-pass" },
  "circle-check": { Icon: CircleCheck, tone: "text-pass" },
  "circle-x": { Icon: CircleX, tone: "text-human" },
  ban: { Icon: Ban, tone: "text-muted-foreground" },
};

function DoneCard({ card }: { card: CardView }) {
  const d = card.done;
  if (!d) return null;
  const { Icon, tone } = OUTCOME[d.outcome.glyph] ?? OUTCOME["circle-check"]!;
  return (
    <article data-job={card.jobId} data-state={card.state} className={cn(CARD, "bg-card/50")}>
      <Top left={<WorkflowChip card={card} />} state={<><Icon className="size-3.5" aria-hidden="true" />{d.outcome.label}</>} tone={tone} />
      <a className={cn(TITLE, "hover:underline", card.state !== "done" && "text-muted-foreground")} href={`/jobs/${encodeURIComponent(card.jobId)}`}>
        {card.title}
      </a>
      <Foot repo={card.repo} parts={[d.metrics.cost, fixRounds(d.metrics.fixRounds), card.latestEventAt ? ago(card.latestEventAt) : undefined]} />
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
    { id: "done", label: "Done", n: done.length },
  ];
  return (
    <div className="flex flex-wrap items-start gap-4">
      {lanes.map((l) => slim(l.label, compact, l.n + (l.id === "done" ? olderCount : 0)) ? (
        <section key={l.id} aria-label={l.label} data-column={l.id} className="flex w-12 flex-col items-center gap-2 py-1 text-xs text-muted-foreground [writing-mode:vertical-rl]">
          <span>{l.label}</span>
          <span>0</span>
        </section>
      ) : l.id === "queued" ? (
        <Lane key={l.id} id={l.id} label={l.label} note="Waiting for a slot or another job" count={l.n}>
          {queued.map((c) => <QueuedCard key={c.jobId} card={c} />)}
          {l.n === 0 && <EmptySlot icon={Hourglass} text="Nothing queued" />}
        </Lane>
      ) : l.id === "running" ? (
        <Lane key={l.id} id={l.id} label={l.label} note="Agents working now" count={l.n}>
          {running.map((c) => <RunningCard key={c.jobId} card={c} />)}
          {l.n === 0 && <EmptySlot icon={Play} text="Nothing running" />}
        </Lane>
      ) : l.id === "needs-you" ? (
        <Lane key={l.id} id={l.id} label={l.label} note="Waiting on a call from you" count={l.n} aside={<a className="text-live hover:underline" href="/inbox">Open Inbox</a>}>
          {shown.map((i) => <NeedsYouCard key={i.jobId} item={i} />)}
          {more > 0 && <p className={cn(META, "px-1")}>{moreText(more)}</p>}
          {l.n === 0 && <EmptySlot icon={CircleCheck} good text="All clear, nothing needs you" />}
        </Lane>
      ) : (
        <Lane key={l.id} id={l.id} label={l.label} note={doneAll ? "Everything finished" : "Finished today"} count={l.n} className={cn("basis-72", l.n > 0 ? "grow-[3]" : "grow-0")}>
          <div className="grid gap-2.5 [grid-template-columns:repeat(auto-fill,minmax(15rem,1fr))]">
            {done.map((c) => <DoneCard key={c.jobId} card={c} />)}
          </div>
          {l.n === 0 && <EmptySlot icon={GitMerge} text="Nothing finished today" />}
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
