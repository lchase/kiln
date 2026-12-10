import { Tabs } from "radix-ui";
import { useEffect, useRef } from "react";
import { usePoll } from "@/hooks/use-poll";
import { tailLines, type JobTab } from "@/lib/job-tabs";
import { cn } from "@/lib/utils";

const LABEL: Record<JobTab, string> = { activity: "Activity", changes: "Changes", log: "Raw log" };

/** The job's raw log, polled while the tab is open. Shows the end of it, where the news is. */
export function RawLog({ jobId }: { jobId: string }) {
  const { data, failed } = usePoll<{ text: string }>(`/api/jobs/${encodeURIComponent(jobId)}/text/log`);
  const box = useRef<HTMLPreElement>(null);
  const first = useRef(true);
  useEffect(() => {
    const el = box.current;
    if (!el || !data) return;
    // Open at the bottom, then follow only while the reader is already there.
    if (first.current || el.scrollHeight - el.scrollTop - el.clientHeight < 40) el.scrollTop = el.scrollHeight;
    first.current = false;
  }, [data]);
  if (!data) return <p role="status" className="text-sm text-muted-foreground">{failed ? "No log yet." : "Loading…"}</p>;
  const tail = tailLines(data.text);
  return (
    <div className="flex flex-col gap-2">
      {tail.cut > 0 && (
        <p className="text-xs text-muted-foreground">
          Showing the last {tail.text.split("\n").length} lines. <a className="underline" href={`/jobs/${encodeURIComponent(jobId)}/log`}>Open the whole log</a>
        </p>
      )}
      <pre ref={box} tabIndex={0} aria-label="Raw log, scrolls" className="max-h-[70vh] overflow-auto whitespace-pre-wrap break-words rounded-md border bg-background p-3 font-mono text-xs leading-5 text-muted-foreground">
        {tail.text || "The log is empty."}
      </pre>
    </div>
  );
}

/** One tab strip over the main panel: the underline style the Add job dialog uses. */
export function JobTabs({ value, onChange, panels }: { value: JobTab; onChange: (tab: JobTab) => void; panels: { tab: JobTab; badge?: string; body: React.ReactNode }[] }) {
  return (
    <Tabs.Root value={value} onValueChange={(next) => onChange(next as JobTab)} className="flex min-w-0 flex-col gap-4">
      <Tabs.List aria-label="Views" className="flex gap-5 border-b">
        {panels.map(({ tab, badge }) => (
          <Tabs.Trigger
            key={tab}
            value={tab}
            className={cn(
              "-mb-px flex items-center gap-1.5 border-b-2 pb-2 text-sm font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:text-foreground",
              "data-[state=active]:border-foreground data-[state=active]:text-foreground",
              "border-transparent",
            )}
          >
            {LABEL[tab]}
            {badge && <span className="rounded-full bg-muted px-1.5 text-[11px] font-normal tabular-nums text-muted-foreground">{badge}</span>}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      {panels.map(({ tab, body }) => (
        <Tabs.Content key={tab} value={tab} id={tab === "changes" ? "changes" : undefined} className="flex min-w-0 flex-col gap-3 outline-none">
          {body}
        </Tabs.Content>
      ))}
    </Tabs.Root>
  );
}
