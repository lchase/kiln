import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AskBand, JobRow } from "@/components/job-row";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePoll } from "@/hooks/use-poll";
import { post } from "@/lib/api";
import type { CardView, Column, PipelineView } from "@/lib/types";

const KEY = "kiln-job-filter";
const LANES: { id: Column; label: string }[] = [
  { id: "needs-you", label: "Needs you" },
  { id: "needs-hand", label: "Needs a hand" },
  { id: "running", label: "Running" },
  { id: "queued", label: "Queued" },
  { id: "done", label: "Finished" },
];

const saved = () => {
  try {
    return sessionStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
};

/** Rows of one lane: a Needs you job is a band, every other lane a row. */
function Lane({
  label,
  cards,
  retry,
  retrying,
  queue,
  bare,
}: {
  label: string;
  cards: CardView[];
  retry: (id: string) => void;
  retrying: Set<string>;
  queue: (id: string, action: "next" | "hold" | "release") => void;
  /** Leave the heading off when the page has one lane (History). */
  bare: boolean;
}) {
  if (cards.length === 0) return null;
  return (
    <section aria-label={label} className="flex flex-col gap-2">
      {!bare && (
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          {label}
          <Badge variant="outline">{cards.length}</Badge>
        </h3>
      )}
      <div className="flex flex-col divide-y rounded-lg border">
        {cards.map((card) =>
          card.column === "needs-you" ? (
            <div key={card.jobId} className="p-2"><AskBand card={card} /></div>
          ) : (
            <JobRow key={card.jobId} card={card} onRetry={retry} retrying={retrying.has(card.jobId)} onQueue={queue} />
          ),
        )}
      </div>
    </section>
  );
}

/**
 * The job lists (History, By repo): the pipeline's cards laid out by state, a filter box (`/` focuses it) and a
 * Remove finished button. `pick` chooses and groups the cards; `heading` titles the page.
 */
export function JobList({
  heading,
  note,
  empty,
  pick,
  groupByRepo,
  lanes,
}: {
  heading: string;
  note?: ReactNode;
  empty: string;
  pick: (cards: CardView[]) => CardView[];
  groupByRepo: boolean;
  lanes: Column[];
}) {
  const { data, failed, refresh } = usePoll<PipelineView>("/api/pipeline");
  const [query, setQuery] = useState(saved);
  const [armed, setArmed] = useState(false);
  const [message, setMessage] = useState("");
  const [retrying, setRetrying] = useState<Set<string>>(new Set());
  const box = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = data && data.counts.needsYou > 0 ? `(${data.counts.needsYou}) Kiln` : "Kiln";
  }, [data]);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 6000);
    return () => clearTimeout(timer);
  }, [armed]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || target?.matches("input, textarea, select") || target?.isContentEditable) return;
      event.preventDefault();
      box.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const shown = useMemo(() => {
    const q = query.toLowerCase().trim();
    const text = (c: CardView) => [c.title, c.jobId, c.repo, c.workflow, c.state, c.done?.outcome.label, c.hand?.reason].join(" ").toLowerCase();
    return (data ? pick(data.cards) : []).filter((c) => !q || text(c).includes(q));
  }, [data, query, pick]);
  const removable = shown.filter((c) => c.column === "done" && c.canRemove);

  const change = (value: string) => {
    setQuery(value);
    setArmed(false);
    try {
      sessionStorage.setItem(KEY, value);
    } catch {
      /* private mode */
    }
  };
  const retry = useCallback(
    async (id: string) => {
      setRetrying((was) => new Set(was).add(id));
      try {
        await post(`/api/jobs/${encodeURIComponent(id)}/retry`);
      } catch {
        setMessage("Retry failed.");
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
  const queue = useCallback(
    async (id: string, action: "next" | "hold" | "release") => {
      try {
        await post(`/api/jobs/${encodeURIComponent(id)}/${action}`);
        setMessage("");
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Could not change the queue.");
      }
      refresh();
    },
    [refresh],
  );
  const removeFinished = async () => {
    if (!armed) {
      setArmed(true);
      return;
    }
    setArmed(false);
    let ok = 0;
    const failures = new Set<string>();
    for (const [index, card] of removable.entries()) {
      setMessage(`Removing ${index + 1} of ${removable.length}…`);
      try {
        await post(`/api/jobs/${encodeURIComponent(card.jobId)}/remove`);
        ok += 1;
      } catch (error) {
        failures.add(error instanceof Error ? error.message : "request failed");
      }
    }
    const skipped = [...failures].slice(0, 2).join("; ");
    setMessage(`Removed ${ok} ${ok === 1 ? "job" : "jobs"}.${failures.size ? ` Skipped ${removable.length - ok}: ${skipped}${failures.size > 2 ? "; and more" : ""}` : ""}`);
    refresh();
  };

  const groups = groupByRepo ? [...new Set(shown.map((c) => c.repo))].sort((a, b) => a.localeCompare(b)) : [""];
  return (
    <div className="flex flex-col gap-4 p-6">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">{heading}</h1>
        <Input
          ref={box}
          type="search"
          value={query}
          onChange={(event) => change(event.target.value)}
          placeholder="Filter jobs (press /)"
          aria-label="Filter jobs"
          autoComplete="off"
          spellCheck={false}
          className="max-w-xs"
        />
        {removable.length > 0 && (
          <Button size="sm" variant="outline" aria-pressed={armed} onClick={() => void removeFinished()}>
            {armed ? `Remove ${removable.length} ${removable.length === 1 ? "job" : "jobs"}? This cannot be undone. Click again` : `Remove finished (${removable.length})`}
          </Button>
        )}
      </header>
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      <p role="status" className="min-h-4 text-xs text-muted-foreground">{message}</p>
      {failed && !data && <p role="alert" className="text-sm text-destructive">Could not load the jobs.</p>}
      {data && shown.length === 0 && <p className="text-sm text-muted-foreground">{query ? "No job matches the filter." : empty}</p>}
      {groups.map((group) => {
        const rows = group ? shown.filter((c) => c.repo === group) : shown;
        return (
          <section key={group || "all"} aria-label={group || undefined} className="flex flex-col gap-4">
            {group && <h2 className="text-base font-semibold">{group}</h2>}
            {LANES.filter((lane) => lanes.includes(lane.id)).map((lane) => (
              <Lane key={lane.id} bare={lanes.length === 1} label={lane.label} cards={rows.filter((c) => c.column === lane.id)} retry={(id) => void retry(id)} retrying={retrying} queue={(id, action) => void queue(id, action)} />
            ))}
          </section>
        );
      })}
    </div>
  );
}
