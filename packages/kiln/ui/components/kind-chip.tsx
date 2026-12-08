import type { InboxKind } from "@/lib/types";
import { cn } from "@/lib/utils";

/** The Inbox's kinds, in filter order. A new kind is one more entry here. */
export const KINDS: { id: InboxKind; label: string; chip: string }[] = [
  { id: "decide", label: "Decide", chip: "bg-human text-background" },
  { id: "merge", label: "Merge", chip: "bg-pass text-background" },
  { id: "answer", label: "Answer", chip: "border border-live text-live" },
  { id: "stuck", label: "Stuck", chip: "bg-muted text-foreground" },
];

/** What kind of wait a job is: a small mono tag. Shared by the Inbox and, later, the Pipeline's needs-you cards. */
export function KindChip({ kind, className }: { kind: InboxKind; className?: string }) {
  const entry = KINDS.find((k) => k.id === kind);
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-sm px-2 py-0.5 font-mono text-[11px] font-medium uppercase tracking-wider",
        entry?.chip,
        className,
      )}
    >
      {entry?.label ?? kind}
    </span>
  );
}

/** `Unblocks 2 jobs`; empty when nothing waits on the job. */
export function unblocksText(count: number): string {
  return count > 0 ? `Unblocks ${count} ${count === 1 ? "job" : "jobs"}` : "";
}
