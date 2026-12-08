import { CircleCheck, CircleX } from "lucide-react";
import type { ChainGroup, ChainPill } from "@/lib/types";
import { cn } from "@/lib/utils";

const WORD = { done: "done", failed: "failed", current: "in progress", human: "waiting for you", upcoming: "not started" } as const;
const TEXT = { done: "text-pass", failed: "text-destructive", current: "text-foreground", human: "text-human", upcoming: "text-muted-foreground" } as const;

function Mark({ state }: { state: ChainPill["state"] }) {
  if (state === "done") return <CircleCheck className="size-3.5 shrink-0 text-pass" aria-hidden="true" />;
  if (state === "failed") return <CircleX className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />;
  return (
    <span
      className={cn("size-2 shrink-0 rounded-full", state === "upcoming" ? "border border-muted-foreground/50" : "animate-pulse bg-live", state === "human" && "bg-human")}
      aria-hidden="true"
    />
  );
}

function Pill({ pill }: { pill: ChainPill }) {
  return (
    <li
      title={pill.title}
      aria-current={pill.state === "current" || pill.state === "human" || pill.state === "failed" ? "step" : undefined}
      className={cn("flex items-center gap-1 whitespace-nowrap text-xs", TEXT[pill.state])}
    >
      <Mark state={pill.state} />
      <span>
        {pill.href ? (
          <a className="hover:underline" href={pill.href}>
            {pill.label}
          </a>
        ) : (
          pill.label
        )}
        <span className="sr-only"> ({WORD[pill.state]})</span>
      </span>
    </li>
  );
}

/** A job in flight as a row of steps. Steps that run at the same time share a dashed box; a group not started is one quiet pill. */
export function PhaseChain({ groups }: { groups: ChainGroup[] }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1" aria-label="Steps">
      {groups.map((group, index) => (
        <li key={index} className="flex items-center gap-1.5">
          {index > 0 && <span className="h-px w-3 bg-border" aria-hidden="true" />}
          {group.kind === "pill" ? (
            <ol>
              <Pill pill={group.pill} />
            </ol>
          ) : group.kind === "quiet" ? (
            <span title={group.title} className="flex items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
              <Mark state="upcoming" />
              <span>
                {group.name} <span className="rounded bg-muted px-1">{group.count}</span>
                <span className="sr-only"> (not started)</span>
              </span>
            </span>
          ) : (
            <ol className="flex flex-wrap gap-x-2 gap-y-0.5 rounded-md border border-dashed px-1.5 py-0.5" title="These run at the same time" aria-label="Run at the same time">
              {group.pills.map((pill) => (
                <Pill key={pill.label} pill={pill} />
              ))}
            </ol>
          )}
        </li>
      ))}
    </ol>
  );
}
