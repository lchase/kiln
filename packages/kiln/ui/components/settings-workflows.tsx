import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { post } from "@/lib/api";
import { stepStrip } from "@/lib/step-strip";
import type { WorkflowListEntry } from "@/lib/types";
import { cn } from "@/lib/utils";

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

function Strip({ entry }: { entry: WorkflowListEntry }) {
  if (!entry.view) return null;
  const segments = stepStrip(entry.view.nodes, entry.view.containers);
  return (
    <ol aria-label={`Steps of ${entry.name}`} className="flex flex-wrap items-center gap-1 text-xs">
      {segments.map((segment, index) => (
        <li key={`${segment.label}-${index}`} className="flex items-center gap-1">
          {index > 0 && <span aria-hidden="true" className="text-muted-foreground/60">→</span>}
          <span title={segment.title} className={cn("rounded bg-muted px-2 py-0.5", segment.group && "border border-dashed border-muted-foreground/50")}>
            {segment.label}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Diff({ text }: { text: string }) {
  if (!text) return <p className="text-xs text-muted-foreground">Same as the built-in.</p>;
  return (
    <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 font-mono text-xs leading-5">
      {text.split("\n").map((line, index) => (
        <span key={index} className={cn("block whitespace-pre", line.startsWith("+") && "text-pass", line.startsWith("-") && "text-destructive", line.startsWith("@@") && "text-muted-foreground")}>
          {line || " "}
        </span>
      ))}
    </pre>
  );
}

/** One workflow: its name and origin, the shape of its steps, and what you can do with it. */
function Row({ entry, reload }: { entry: WorkflowListEntry; reload: () => void }) {
  const [copying, setCopying] = useState(false);
  const [name, setName] = useState("");
  const [armed, setArmed] = useState(false);
  const [diff, setDiff] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mine = entry.source === "user";
  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const copy = (event: FormEvent) => {
    event.preventDefault();
    void act(async () => {
      await post("/api/workflows/clone", { from: entry.name, name });
      setCopying(false);
      setName("");
      reload();
    });
  };
  const showDiff = () =>
    diff !== undefined
      ? setDiff(undefined)
      : void act(async () => {
          const res = await fetch(`/api/workflows/${encodeURIComponent(entry.name)}/diff`, { headers: { Accept: "application/json" } });
          const body = (await res.json().catch(() => ({}))) as { diff?: string; error?: string };
          if (!res.ok) throw new Error(body.error ?? `The diff answered ${res.status}`);
          setDiff(body.diff ?? "");
        });
  const remove = () => (armed ? void act(async () => { await post("/api/workflows/delete", { name: entry.name }); reload(); }) : setArmed(true));
  return (
    <li className={cn("flex flex-col gap-2 rounded-lg border p-3", mine && "border-live/60")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="flex items-center gap-2 text-base font-semibold">
          {entry.name}
          <Badge variant="outline" className={cn("font-mono text-[11px] uppercase tracking-wide", mine ? "border-live text-live" : "text-muted-foreground")}>
            {mine ? "Yours" : "Built-in"}
          </Badge>
        </strong>
        <span className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {entry.copiedFrom && <span>copied from {entry.copiedFrom}</span>}
          {!entry.error && (
            <Button variant="outline" size="sm" asChild>
              <a href={`/workflows/${encodeURIComponent(entry.name)}`}>View steps</a>
            </Button>
          )}
          {mine && !entry.error && (
            <Button variant="outline" size="sm" asChild>
              <a href={`/workflows/${encodeURIComponent(entry.name)}/edit`}>Edit</a>
            </Button>
          )}
          {entry.copiedFrom && (
            <Button variant="link" size="sm" disabled={busy} onClick={showDiff} aria-expanded={diff !== undefined}>
              {diff !== undefined ? "Hide diff" : `Diff against ${entry.copiedFrom}`}
            </Button>
          )}
          {!entry.error && (
            <Button variant="outline" size="sm" disabled={busy} aria-expanded={copying} onClick={() => setCopying(!copying)}>
              Copy to edit
            </Button>
          )}
          {mine && (
            <Button
              variant={armed ? "destructive" : "outline"}
              size="sm"
              disabled={busy}
              aria-pressed={armed}
              onClick={remove}
              onBlur={() => setArmed(false)}
            >
              {armed ? "Confirm delete" : "Delete"}
            </Button>
          )}
        </span>
      </div>
      {entry.error ? <p className="text-sm text-human">{entry.error}</p> : <Strip entry={entry} />}
      {copying && (
        <form onSubmit={copy} className="flex flex-wrap items-center gap-2">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value.toLowerCase())}
            aria-label={`Name for the copy of ${entry.name}`}
            placeholder="new-workflow-name"
            maxLength={40}
            autoComplete="off"
            spellCheck={false}
            className="h-9 max-w-xs font-mono"
            autoFocus
          />
          <Button type="submit" size="sm" disabled={busy || !NAME.test(name)}>
            Create copy
          </Button>
          <span className="text-xs text-muted-foreground">Lowercase letters, digits and hyphens.</span>
        </form>
      )}
      {diff !== undefined && <Diff text={diff} />}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </li>
  );
}

/** Built-in workflows are read only. Copy one to your folder to change it. */
export function WorkflowList() {
  const [entries, setEntries] = useState<WorkflowListEntry[]>();
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  // Read once and again after a copy or delete: each read asks yak to inspect every workflow, so it is not polled.
  useEffect(() => {
    let live = true;
    fetch("/workflows.json", { cache: "no-store", headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? (res.json() as Promise<{ workflows: WorkflowListEntry[] }>) : Promise.reject(new Error(String(res.status)))))
      .then((body) => live && (setEntries(body.workflows), setFailed(false)))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [tick]);
  return (
    <section aria-label="Workflows" className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <header>
        <h3 className="text-base font-semibold">Workflows</h3>
        <p className="text-sm text-muted-foreground">Pick one when you add a job. Copy a built-in one to change it.</p>
      </header>
      {failed && <p role="alert" className="text-sm text-destructive">Could not read the workflows.</p>}
      {!entries && !failed && <p role="status" className="text-sm text-muted-foreground">Reading workflows…</p>}
      {entries && (
        <ul className="flex flex-col gap-2">
          {entries.map((entry, index) => (
            <Row key={`${entry.source}-${entry.name}-${index}`} entry={entry} reload={reload} />
          ))}
        </ul>
      )}
    </section>
  );
}
