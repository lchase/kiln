import { useCallback, useEffect, useMemo, useState } from "react";
import { CircleCheck, Eye, Hand, Hourglass, Play, ChevronsLeftRightEllipsis, ChevronsRightLeft } from "lucide-react";
import { JobCard } from "@/components/job-card";
import { Button } from "@/components/ui/button";
import { usePoll } from "@/hooks/use-poll";
import { post } from "@/lib/api";
import type { CardView, Column, PipelineView } from "@/lib/types";
import { cn } from "@/lib/utils";

const COLUMNS: { id: Column; label: string; hint: string; empty: string; Icon: typeof Play }[] = [
  { id: "queued", label: "Queued", hint: "Waiting for its turn to start.", empty: "Nothing queued.", Icon: Hourglass },
  { id: "running", label: "Running", hint: "An agent is working on it now.", empty: "Nothing running.", Icon: Play },
  { id: "needs-you", label: "Needs you", hint: "A decision is waiting for you: approve, reject, or revise.", empty: "Nothing needs you.", Icon: Eye },
  { id: "needs-hand", label: "Needs a hand", hint: "It stopped and needs a person to look at it, then retry.", empty: "Nothing needs a hand.", Icon: Hand },
  { id: "done", label: "Done", hint: "Finished: merged, landed, rejected, or cancelled.", empty: "Nothing finished.", Icon: CircleCheck },
];

const DONE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // finished work older than this folds away
// Same localStorage keys as the old page, so a saved choice carries over.
const store = {
  get: (key: string, fallback = "") => localStorage.getItem(key) ?? fallback,
  set: (key: string, value: string) => localStorage.setItem(key, value),
};

const dollars = (n: number) => `$${n.toFixed(2)}`;

function Stat({ label, value, note, bad }: { label: string; value: string; note: string; bad?: boolean }) {
  return (
    <div className="flex flex-col px-4 py-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("text-2xl font-semibold tabular-nums", bad && "text-destructive")}>{value}</dd>
      <dd className="text-xs text-muted-foreground">{note}</dd>
    </div>
  );
}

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

/** The Pipeline in Columns view. The List view is still the old page: the switch sets the cookie the server reads. */
export function PipelinePage() {
  const { data, failed, refresh } = usePoll<PipelineView>("/api/pipeline");
  const [compact, setCompact] = useState(() => store.get("kiln-compact") !== "off");
  const [repo, setRepo] = useState(() => store.get("kiln-repo"));
  const [workflow, setWorkflow] = useState(() => store.get("kiln-workflow"));
  const [doneAll, setDoneAll] = useState(() => store.get("kiln-done-all") === "on");
  const [armed, setArmed] = useState(false);
  const [note, setNote] = useState("");
  const [retrying, setRetrying] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    document.title = data && data.counts.needsYou > 0 ? `(${data.counts.needsYou}) Kiln` : "Kiln";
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
    return { cards: doneAll ? filtered : filtered.filter((c) => !older(c)), olderCount: filtered.filter(older).length };
  }, [data, activeRepo, activeWorkflow, doneAll]);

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

  const switchToList = () => {
    document.cookie = "kiln-board=list; path=/; max-age=31536000; SameSite=Lax";
    location.reload();
  };

  if (!data) {
    return <p role="status" className="text-sm text-muted-foreground">{failed ? "Could not reach Kiln." : "Loading…"}</p>;
  }
  const { counts, stats } = data;
  const status = `${counts.running} running, ${counts.needsYou} ${counts.needsYou === 1 ? "needs" : "need"} you, ${counts.hand} ${counts.hand === 1 ? "needs" : "need"} a hand`;

  const layout = COLUMNS.map((col) => {
    const cards = shown.cards.filter((c) => c.column === col.id);
    return { ...col, cards, slim: compact && cards.length === 0 };
  });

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
            <Button size="sm" variant="ghost" aria-pressed={false} onClick={switchToList}>
              List
            </Button>
            <Button size="sm" variant="secondary" aria-pressed>
              Columns
            </Button>
          </span>
          <Button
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
          </Button>
        </span>
      </header>

      <dl aria-label="Today" className="grid grid-cols-2 divide-x rounded-lg border bg-card sm:grid-cols-4">
        <Stat
          label="Spend today"
          value={dollars(stats.spendUsd)}
          note={stats.cap === null ? "no cap" : `of ${dollars(stats.cap)}`}
          bad={stats.cap !== null && stats.spendUsd >= stats.cap}
        />
        <Stat label="Runs today" value={String(stats.runsFinished)} note={`${stats.runsStarted} started`} />
        <Stat label="Failed today" value={String(stats.runsFailed)} note={stats.runsFailed === 0 ? "none" : "see Stats"} bad={stats.runsFailed > 0} />
        <Stat label="Interventions" value={String(stats.interventions)} note="done by hand" />
      </dl>

      <div className="flex flex-wrap gap-x-6 gap-y-1">
        <Filter label="Repo" options={data.repos} value={activeRepo} onPick={(v) => (store.set("kiln-repo", v), setRepo(v))} />
        <Filter label="Workflow" options={data.workflows} value={activeWorkflow} onPick={(v) => (store.set("kiln-workflow", v), setWorkflow(v))} />
      </div>
      <p role="status" className="min-h-4 text-xs text-muted-foreground">{note}</p>

      <div className="min-h-0 flex-1 overflow-auto">
        <div
          className="grid min-h-full gap-3"
          style={{ gridTemplateColumns: layout.map((c) => (c.slim ? "3rem" : "minmax(13rem, 1fr)")).join(" ") }}
        >
          {layout.map((col) => (
            <section key={col.id} aria-label={col.label} title={col.hint} data-column={col.id} className="flex min-w-0 flex-col gap-2 rounded-lg bg-muted/30 p-2">
              {col.slim ? (
                <div className="flex flex-col items-center gap-2 py-1 text-xs text-muted-foreground [writing-mode:vertical-rl]">
                  <span>{col.label}</span>
                  <span>0</span>
                </div>
              ) : (
                <>
                  <header className="flex items-center gap-2 px-1 text-sm font-medium">
                    <col.Icon className="size-4 text-muted-foreground" aria-hidden="true" />
                    <h3>{col.label}</h3>
                    {col.cards.length > 0 && <span className="text-xs text-muted-foreground">{col.cards.length}</span>}
                    {col.id === "queued" && <span className="text-xs font-normal text-muted-foreground">in launch order</span>}
                  </header>
                  {col.id === "needs-hand" && retryable.length > 0 && (
                    <Button size="sm" variant="outline" aria-pressed={armed} onClick={() => void retryAll()}>
                      {armed ? `Retry ${retryable.length} ${retryable.length === 1 ? "job" : "jobs"}? Click again` : `Retry all (${retryable.length})`}
                    </Button>
                  )}
                  {col.cards.map((card) => (
                    <JobCard key={card.jobId} card={card} onRetry={(id) => void retryOne(id)} retrying={retrying.has(card.jobId)} />
                  ))}
                  {col.cards.length === 0 && <p className="px-1 text-xs text-muted-foreground">{col.empty}</p>}
                  {col.id === "done" && (shown.olderCount > 0 || doneAll) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-pressed={doneAll}
                      onClick={() => {
                        store.set("kiln-done-all", doneAll ? "off" : "on");
                        setDoneAll(!doneAll);
                      }}
                    >
                      {doneAll ? "Show this week only" : `Show ${shown.olderCount} older`}
                    </Button>
                  )}
                </>
              )}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
