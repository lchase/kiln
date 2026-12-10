import { useCallback, useEffect, useMemo, useState } from "react";
import { CircleCheck, Hand, Hourglass, Play, ChevronsLeftRightEllipsis, ChevronsRightLeft } from "lucide-react";
import { AskBand, JobRow } from "@/components/job-row";
import { PipelineBoard } from "@/components/pipeline-board";
import { Button } from "@/components/ui/button";
import { usePoll } from "@/hooks/use-poll";
import { post } from "@/lib/api";
import { statusLine } from "@/lib/pipeline-board";
import type { CardView, Column, PipelineView } from "@/lib/types";
import { cn } from "@/lib/utils";

const DONE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // finished work older than this folds away
// Same localStorage keys as the old page, so a saved choice carries over.
const store = {
  get: (key: string, fallback = "") => localStorage.getItem(key) ?? fallback,
  set: (key: string, value: string) => localStorage.setItem(key, value),
};

function Filter({ label, options, value, onPick }: { label: string; options: string[]; value: string; onPick: (v: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      {["", ...options].map((option) => (
        <Button
          key={option || "all"}
          size="sm"
          variant={value === option ? "secondary" : "ghost"}
          aria-pressed={value === option}
          onClick={() => onPick(option)}
        >
          {option || "All"}
        </Button>
      ))}
    </div>
  );
}

type View = "columns" | "list";
const VIEW_COOKIE = /(?:^|;\s*)kiln-board=(list|columns)(?:;|$)/;
/** `?view=` wins, then the `kiln-board` cookie the switch sets, then Columns. */
function initialView(): View {
  const asked = new URLSearchParams(location.search).get("view");
  if (asked === "list" || asked === "columns") return asked;
  return VIEW_COOKIE.exec(document.cookie)?.[1] === "list" ? "list" : "columns";
}

const LANES: { id: Column; label: string; Icon: typeof Play }[] = [
  { id: "needs-hand", label: "Needs a hand", Icon: Hand },
  { id: "running", label: "Running", Icon: Play },
  { id: "queued", label: "Queued", Icon: Hourglass },
  { id: "done", label: "Finished", Icon: CircleCheck },
];

/** The Pipeline in order of what needs you: a band per decision, then what is stuck, running, queued and finished. */
function ListView({
  cards,
  olderCount,
  doneAll,
  toggleDone,
  retryable,
  armed,
  retryAll,
  onRetry,
  retrying,
}: {
  cards: CardView[];
  olderCount: number;
  doneAll: boolean;
  toggleDone: () => void;
  retryable: number;
  armed: boolean;
  retryAll: () => void;
  onRetry: (id: string) => void;
  retrying: ReadonlySet<string>;
}) {
  const waiting = cards.filter((c) => c.column === "needs-you");
  if (cards.length === 0) return <p className="text-sm text-muted-foreground">No jobs.</p>;
  return (
    <div className="flex flex-col gap-4">
      {waiting.length > 0 ? (
        waiting.map((card) => <AskBand key={card.jobId} card={card} />)
      ) : (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <CircleCheck className="size-4 text-pass" aria-hidden="true" />
          Nothing needs you right now.
        </p>
      )}
      {LANES.map((lane) => {
        const rows = cards.filter((c) => c.column === lane.id);
        if (rows.length === 0) return null;
        return (
          <section key={lane.id} aria-label={lane.label} data-lane={lane.id} className="flex flex-col rounded-lg border">
            <header className="flex items-center gap-2 border-b px-3 py-2 text-sm font-medium">
              <lane.Icon className="size-4 text-muted-foreground" aria-hidden="true" />
              <h3>{lane.label}</h3>
              <span className="text-xs text-muted-foreground">{rows.length}</span>
              {lane.id === "needs-hand" && retryable > 0 && (
                <Button size="sm" variant="outline" className="ml-auto" aria-pressed={armed} onClick={retryAll}>
                  {armed ? `Retry ${retryable} ${retryable === 1 ? "job" : "jobs"}? Click again` : `Retry all (${retryable})`}
                </Button>
              )}
            </header>
            <div className="divide-y">
              {rows.map((card) => (
                <JobRow key={card.jobId} card={card} onRetry={onRetry} retrying={retrying.has(card.jobId)} />
              ))}
            </div>
          </section>
        );
      })}
      {(olderCount > 0 || doneAll) && (
        <Button size="sm" variant="ghost" className="self-start" aria-pressed={doneAll} onClick={toggleDone}>
          {doneAll ? "Show this week only" : `Show ${olderCount} older`}
        </Button>
      )}
    </div>
  );
}

/** The Pipeline, in the Columns or the List view. Both share the header, stats, filters and finished cap. */
export function PipelinePage() {
  const { data, failed, refresh } = usePoll<PipelineView>("/api/pipeline");
  const [view, setView] = useState<View>(initialView);
  const [compact, setCompact] = useState(() => store.get("kiln-compact") !== "off");
  const [repo, setRepo] = useState(() => store.get("kiln-repo"));
  const [workflow, setWorkflow] = useState(() => store.get("kiln-workflow"));
  const [doneAll, setDoneAll] = useState(() => store.get("kiln-done-all") === "on");
  const [armed, setArmed] = useState(false);
  const [note, setNote] = useState("");
  const [retrying, setRetrying] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    document.title = data && data.inbox.total > 0 ? `(${data.inbox.total}) Kiln` : "Kiln";
  }, [data]);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 6000);
    return () => clearTimeout(timer);
  }, [armed]);

  // A saved filter for a repo or workflow that no longer exists would hide everything.
  const activeRepo = data && data.repos.includes(repo) ? repo : "";
  const activeWorkflow = data && data.workflows.includes(workflow) ? workflow : "";

  const shown = useMemo(() => {
    const cutoff = Date.now() - DONE_WINDOW_MS;
    const passes = (c: CardView) => (!activeRepo || c.repo === activeRepo) && (!activeWorkflow || c.workflow === activeWorkflow);
    const filtered = (data?.cards ?? []).filter(passes);
    const older = (c: CardView) => c.column === "done" && c.latestEventAt !== undefined && Date.parse(c.latestEventAt) < cutoff;
    return { cards: doneAll ? filtered : filtered.filter((c) => !older(c)), olderCount: filtered.filter(older).length, all: filtered };
  }, [data, activeRepo, activeWorkflow, doneAll]);

  const shownIds = useMemo(() => new Set(shown.all.map((c) => c.jobId)), [shown]);

  const retryOne = useCallback(
    async (id: string) => {
      setRetrying((was) => new Set(was).add(id));
      try {
        await post(`/api/jobs/${encodeURIComponent(id)}/retry`);
      } catch {
        setNote("Retry failed.");
      } finally {
        setRetrying((was) => {
          const next = new Set(was);
          next.delete(id);
          return next;
        });
        refresh();
      }
    },
    [refresh],
  );

  const retryable = shown.cards.filter((c) => c.column === "needs-hand" && c.hand?.retry);
  const retryAll = async () => {
    if (!armed) {
      setArmed(true);
      return;
    }
    setArmed(false);
    let ok = 0;
    const failures = new Set<string>();
    for (const [index, card] of retryable.entries()) {
      setNote(`Retrying ${index + 1} of ${retryable.length}…`);
      try {
        await post(`/api/jobs/${encodeURIComponent(card.jobId)}/retry`);
        ok += 1;
      } catch {
        failures.add("request failed");
      }
    }
    setNote(`Retried ${ok} ${ok === 1 ? "job" : "jobs"}.${failures.size ? ` Skipped ${retryable.length - ok}.` : ""}`);
    refresh();
  };

  const chooseView = (next: View) => {
    document.cookie = `kiln-board=${next}; path=/; max-age=31536000; SameSite=Lax`;
    setView(next);
  };
  const toggleDone = () => {
    store.set("kiln-done-all", doneAll ? "off" : "on");
    setDoneAll(!doneAll);
  };

  if (!data) {
    return <p role="status" className="text-sm text-muted-foreground">{failed ? "Could not reach Kiln." : "Loading…"}</p>;
  }
  const { counts } = data;
  const status = statusLine(data);
  const inboxShown = data.inbox.items.filter((item) => shownIds.has(item.jobId));
  const olderToday = shown.all.filter((c) => c.column === "done" && !c.done?.today).length;

  return (
    <div className="flex h-full flex-col gap-4">
      <header className="flex flex-wrap items-center gap-3">
        <h2 className="text-xl font-semibold">Pipeline</h2>
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          {counts.running > 0 && <span className="size-2 animate-pulse rounded-full bg-live" aria-hidden="true" />}
          {status}
        </p>
        <span className="ml-auto flex items-center gap-2">
          <span role="group" aria-label="Board view" className="flex gap-1">
            <Button size="sm" variant={view === "list" ? "secondary" : "ghost"} aria-pressed={view === "list"} onClick={() => chooseView("list")}>
              List
            </Button>
            <Button size="sm" variant={view === "columns" ? "secondary" : "ghost"} aria-pressed={view === "columns"} onClick={() => chooseView("columns")}>
              Columns
            </Button>
          </span>
          {view === "columns" && <Button
            size="icon"
            variant="ghost"
            aria-pressed={compact}
            aria-label={compact ? "expand empty columns" : "collapse empty columns"}
            title={compact ? "expand empty columns" : "collapse empty columns"}
            onClick={() => {
              store.set("kiln-compact", compact ? "off" : "on");
              setCompact(!compact);
            }}
          >
            {compact ? <ChevronsLeftRightEllipsis /> : <ChevronsRightLeft />}
          </Button>}
        </span>
      </header>

      <div className="flex flex-wrap gap-x-6 gap-y-1">
        <Filter label="Repo" options={data.repos} value={activeRepo} onPick={(v) => (store.set("kiln-repo", v), setRepo(v))} />
        <Filter label="Workflow" options={data.workflows} value={activeWorkflow} onPick={(v) => (store.set("kiln-workflow", v), setWorkflow(v))} />
      </div>
      <p role="status" className="min-h-4 text-xs text-muted-foreground">{note}</p>

      {view === "list" ? (
        <ListView
          cards={shown.cards}
          olderCount={shown.olderCount}
          doneAll={doneAll}
          toggleDone={toggleDone}
          retryable={retryable.length}
          armed={armed}
          retryAll={() => void retryAll()}
          onRetry={(id) => void retryOne(id)}
          retrying={retrying}
        />
      ) : (
      <div className="min-h-0 flex-1 overflow-auto">
        <PipelineBoard cards={shown.all} inbox={inboxShown} compact={compact} olderCount={olderToday} doneAll={doneAll} onToggleDone={toggleDone} />
      </div>
      )}
    </div>
  );
}
