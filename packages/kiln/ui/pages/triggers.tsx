import { useState } from "react";
import { csrfToken } from "@/lib/api";
import { usePoll } from "@/hooks/use-poll";
import { Button } from "@/components/ui/button";
import { outcomeDots, triggerSentence, triggerState } from "@/lib/trigger-sentence";
import type { TriggerRowDoc } from "@/lib/types";
import { ago, localTime } from "@/lib/time";
import { cn } from "@/lib/utils";

/** Plain words for trigger events. The raw summary stays in the dot's tooltip. */
const EVENT: Record<string, string> = {
  "trigger.fired": "Checked, nothing new",
  "trigger.routed": "Started a job",
  "trigger.failed": "Failed",
  "trigger.skipped": "Skipped",
};

const STATE = {
  enabled: { label: "On", chip: "text-pass" },
  disabled: { label: "Off", chip: "text-muted-foreground" },
  failing: { label: "Failing", chip: "text-changes" },
} as const;

const DOT = {
  made: "bg-pass",
  fired: "bg-muted-foreground/50",
  skipped: "border border-muted-foreground bg-transparent",
  failed: "bg-changes",
} as const;
const DOT_LABEL = { made: "Started a job", fired: "Checked, nothing new", skipped: "Skipped", failed: "Failed" } as const;

/** Queues one fire for the next tick (a few seconds). The Last fire line updates on the next poll. */
function RunNow({ id }: { id: string }) {
  const [state, setState] = useState<"idle" | "queued" | "failed">("idle");
  const click = async () => {
    const res = await fetch(`/api/triggers/${encodeURIComponent(id)}/run`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", "X-Kiln-CSRF": csrfToken() },
      body: "{}",
    }).catch(() => undefined);
    setState(res?.ok ? "queued" : "failed");
  };
  return (
    <Button variant="outline" size="sm" disabled={state === "queued"} onClick={() => void click()}>
      {state === "queued" ? "Queued, runs next tick" : state === "failed" ? "Run failed, retry" : "Run now"}
    </Button>
  );
}

function Rule({ row }: { row: TriggerRowDoc }) {
  const state = STATE[triggerState(row)];
  const dots = outcomeDots(row.recent);
  const last = row.recent[0];
  return (
    <article
      id={`trigger-${row.id}`}
      aria-label={row.id}
      className={cn("flex flex-col gap-3 rounded-lg border bg-card p-5 text-card-foreground shadow-xs", !row.enabled && "opacity-75")}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className={cn("inline-flex w-fit items-center rounded-sm bg-muted px-2 py-0.5 font-mono text-[11px] font-medium uppercase tracking-wider", state.chip)}>
            {state.label}
          </span>
          <span className="font-mono text-xs text-muted-foreground">{row.id}</span>
        </div>
        <div className="flex items-center gap-2">
          {row.enabled && row.kind !== "pr" && <RunNow id={row.id} />}
          <Button asChild variant="outline" size="sm">
            <a href="/settings/triggers">Edit</a>
          </Button>
        </div>
      </div>
      <p className="text-base leading-6 [&_strong]:font-semibold">
        {triggerSentence(row).map((piece, at) => (piece.strong ? <strong key={at}>{piece.text}</strong> : <span key={at}>{piece.text}</span>))}
      </p>
      {row.lastError && (
        <p className="break-words rounded-md bg-muted px-3 py-2.5 text-sm text-changes">
          Last error{row.lastErrorAt ? ` ${localTime(row.lastErrorAt)}` : ""}: {row.lastError}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[13px] text-muted-foreground">
        {row.enabled && row.nextFire && (
          <span>
            Next: <span className="text-foreground">{localTime(row.nextFire)}</span>
          </span>
        )}
        <span>
          Last fire: <span className="text-foreground">{row.lastFire ? ago(row.lastFire) : "never"}</span>
        </span>
        {dots.length > 0 && (
          <span className="flex items-center gap-1.5" aria-label="Recent outcomes, oldest first">
            Last {dots.length}:
            {dots.map((dot, at) => (
              <span key={at} role="img" aria-label={DOT_LABEL[dot]} title={DOT_LABEL[dot]} className={cn("size-2.5 rounded-full", DOT[dot])} />
            ))}
          </span>
        )}
        {last && last.event !== "trigger.fired" && (
          <span title={last.summary} className="min-w-0 truncate">
            {EVENT[last.event] ?? last.event}: {last.summary}
          </span>
        )}
      </div>
    </article>
  );
}

/** What can start work, read as one sentence each, with when it last fired and what happened. Editing is in Settings. */
export function TriggersPage() {
  const { data, failed } = usePoll<TriggerRowDoc[]>("/api/triggers");
  return (
    <div className="flex max-w-[1100px] flex-col gap-5 p-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-[28px] font-medium leading-9 tracking-tight">Triggers</h1>
        <p className="text-sm text-muted-foreground">
          The clock, Jira, and pull request activity can start work. A review is posted only after you approve it. Kiln does not approve or merge.{" "}
          <a className="underline underline-offset-2" href="/settings/triggers">Edit triggers in Settings.</a>
        </p>
      </header>
      {failed && !data && <p role="alert" className="text-sm text-destructive">Could not load the triggers.</p>}
      {data && data.length === 0 && <p className="text-sm text-muted-foreground">No triggers.</p>}
      {data?.map((row) => <Rule key={row.id} row={row} />)}
    </div>
  );
}
