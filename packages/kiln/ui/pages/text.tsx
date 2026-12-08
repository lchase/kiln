import { useEffect, useState } from "react";
import { BackToPipeline } from "@/components/job-head";

/** `/jobs/:id/spec`, `/log` and `/findings`: one text file of the job, as is. */
export function TextPage({ jobId, kind }: { jobId: string; kind: "spec" | "log" | "findings" }) {
  const [state, setState] = useState<{ title: string; text: string } | { error: string }>();
  useEffect(() => {
    let live = true;
    void fetch(`/api/jobs/${encodeURIComponent(jobId)}/text/${kind}`, { cache: "no-store", headers: { Accept: "application/json" } })
      .then(async (res) => {
        const out = (await res.json()) as { title?: string; text?: string; error?: string };
        if (!live) return;
        setState(res.ok && out.title !== undefined && out.text !== undefined ? { title: out.title, text: out.text } : { error: out.error ?? "Could not load this file." });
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
          <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border bg-card p-4 font-mono text-xs">{state.text}</pre>
        </>
      )}
    </div>
  );
}
