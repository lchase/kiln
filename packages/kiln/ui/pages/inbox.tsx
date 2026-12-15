import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Rendered } from "@/components/rendered";
import { useJobAction } from "@/components/gate-actions";
import { KINDS, KindChip, unblocksText } from "@/components/kind-chip";
import { KeyHint } from "@/components/key-hint";
import { inboxKey, type Armed } from "@/lib/inbox-keys";
import { usePoll } from "@/hooks/use-poll";
import type { InboxKind, InboxPayload, InboxRow } from "@/lib/types";
import { ago } from "@/lib/time";
import { cn } from "@/lib/utils";

const params = () => new URLSearchParams(location.search);

/** True when a key press belongs to a field or a modified shortcut, so the page keys stay out of its way. */
const typing = (event: KeyboardEvent) => {
  const target = event.target as HTMLElement | null;
  return event.metaKey || event.ctrlKey || event.altKey || !!target?.matches("input, textarea, select") || !!target?.isContentEditable;
};

/** One review thread Kiln left for you: what it was asked and why it stopped, then Fix, Won't fix and Later. */
function AskCard({ ask, busy, send }: { ask: NonNullable<InboxRow["asks"]>[number]; busy: boolean; send: (action: "fix" | "decline" | "later", note: string) => void }) {
  const [note, setNote] = useState("");
  return (
    <section aria-label="Review thread waiting on you" className="flex flex-col gap-2.5 rounded-md border p-4">
      {ask.where && <p className="break-all font-mono text-xs text-muted-foreground">{ask.where}</p>}
      <p className="break-words text-sm">{ask.reason}</p>
      <Textarea
        rows={2}
        value={note}
        onChange={(event) => setNote(event.target.value)}
        maxLength={2000}
        aria-label="Note for the thread"
        placeholder="Optional note. It is posted in the thread."
        className="bg-background text-foreground"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={busy} onClick={() => send("fix", note.trim())}>Fix</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => send("decline", note.trim())}>Won&apos;t fix</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => send("later", note.trim())}>Later</Button>
        {ask.url && (
          <a href={ask.url} target="_blank" rel="noopener" className="ml-auto text-xs text-muted-foreground underline underline-offset-2">Open on GitHub</a>
        )}
      </div>
    </section>
  );
}

