import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { LiveEvent } from "@/lib/types";
import { cn } from "@/lib/utils";

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const NEAR_BOTTOM = 24;

/**
 * One step's activity log. While you are at the bottom it follows the latest line; scroll up and it stays where you
 * are until you press Jump to latest. Expand lets it grow taller.
 */
export function LiveFeed({ label, events }: { label: string; events: LiveEvent[] }) {
  const list = useRef<HTMLOListElement>(null);
  const [following, setFollowing] = useState(true);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const el = list.current;
    if (following && el) el.scrollTop = el.scrollHeight;
  }, [events, following, expanded]);
  const onScroll = () => {
    const el = list.current;
    if (el) setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM);
  };
  return (
    <div className="flex flex-col gap-2">
      <ol
        ref={list}
        onScroll={onScroll}
        tabIndex={0}
        aria-label={`${label} activity, scrolls`}
        className={cn("flex flex-col gap-0.5 overflow-y-auto rounded border bg-background p-2 font-mono text-xs", expanded ? "max-h-[70vh]" : "max-h-72")}
      >
        {events.length === 0 && <li className="text-muted-foreground">No session output yet.</li>}
        {events.map((event, index) => (
          <li key={`${event.at}-${index}`} data-kind={event.kind} className={cn("flex gap-2", event.kind === "command" ? "text-foreground" : "text-muted-foreground")}>
            <time className="shrink-0 text-muted-foreground" dateTime={event.at}>{clock(event.at)}</time>
            {event.detail ? (
              <details className="min-w-0">
                <summary className="cursor-pointer break-words">{event.summary}</summary>
                <pre className="mt-1 whitespace-pre-wrap break-words rounded bg-muted p-2">{event.detail}</pre>
              </details>
            ) : (
              <span className="min-w-0 break-words">{event.summary}</span>
            )}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span role="status" className="text-muted-foreground">{following ? "Following the latest line" : "Paused. Scroll to the bottom to follow."}</span>
        <Button type="button" size="sm" variant="outline" disabled={following} onClick={() => setFollowing(true)}>Jump to latest</Button>
        <Button type="button" size="sm" variant="outline" aria-pressed={expanded} onClick={() => setExpanded((on) => !on)}>
          {expanded ? "Collapse" : "Expand"}
        </Button>
      </div>
    </div>
  );
}
