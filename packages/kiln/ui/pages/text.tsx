import { useEffect, useState } from "react";
import { BackToPipeline } from "@/components/job-head";
import { Rendered } from "@/components/rendered";
import { Button } from "@/components/ui/button";

/** `/jobs/:id/spec`, `/log` and `/findings`: one text file of the job, as is. */
export function TextPage({ jobId, kind }: { jobId: string; kind: "spec" | "log" | "findings" }) {
  const [state, setState] = useState<{ title: string; text: string; html?: string } | { error: string }>();
  const [source, setSource] = useState(false);
  useEffect(() => {
    let live = true;
    void fetch(`/api/jobs/${encodeURIComponent(jobId)}/text/${kind}`, { cache: "no-store", headers: { Accept: "application/json" } })
      .then(async (res) => {
        const out = (await res.json()) as { title?: string; text?: string; html?: string; error?: string };
        if (!live) return;
        setState(res.ok && out.title !== undefined && out.text !== undefined ? { title: out.title, text: out.text, ...(out.html ? { html: out.html } : {}) } : { error: out.error ?? "Could not load this file." });
      })
      .catch(() => live && setState({ error: "Could not load this file." }));
    return () => {
      live = false;
    };
  }, [jobId, kind]);
  useEffect(() => {
    document.title = state && "title" in state ? `${state.title} · Kiln` : "Kiln";
  }, [state]);
  return (
    <div className="flex max-w-5xl flex-col gap-3 p-6">
      <BackToPipeline />
      {!state ? (
        <p role="status" className="text-sm text-muted-foreground">Loading…</p>
      ) : "error" in state ? (
        <p role="alert" className="text-sm">{state.error}</p>
      ) : (
        <>
          <h1 className="break-words text-xl font-semibold">{state.title}</h1>
          {state.html && (
            <div className="flex gap-2" role="group" aria-label="View">
              <Button size="sm" variant={source ? "outline" : "secondary"} aria-pressed={!source} onClick={() => setSource(false)}>Read</Button>
              <Button size="sm" variant={source ? "secondary" : "outline"} aria-pressed={source} onClick={() => setSource(true)}>Markdown source</Button>
            </div>
          )}
          {state.html && !source ? (
            <article className="rounded-lg border bg-card p-6 sm:p-8">
              <Rendered html={state.html} prose />
            </article>
          ) : (
            <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border bg-card p-4 font-mono text-xs">{state.text}</pre>
          )}
        </>
      )}
    </div>
  );
}
