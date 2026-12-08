import { Check } from "lucide-react";
import { useEffect } from "react";
import { BackToPipeline, FactsCard, StateBadges } from "@/components/job-head";
import { LiveFeed } from "@/components/live-feed";
import { Rendered } from "@/components/rendered";
import { usePoll } from "@/hooks/use-poll";
import type { StepNavRow, StepPageView, StepResultView } from "@/lib/types";
import { cn } from "@/lib/utils";

const NAV_TEXT: Record<StepNavRow["state"], string> = {
  done: "text-pass",
  running: "text-live",
  failed: "text-destructive",
  skipped: "text-muted-foreground",
  pending: "text-muted-foreground",
};

function NavRow({ row }: { row: StepNavRow }) {
  const mark =
    row.state === "done" ? (
      <Check className="size-3.5 shrink-0 text-pass" aria-hidden="true" />
    ) : row.state === "running" ? (
      <span className="size-2 shrink-0 animate-pulse rounded-full bg-live" aria-hidden="true" />
    ) : (
      <span className="size-2 shrink-0 rounded-full border border-muted-foreground/50" aria-hidden="true" />
    );
  const inner = (
    <>
      {mark}
      <span className="min-w-0 flex-1 truncate">{row.label}</span>
      <span className="text-xs text-muted-foreground">{row.note}</span>
    </>
  );
  const cls = cn("flex items-center gap-2 rounded px-2 py-1 text-sm", NAV_TEXT[row.state], row.current && "bg-accent");
  return (
    <li>
      {row.href ? (
        <a className={cn(cls, "hover:bg-accent")} href={row.href} aria-current={row.current ? "page" : undefined}>{inner}</a>
      ) : (
        <span className={cls}>{inner}</span>
      )}
    </li>
  );
}

function StepNav({ data }: { data: StepPageView }) {
  const id = encodeURIComponent(data.jobId);
  return (
    <nav aria-label="Steps" className="flex flex-col gap-2 text-sm">
      <ol className="flex flex-col gap-0.5">
        {data.nav.map((item) =>
          item.kind === "step" ? (
            <NavRow key={item.id} row={item} />
          ) : (
            <li key={item.label}>
              <span id="step-group-reviews" className="px-2 text-xs font-semibold uppercase text-muted-foreground">{item.label}</span>
              <ol aria-labelledby="step-group-reviews" className="flex flex-col gap-0.5 pl-3">
                {item.rows.map((row) => <NavRow key={row.id} row={row} />)}
              </ol>
            </li>
          ),
        )}
      </ol>
      <p className="flex flex-col gap-1 border-t pt-2 text-xs">
        <a className="underline" href={`/jobs/${id}#changes`}>Changes so far, {data.changesCount === 1 ? "1 file" : `${data.changesCount} files`}</a>
        <a className="underline" href={`/jobs/${id}#timeline`}>Event history</a>
      </p>
    </nav>
  );
}

function Prose({ heading, html }: { heading: string; html: string }) {
  return (
    <>
      <h3 className="text-sm font-semibold">{heading}</h3>
      {html ? <Rendered html={html} /> : <p className="text-sm text-muted-foreground">Empty.</p>}
    </>
  );
}

function Fact({ term, value }: { term: string; value: string }) {
  return (
    <dl className="text-sm">
      <div className="flex gap-3">
        <dt className="text-muted-foreground">{term}</dt>
        <dd className="break-words">{value}</dd>
      </div>
    </dl>
  );
}

function StepResult({ result }: { result: StepResultView }) {
  switch (result.kind) {
    case "none":
      return <p className="text-sm text-muted-foreground">This step has no result to show.</p>;
    case "verify":
      return (
        <>
          <Fact term="Result" value={result.outcome} />
          <h3 className="text-sm font-semibold">Output, last 40 lines</h3>
          {result.tail ? <pre className="overflow-x-auto whitespace-pre-wrap rounded bg-muted p-2 font-mono text-xs">{result.tail}</pre> : <p className="text-sm text-muted-foreground">No output.</p>}
        </>
      );
    default: {
      const fact = result.kind === "build" ? { term: "Status", value: result.status } : result.kind === "review" ? { term: "Verdict", value: result.verdict } : result.kind === "approver" ? { term: "Decision", value: result.decision } : undefined;
      return (
        <>
          {fact && <Fact {...fact} />}
          {result.sections.map((section) => <Prose key={section.heading} {...section} />)}
        </>
      );
    }
  }
}

/** `/jobs/:id/steps/:step`: the steps as navigation, and one step's activity or result. */
export function StepPage({ jobId, stepId }: { jobId: string; stepId: string }) {
  const { data, failed } = usePoll<StepPageView>(`/api/jobs/${encodeURIComponent(jobId)}/steps/${encodeURIComponent(stepId)}`);
  const view = new URLSearchParams(location.search).get("view") === "result" ? "result" : "activity";
  useEffect(() => {
    document.title = data ? `${data.step.label} · ${data.title} · Kiln` : "Kiln";
  }, [data]);
  if (!data) {
    return <p role="status" className="p-6 text-sm text-muted-foreground">{failed ? "Could not load this step." : "Loading…"}</p>;
  }
  const here = `/jobs/${encodeURIComponent(jobId)}/steps/${encodeURIComponent(stepId)}`;
  const base = location.search.includes("ui=next") ? "?ui=next" : "";
  const link = (href: string, text: string, current: boolean) => (
    <a className={cn("rounded px-2 py-1 text-sm hover:bg-accent", current && "bg-accent font-medium")} href={href} aria-current={current ? "page" : undefined}>{text}</a>
  );
  const { step } = data;
  return (
    <div className="flex max-w-7xl flex-col gap-4 p-6">
      <header className="flex flex-col gap-3">
        <BackToPipeline />
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 break-words text-xl font-semibold">
            <a className="hover:underline" href={`/jobs/${encodeURIComponent(jobId)}${base}`}>{data.title}</a>
          </h1>
          <StateBadges tone={data.tone} stateWord={data.stateWord} held={data.held} />
        </div>
        <FactsCard jobId={data.jobId} facts={data.facts} />
      </header>
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <StepNav data={data} />
        <section aria-labelledby="step-title" className="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4">
          <header className="flex flex-wrap items-baseline gap-x-3">
            <h2 id="step-title" className="text-base font-semibold">{step.label}</h2>
            <span className="text-xs text-muted-foreground">{step.bits.join(", ")}</span>
            {step.who && <span className="text-xs text-muted-foreground">{step.who}</span>}
          </header>
          <dl className="flex gap-6 text-sm">
            <div><dt className="text-xs text-muted-foreground">Commands run</dt><dd>{step.commands}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Files edited</dt><dd>{step.files}</dd></div>
          </dl>
          <nav aria-label={`${step.label} views`} className="flex flex-wrap gap-1">
            {link(`${here}${base}`, "Activity", view === "activity")}
            {link(`${here}?view=result${base ? "&ui=next" : ""}`, "Result", view === "result")}
            {data.hasLog && <a className="rounded px-2 py-1 text-sm hover:bg-accent" href={`/jobs/${encodeURIComponent(jobId)}/log${base}`}>Raw log</a>}
          </nav>
          {view === "result" ? (
            <div className="flex flex-col gap-2"><StepResult result={data.result} /></div>
          ) : (
            <LiveFeed label={step.label} events={data.events} />
          )}
        </section>
      </div>
    </div>
  );
}