/** The open item: what to do and why, what to check, then the buttons. The ask and failure detail sit folded below. */
function Detail({ row, done }: { row: InboxRow; done: () => void }) {
  const [note, setNote] = useState("");
  const { busy, error, run } = useJobAction(row.jobId, () => {
    setNote("");
    done();
  });
  const { decision, failure, pr } = row;
  const [armed, setArmed] = useState<Armed>();
  const noteBox = useRef<HTMLTextAreaElement>(null);
  const offers = { primary: decision?.approve ? ("approve" as const) : failure?.retry ? ("retry" as const) : undefined, revise: !!decision?.revise, reject: !!decision?.reject };
  const offersRef = useRef({ offers, armed, busy, run });
  offersRef.current = { offers, armed, busy, run };
  // a, r, v, o and Enter/Esc act on the open item. The ref keeps one listener while the item changes.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (typing(event) || (event.key === "Enter" && target?.matches("button, a"))) return;
      const now = offersRef.current;
      const result = inboxKey(event.key, now.offers, now.armed);
      if (!result || now.busy) return;
      event.preventDefault();
      setArmed(result.armed);
      if (result.run) void now.run(result.run);
      if (result.focusNote) noteBox.current?.focus();
      if (result.open) location.assign(`/jobs/${encodeURIComponent(row.jobId)}`);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [row.jobId]);
  const folded = decision?.html ? { title: "The ask and the deliverable", html: decision.html } : failure ? { title: "What went wrong", html: failure.detailHtml } : undefined;
  return (
    <article aria-label={row.title} className="flex min-w-0 flex-col gap-5 rounded-lg border bg-card p-6 text-card-foreground">
      <header className="flex flex-col gap-1.5">
        <KindChip kind={row.kind} className="self-start" />
        <h2 className="break-words text-[22px] font-medium leading-7 tracking-tight">{row.title}</h2>
        <p className="break-words text-sm text-muted-foreground">{row.meta}</p>
      </header>

      {row.recommendation && (
        <div className="flex items-start gap-3 rounded-md bg-muted px-4 py-3.5">
          <Sparkles className="mt-0.5 size-[18px] shrink-0 text-live" aria-hidden />
          <div className="flex min-w-0 flex-col gap-0.5">
            <strong className="text-sm font-medium">Recommended: {row.recommendation.verdict}</strong>
            <span className="break-words text-sm text-muted-foreground">{row.recommendation.why}</span>
          </div>
        </div>
      )}

      {row.facts.length > 0 && (
        <dl className="grid gap-3 sm:grid-cols-2">
          {row.facts.map((fact) => (
            <div key={fact.label} className="flex min-w-0 flex-col gap-1 rounded-md border px-3.5 py-3">
              <dt className="text-xs text-muted-foreground">{fact.label}</dt>
              <dd className="break-words text-sm">{fact.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {decision?.escalated && (
        <div role="note" className="flex flex-col gap-1 rounded-md border border-human/60 bg-human/10 px-4 py-3.5 text-sm">
          <strong className="font-medium">The agent could not finish and handed the call to you.</strong>
          <span className="text-muted-foreground">
            Read what it found below. Approve lets the run go on as it stands, Revise sends your note back to it, Reject stops the job.
          </span>
        </div>
      )}

      {folded && (
        <details className="rounded-md border" open={!!decision?.escalated}>
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium">{decision?.escalated ? "What the agent found and the options" : folded.title}</summary>
          <div className="flex flex-col gap-2 border-t p-4">
            {failure && <p className="break-words text-sm">{row.reason}</p>}
            <Rendered html={folded.html} />
          </div>
        </details>
      )}

      {decision?.revise && (
        <label className="flex flex-col gap-1.5 text-sm text-muted-foreground">
          Note for a revise (required to revise). Enter sends it, Shift+Enter adds a line.
          <Textarea
            rows={2}
            ref={noteBox}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") event.currentTarget.blur();
              if (event.key === "Enter" && !event.shiftKey && note.trim() && !busy) {
                event.preventDefault();
                void run("revise", { note: note.trim() });
              }
            }}
            maxLength={8000}
            placeholder="e.g. keep the old export endpoint until clients move"
            className="bg-background text-foreground"
          />
        </label>
      )}

      {row.asks?.map((ask) => (
        <AskCard key={ask.threadId} ask={ask} busy={busy} send={(action, text) => void run("thread", { threadId: ask.threadId, action, note: text })} />
      ))}
      <div className="flex flex-wrap items-center gap-2.5">
        {decision?.approve && (
          <Button disabled={busy} onClick={() => void run("approve")}>
            {armed === "approve" ? "Confirm approve" : "Approve"} <KeyHint>A</KeyHint>
          </Button>
        )}
        {failure?.retry && (
          <Button disabled={busy} onClick={() => void run("retry")}>
            {armed === "retry" ? "Confirm retry" : "Retry"} <KeyHint>A</KeyHint>
          </Button>
        )}
        {!decision && !failure && pr && (
          <Button asChild>
            <a href={pr.href} target="_blank" rel="noopener">Open the pull request{pr.number !== undefined ? ` #${pr.number}` : ""}</a>
          </Button>
        )}
        {decision?.revise && (
          <Button variant="outline" disabled={busy || !note.trim()} onClick={() => void run("revise", { note: note.trim() })}>
            Revise <KeyHint>V</KeyHint>
          </Button>
        )}
        {decision?.reject && (
          <Button variant="outline" disabled={busy} onClick={() => void run("reject")}>
            {armed === "reject" ? "Confirm reject" : "Reject"} <KeyHint>R</KeyHint>
          </Button>
        )}
        <Button asChild variant="outline" className="ml-auto">
          <a href={`/jobs/${encodeURIComponent(row.jobId)}`}>Open job <KeyHint>O</KeyHint></a>
        </Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </article>
  );
}

/** The Inbox: everything waiting on a person, most blocking first, with the open item beside it. */
export function InboxPage() {
  const { data, failed, refresh } = usePoll<InboxPayload>("/api/inbox");
  const [kind, setKind] = useState<InboxKind | "">(() => (KINDS.find((k) => k.id === params().get("kind"))?.id ?? ""));
  const [jobId, setJobId] = useState(() => params().get("job") ?? "");
  const shown = useMemo(() => (data?.items ?? []).filter((item) => !kind || item.kind === kind), [data, kind]);
  const open = shown.find((item) => item.jobId === jobId) ?? shown[0];

  const go = useCallback((nextKind: InboxKind | "", nextJob: string) => {
    setKind(nextKind);
    setJobId(nextJob);
    const query = new URLSearchParams();
    if (nextKind) query.set("kind", nextKind);
    if (nextJob) query.set("job", nextJob);
    history.replaceState(null, "", query.size ? `/inbox?${query}` : "/inbox");
  }, []);

  // j and k step through the list, like on the old page.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (typing(event)) return;
      if (event.key !== "j" && event.key !== "k") return;
      const at = open ? shown.indexOf(open) : -1;
      const next = shown[Math.min(shown.length - 1, Math.max(0, at + (event.key === "j" ? 1 : -1)))];
      if (next) go(kind, next.jobId);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shown, open, kind, go]);

  const total = data?.counts.all;
  return (
    <div className="flex flex-col gap-5 p-6 lg:px-8 lg:py-7">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div>
        <h1 className="text-[28px] font-medium leading-9 tracking-tight">Inbox</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {total === undefined
            ? "What is waiting on you."
            : total === 0
              ? "Nothing is waiting on you."
              : `${total} ${total === 1 ? "thing waits" : "things wait"} on you. Sorted by how much work each one unblocks.`}
        </p>
        </div>
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <KeyHint>J</KeyHint><KeyHint>K</KeyHint> move <KeyHint>A</KeyHint> approve <KeyHint>V</KeyHint> revise <KeyHint>R</KeyHint> reject <KeyHint>O</KeyHint> open
        </p>
      </header>
      {failed && !data && <p role="alert" className="text-sm text-destructive">Could not load the Inbox.</p>}
      <nav aria-label="Filter by kind" className="flex flex-wrap gap-2">
        {[{ id: "" as const, label: "All" }, ...KINDS].map((k) => (
          <Button
            key={k.id || "all"}
            variant="outline"
            aria-current={kind === k.id ? "page" : undefined}
            onClick={() => go(k.id, "")}
            className={cn("h-9 rounded-md px-3.5", kind === k.id && "border-foreground bg-foreground text-background hover:bg-foreground/90 hover:text-background dark:bg-foreground dark:hover:bg-foreground/90")}
          >
            {k.label}
            <span className="font-bold tabular-nums">{data?.counts[k.id || "all"] ?? 0}</span>
          </Button>
        ))}
      </nav>
      {data && shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">{kind ? "Nothing of this kind is waiting on you." : "Nothing is waiting on you."}</p>
      ) : (
        <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(20rem,28rem)_minmax(0,1fr)]">
          <ol aria-label="Waiting on you" className="flex min-w-0 flex-col gap-2">
            {shown.map((item) => (
              <li key={item.jobId}>
                <a
                  href={`/inbox?${new URLSearchParams({ ...(kind ? { kind } : {}), job: item.jobId })}`}
                  aria-current={item === open ? "true" : undefined}
                  onClick={(event) => {
                    event.preventDefault();
                    go(kind, item.jobId);
                  }}
                  className={cn(
                    "flex min-w-0 flex-col gap-1.5 rounded-lg border bg-card px-4 py-3.5 no-underline transition-colors hover:bg-accent",
                    item === open && "border-human bg-accent",
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <KindChip kind={item.kind} />
                    <span className="text-xs text-muted-foreground">{ago(item.since)}</span>
                  </span>
                  <span className="min-w-0 break-words text-[15px] font-medium leading-5">{item.title}</span>
                  <span className="break-words text-[13px] leading-[18px] text-muted-foreground">{item.recommendation?.why ?? item.reason}</span>
                  <span className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                    <span className="text-foreground">{item.repo}</span>
                    {item.unblocks > 0 && <span>{unblocksText(item.unblocks)}</span>}
                  </span>
                </a>
              </li>
            ))}
          </ol>
          <section aria-label="Detail" className="min-w-0">{open && <Detail key={open.jobId} row={open} done={refresh} />}</section>
        </div>
      )}
    </div>
  );
}
