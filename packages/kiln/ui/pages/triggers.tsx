import { Card } from "@/components/ui/card";
import { usePoll } from "@/hooks/use-poll";
import type { TriggerRowDoc } from "@/lib/types";
import { cronPhrase, localTime } from "@/lib/time";

/** Plain words for trigger events. The raw summary stays in the row's tooltip. */
const EVENT: Record<string, string> = {
  "trigger.fired": "Fired",
  "trigger.routed": "Routed",
  "trigger.failed": "Failed",
  "trigger.skipped": "Skipped",
};

function TriggerCard({ row }: { row: TriggerRowDoc }) {
  const bits = [row.kind, row.kind === "schedule" ? cronPhrase(row.schedule) : row.schedule, row.enabled ? "enabled" : "disabled"];
  if (row.label) bits.push(`label ${row.label}`);
  if (row.maxNew !== undefined) bits.push(`${row.maxNew} new/fire`);
  if (row.maxQueued !== undefined) bits.push(`${row.maxQueued} queued or running`);
  if (row.repoLabels?.length) bits.push(row.repoLabels.map((r) => `${r.repo} label ${r.label}`).join(", "));
  return (
    <Card id={`trigger-${row.id}`} aria-label={row.id} className="gap-2 p-4">
      <>
        <h2 className="font-semibold">{row.id}</h2>
        <p className="text-sm text-muted-foreground">{bits.join(" · ")}</p>
        {row.nextFire && <p className="text-xs text-muted-foreground">next {localTime(row.nextFire)}</p>}
        <p className="text-xs text-muted-foreground">{row.lastFire ? `last fire ${localTime(row.lastFire)}` : "last fire none"}</p>
        {row.lastError && (
          <p className="break-words text-sm text-destructive">
            last error{row.lastErrorAt ? ` ${localTime(row.lastErrorAt)}` : ""}: {row.lastError}
          </p>
        )}
        {row.recent.length === 0 ? (
          <p className="text-sm text-muted-foreground">No routed events yet.</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {row.recent.map((item, at) => (
              <li key={`${item.ts}-${at}`} title={item.summary} className="break-words">
                <span className="text-xs text-muted-foreground">{localTime(item.ts)}</span>{" "}
                <span className="font-medium">{EVENT[item.event] ?? item.event}</span>
                {item.event === "trigger.fired" ? "" : ` ${item.summary}`}
              </li>
            ))}
          </ul>
        )}
      </>
    </Card>
  );
}

/** What can start work, when it last fired, and what it did. Editing is in Settings. */
export function TriggersPage() {
  const { data, failed } = usePoll<TriggerRowDoc[]>("/api/triggers");
  return (
    <div className="flex flex-col gap-4 p-6">
      <header>
        <h1 className="text-xl font-semibold">Triggers</h1>
        <p className="text-sm text-muted-foreground">
          The clock, Jira, and pull request activity can start work. A review is posted only after you approve it. Kiln does not approve or merge.{" "}
          <a className="underline" href="/settings/triggers">Edit triggers in Settings.</a>
        </p>
      </header>
      {failed && !data && <p role="alert" className="text-sm text-destructive">Could not load the triggers.</p>}
      {data && data.length === 0 && <p className="text-sm text-muted-foreground">No triggers.</p>}
      {data?.map((row) => <TriggerCard key={row.id} row={row} />)}
    </div>
  );
}
