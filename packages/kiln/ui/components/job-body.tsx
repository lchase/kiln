import { useState } from "react";
import { Rendered } from "@/components/rendered";
import { Badge } from "@/components/ui/badge";
import type { DiffFileRow, JobBody } from "@/lib/types";
import { cn } from "@/lib/utils";

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function Section({ id, title, open, children }: { id: string; title: string; open?: boolean; children: React.ReactNode }) {
  return (
    <details id={id} open={open || undefined} className="group rounded-lg border bg-card">
      <summary className="cursor-pointer select-none px-4 py-3 text-sm font-semibold">{title}</summary>
      <div className="flex flex-col gap-3 border-t p-4">{children}</div>
    </details>
  );
}

function Name({ label, href }: { label: string; href?: string }) {
  return href ? (
    <a className="font-medium underline-offset-2 hover:underline" href={href}>
      {label}
    </a>
  ) : (
    <span className="font-medium">{label}</span>
  );
}

/** The running step with its activity so far, then every other step as one table row. */
export function Steps({ body }: { body: JobBody }) {
  const { open, steps } = body;
  if (!open && steps.length === 0) return <p className="text-sm text-muted-foreground">No step has started yet.</p>;
  return (
    <div className="flex flex-col gap-3">
      {open && (
        <section aria-labelledby={`step-${open.id}`} className="flex flex-col gap-2 rounded-lg border bg-card p-4">
          <header className="flex flex-wrap items-baseline gap-x-3">
            <h2 id={`step-${open.id}`} className="text-sm">
              <Name label={open.label} href={open.href} />
            </h2>
            <span className="text-xs text-muted-foreground">{open.bits.join(", ")}</span>
          </header>
          <ol aria-label={`${open.label} activity`} className="flex max-h-72 flex-col gap-0.5 overflow-y-auto font-mono text-xs">
            {open.events.length === 0 && <li className="text-muted-foreground">No session output yet.</li>}
            {open.events.map((event, index) => (
              <li key={`${event.at}-${index}`} className={cn("flex gap-2", event.kind === "command" && "text-foreground", event.kind !== "command" && "text-muted-foreground")}>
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
        </section>
      )}
      {steps.length > 0 && (
        <section aria-label="Steps" className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-normal">Step</th>
                <th scope="col" className="px-3 py-2 text-right font-normal">Time</th>
                <th scope="col" className="px-3 py-2 text-right font-normal">Cost</th>
                <th scope="col" className="px-3 py-2 font-normal">Model</th>
                <th scope="col" className="px-3 py-2"><span className="sr-only">Output</span></th>
              </tr>
            </thead>
            <tbody>
              {steps.map((step) => (
                <tr key={step.id} id={`step-${step.id}`} className="border-t align-top">
                  <th scope="row" className="px-3 py-2 font-normal">
                    <Name label={step.label} href={step.href} />
                    {step.round !== undefined && <span className="ml-2 text-xs text-muted-foreground">round {step.round}</span>}
                    {step.verdict && <Badge variant="outline" className="ml-2">{step.verdict}</Badge>}
                  </th>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{step.time}</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {step.cost}
                    {step.rounds && <span className="block text-xs text-muted-foreground">{step.rounds}</span>}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs">{step.model}</td>
                  <td className="whitespace-nowrap px-3 py-2">{step.produced && <a className="underline" href={step.produced.href}>{step.produced.label}</a>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

const SEVERITY_ORDER = ["critical", "high", "medium", "low", "info"];

export function Result({ result }: { result: NonNullable<JobBody["result"]> }) {
  const groups = new Map<string, NonNullable<typeof result.findings>>();
  for (const finding of result.findings ?? []) groups.set(finding.severity, [...(groups.get(finding.severity) ?? []), finding]);
  const severities = [...groups.keys()].sort((a, b) => (SEVERITY_ORDER.indexOf(a) + 1 || 99) - (SEVERITY_ORDER.indexOf(b) + 1 || 99));
  return (
    <>
      {result.pr && (
        <p className="text-sm">
          {result.pr.href ? <a className="underline" href={result.pr.href}>{result.pr.label}</a> : result.pr.label}
          {result.pr.sha && <code className="ml-2 font-mono text-xs">{result.pr.sha}</code>}
        </p>
      )}
      {result.verdict && <p className="text-sm font-medium">{result.verdict}</p>}
      {result.html && <Rendered html={result.html} />}
      {result.notes.length > 0 && (
        <ul className="list-disc pl-5 text-sm">
          {result.notes.map((note, index) => <li key={index}>{note}</li>)}
        </ul>
      )}
      {result.findings && (result.findings.length === 0 ? (
        <p className="text-sm text-muted-foreground">No findings.</p>
      ) : (
        severities.map((severity) => (
          <section key={severity} className="flex flex-col gap-1">
            <h3 className="text-sm font-semibold">{severity}</h3>
            <ul className="flex flex-col gap-1 text-sm">
              {groups.get(severity)?.map((finding, index) => (
                <li key={index} className="flex flex-col gap-0.5">
                  {finding.file && <code className="font-mono text-xs">{finding.line !== undefined ? `${finding.file}:${finding.line}` : finding.file}</code>}
                  <span className="break-words">{finding.comment}</span>
                </li>
              ))}
            </ul>
          </section>
        ))
      ))}
      {result.raw && (
        <details>
          <summary className="cursor-pointer text-sm">Raw output</summary>
          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap rounded bg-muted p-2 font-mono text-xs">{result.raw}</pre>
        </details>
      )}
    </>
  );
}

function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="shrink-0 font-mono text-xs">
      <span className="text-pass">+{added}</span> <span className="text-destructive">-{removed}</span>
    </span>
  );
}

/** One file of the diff. The patch is fetched the first time the row opens. */
function DiffFile({ jobId, file }: { jobId: string; file: DiffFileRow }) {
  const [lines, setLines] = useState<string[]>();
  const [note, setNote] = useState<string>();
  const [loading, setLoading] = useState(false);
  const load = async () => {
    if (lines || loading) return;
    setLoading(true);
    setNote(undefined);
    try {
      const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/diff?path=${encodeURIComponent(file.path)}`, { cache: "no-store", headers: { Accept: "application/json" } });
      const out = (await res.json()) as { patch?: string; truncated?: boolean; error?: string };
      if (!res.ok) throw new Error(out.error ?? "Could not load the diff.");
      if (!out.patch || !out.patch.includes("@@")) {
        setNote("No textual changes (binary file or mode change only).");
        return;
      }
      // The path is in the row already: skip the "diff --git / index / --- / +++" header.
      const all = out.patch.split("\n");
      setLines(all.slice(Math.max(0, all.findIndex((line) => line.startsWith("@@")))));
      if (out.truncated) setNote("Showing the first lines only. The rest is in the branch.");
    } catch (error) {
      setNote(error instanceof Error ? error.message : "Could not load the diff.");
    } finally {
      setLoading(false);
    }
  };
  return (
    <details onToggle={(event) => event.currentTarget.open && void load()}>
      <summary className="flex cursor-pointer items-center justify-between gap-2 py-1">
        <span className="min-w-0 flex-1 break-all font-mono text-xs">{file.path}</span>
        <Counts added={file.added} removed={file.removed} />
      </summary>
      <div role="region" aria-label={`Diff of ${file.path}`} className="my-1 overflow-x-auto rounded border font-mono text-xs leading-5">
        {loading && <div className="px-2 text-muted-foreground">Loading diff...</div>}
        {lines?.map((line, index) => (
          <span
            key={index}
            className={cn("block min-w-max whitespace-pre px-2", line.startsWith("@@") ? "bg-muted text-muted-foreground" : line.startsWith("+") ? "text-pass" : line.startsWith("-") ? "text-destructive" : "")}
          >
            {line || " "}
          </span>
        ))}
        {note && <div className="px-2 text-muted-foreground">{note}</div>}
      </div>
    </details>
  );
}

export function Changes({ jobId, changes }: { jobId: string; changes: JobBody["changes"] }) {
  return (
    <>
      <p className="text-sm">
        {changes.branch ? <><span className="text-muted-foreground">Branch</span> <code className="font-mono text-xs">{changes.branch}</code></> : <span className="text-muted-foreground">No branch yet.</span>}
      </p>
      {changes.base && <p className="text-sm"><span className="text-muted-foreground">Base</span> <code className="font-mono text-xs">{changes.base}</code></p>}
      {changes.pr && <p className="text-sm">{changes.pr.href ? <a className="underline" href={changes.pr.href} target="_blank" rel="noopener">{changes.pr.label}</a> : changes.pr.label}</p>}
      {changes.diffStat?.html && <Rendered html={changes.diffStat.html} />}
      {changes.diffStat?.text && <pre className="overflow-x-auto whitespace-pre-wrap rounded bg-muted p-2 font-mono text-xs">{changes.diffStat.text}</pre>}
      {changes.files.length > 0 && (
        <div className="flex flex-col">
          <h3 className="text-sm font-semibold">Files</h3>
          {changes.files.map((file) => <DiffFile key={file.path} jobId={jobId} file={file} />)}
        </div>
      )}
      <h3 className="text-sm font-semibold">Commits</h3>
      {changes.commits.length === 0 ? (
        <p className="text-sm text-muted-foreground">{changes.unavailable ?? "No commits read for this branch."}</p>
      ) : (
        <ul className="flex flex-col gap-1 text-sm">
          {changes.commits.map((commit) => (
            <li key={commit.sha}>
              <code className="font-mono text-xs">{commit.sha}</code> {commit.subject}
              {commit.round !== undefined && <span className="ml-2 text-xs text-muted-foreground">Kiln-Round {commit.round}</span>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function Timeline({ runs }: { runs: JobBody["timeline"] }) {
  if (runs.length === 0) return <p className="text-sm text-muted-foreground">No events.</p>;
  return (
    <>
      {runs.map((run, index) => (
        <section key={`${run.label}-${index}`} className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">{run.label}</h3>
          <ol className="flex flex-col gap-0.5 text-sm">
            {run.entries.map((entry, at) => (
              <li key={at} className="flex flex-wrap gap-x-3">
                <time className="shrink-0 text-xs text-muted-foreground" dateTime={entry.ts}>{new Date(entry.ts).toLocaleString()}</time>
                <span className="min-w-0 break-words">{entry.summary}</span>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </>
  );
}
