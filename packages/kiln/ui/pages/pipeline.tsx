import { useEffect, useMemo, useState } from "react";
import { CircleCheck, Hourglass, Play, ChevronsLeftRightEllipsis, ChevronsRightLeft } from "lucide-react";
import { JobRow } from "@/components/job-row";
import { NeedsYouBand, PipelineBoard } from "@/components/pipeline-board";
import { Button } from "@/components/ui/button";
import { usePoll } from "@/hooks/use-poll";
import { statusLine } from "@/lib/pipeline-board";
import type { CardView, Column, InboxGlance, PipelineView } from "@/lib/types";
import { cn } from "@/lib/utils";

const DONE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // finished work older than this folds away
// Same localStorage keys as the old page, so a saved choice carries over.
const store = {
  get: (key: string, fallback = "") => localStorage.getItem(key) ?? fallback,
  set: (key: string, value: string) => localStorage.setItem(key, value),
};

/** A labelled row of filter pills like the Inbox's. */
function Pills({ label, all, options, value, onPick }: {
  label: string;
  all: string;
  options: string[];
  value: string;
  onPick: (v: string) => void;
}) {
  return (
    <nav aria-label={label} className="flex flex-wrap items-center gap-2">
      <span className="mr-1 text-xs font-medium uppercase tracking-wider text-muted-foreground" aria-hidden="true">{label}</span>
      {["", ...options].map((option) => (
        <Button
          key={option || "all"}
          variant="outline"
          aria-pressed={value === option}
          onClick={() => onPick(option)}
          className={cn(
            "h-8 rounded-full px-3 text-[13px] text-muted-foreground",
            value === option && "border-foreground bg-foreground text-background hover:bg-foreground/90 hover:text-background dark:bg-foreground dark:hover:bg-foreground/90",
          )}
        >
          {option || all}
        </Button>
      ))}
    </nav>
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
  { id: "running", label: "Running", Icon: Play },
  { id: "queued", label: "Queued", Icon: Hourglass },
  { id: "done", label: "Finished", Icon: CircleCheck },
];

/** The Table: a band per Inbox row (stuck jobs too), then running, queued and finished jobs as rows. */
function TableView({
  cards,
  inbox,
  olderCount,
  doneAll,
  toggleDone,
}: {
  cards: CardView[];
  inbox: InboxGlance[];
  olderCount: number;
  doneAll: boolean;
  toggleDone: () => void;
}) {
  if (cards.length === 0 && inbox.length === 0) return <p className="text-sm text-muted-foreground">No jobs.</p>;
  return (
    <div className="flex flex-col gap-4">
      {inbox.length > 0 ? (
        inbox.map((item) => <NeedsYouBand key={item.jobId} item={item} />)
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
            </header>
            <div className="divide-y">
              {rows.map((card) => (
                <JobRow key={card.jobId} card={card} />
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

/** The Pipeline, as a Board or a Table. Both share the header, filters and finished cap. */
export function PipelinePage() {
  const { data, failed } = usePoll<PipelineView>("/api/pipeline");
  const [view, setView] = useState<View>(initialView);
  const [compact, setCompact] = useState(() => store.get("kiln-compact") !== "off");
  const [repo, setRepo] = useState(() => store.get("kiln-repo"));
  const [workflow, setWorkflow] = useState(() => store.get("kiln-workflow"));
  const [doneAll, setDoneAll] = useState(() => store.get("kiln-done-all") === "on");

  useEffect(() => {
    document.title = data && data.inbox.total > 0 ? `(${data.inbox.total}) Kiln` : "Kiln";
  }, [data]);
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
          <span role="group" aria-label="View" className="flex gap-1">
            <Button size="sm" variant={view === "columns" ? "secondary" : "ghost"} aria-pressed={view === "columns"} onClick={() => chooseView("columns")}>
              Board
            </Button>
            <Button size="sm" variant={view === "list" ? "secondary" : "ghost"} aria-pressed={view === "list"} onClick={() => chooseView("list")}>
              Table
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

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <Pills label="Repo" all="All repos" options={data.repos} value={activeRepo} onPick={(v) => (store.set("kiln-repo", v), setRepo(v))} />
        <Pills label="Workflow" all="All workflows" options={data.workflows} value={activeWorkflow} onPick={(v) => (store.set("kiln-workflow", v), setWorkflow(v))} />
      </div>

      {view === "list" ? (
        <TableView cards={shown.cards} inbox={inboxShown} olderCount={shown.olderCount} doneAll={doneAll} toggleDone={toggleDone} />
      ) : (
      <div className="min-h-0 flex-1 overflow-auto">
        <PipelineBoard cards={shown.all} inbox={inboxShown} compact={compact} olderCount={olderToday} doneAll={doneAll} onToggleDone={toggleDone} />
      </div>
      )}
    </div>
  );
}
