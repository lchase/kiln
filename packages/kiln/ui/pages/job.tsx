import { ArrowLeft, Copy, ExternalLink } from "lucide-react";
import { useEffect } from "react";
import { GateActions } from "@/components/gate-actions";
import { Changes, Result, Section, Steps, Timeline } from "@/components/job-body";
import { SideRail } from "@/components/job-side";
import { PhaseChain } from "@/components/phase-chain";
import { Rendered } from "@/components/rendered";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { usePoll } from "@/hooks/use-poll";
import type { JobPageView } from "@/lib/types";
import { ago } from "@/lib/time";
import { cn } from "@/lib/utils";

const TONE: Record<string, string> = {
  running: "text-live",
  queued: "text-muted-foreground",
  "needs-you": "text-human",
  failed: "text-destructive",
  done: "text-pass",
};

function Copyable({ value, label }: { value: string; label: string }) {
  return (
    <button
      type="button"
      title={label}
      onClick={() => void navigator.clipboard?.writeText(value)}
      className="inline-flex max-w-full items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-xs hover:bg-accent"
    >
      <span className="truncate">{value}</span>
      <Copy className="size-3 shrink-0" aria-hidden="true" />
    </button>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="w-12 shrink-0 text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function Card({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <h2 className="text-sm font-semibold">{label}</h2>
      {children}
    </section>
  );
}

/** The top half of a job: its header and details, what to do about it, its steps, and what is happening or went wrong. */
export function JobPage({ jobId }: { jobId: string }) {
  const { data, failed, refresh } = usePoll<JobPageView>(`/api/jobs/${encodeURIComponent(jobId)}/page`);
  useEffect(() => {
    document.title = data ? `${data.title} · Kiln` : "Kiln";
  }, [data]);
  if (!data) {
    return <p role="status" className="p-6 text-sm text-muted-foreground">{failed ? "Could not load this job." : "Loading…"}</p>;
  }
  const { facts, actions } = data;
  const header = { ...actions, approve: !data.decision && actions.approve, reject: !data.decision && actions.reject, revise: !data.decision && actions.revise, retry: false };
  const leave = (removed: boolean) => (removed ? void (location.href = "/") : refresh());
  return (
    <div className="flex max-w-7xl flex-col gap-4 p-6">
      <header className="flex flex-col gap-3">
        <Button asChild variant="ghost" size="sm" className="self-start">
          <a href="/">
            <ArrowLeft aria-hidden="true" />
            Pipeline
          </a>
        </Button>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 break-words text-xl font-semibold">{data.title}</h1>
          <Badge variant="outline" className={cn(TONE[data.tone])}>{data.stateWord}</Badge>
          {data.held && <Badge variant="outline">Held</Badge>}
        </div>
        <div className="flex flex-col gap-2 rounded-lg border bg-card p-3">
          <Fact label="Where">
            <a className="text-sm underline" href={`/repos/${encodeURIComponent(facts.repo)}`}>{facts.repo}</a>
            <Badge variant="secondary">{facts.workflow}</Badge>
            {facts.pr && (
              <Button asChild size="sm">
                <a href={facts.pr.href} target="_blank" rel="noopener">
                  {facts.pr.number ? `Open PR #${facts.pr.number}` : "Open PR"}
                  <ExternalLink aria-hidden="true" />
                </a>
              </Button>
            )}
          </Fact>
          {(facts.since || facts.attempt || facts.cost) && (
            <Fact label="Run">
              {facts.since && <span>started {ago(facts.since)}</span>}
              {facts.attempt && <span>attempt {facts.attempt.n} of {facts.attempt.max}</span>}
              {facts.cost && <span>{facts.cost}</span>}
              {facts.costPartial && <span className="text-xs text-muted-foreground" title="The steps' costs do not add up to this total">partial</span>}
            </Fact>
          )}
          <Fact label="Ids">
            <Copyable value={data.jobId} label="Copy job id" />
            {facts.branch && <Copyable value={facts.branch} label="Copy branch" />}
          </Fact>
        </div>
        {data.askHtml && <Rendered html={data.askHtml} />}
        {data.reason && <p className="break-words text-sm">{data.reason}</p>}
        {data.launchFix && (
          <p className="text-sm">
            <a className="underline" href={`/settings/repos?${new URLSearchParams({ repo: data.launchFix.repo, field: data.launchFix.field })}`}>
              Edit {data.launchFix.repo} in Settings
            </a>
          </p>
        )}
        <GateActions jobId={data.jobId} flags={header} done={leave} />
      </header>

      {data.progress && (
        <section aria-label="Progress" className="flex flex-col gap-2 rounded-lg border p-3">
          <PhaseChain groups={data.progress.groups} />
          {data.progress.outcome && <p className="text-sm text-muted-foreground">{data.progress.outcome}</p>}
        </section>
      )}

      {data.decision && (
        <Card label="Your decision">
          {data.decision.verdicts.length > 0 && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              {data.decision.verdicts.map((v) => (
                <div key={v.label} className="contents">
                  <dt className="text-muted-foreground">{v.label}</dt>
                  <dd className="break-words">{v.verdict}</dd>
                </div>
              ))}
            </dl>
          )}
          <Rendered html={data.decision.html} />
          <GateActions
            jobId={data.jobId}
            flags={{ approve: actions.approve, reject: actions.reject, revise: actions.revise }}
            done={leave}
          />
        </Card>
      )}

      {data.failure && (
        <Card label="What went wrong">
          <p className="break-words text-sm">{data.failure.reason}</p>
          {data.failure.tag && <p className="font-mono text-xs text-muted-foreground">{data.failure.tag}</p>}
          {data.failure.step && <p className="text-xs text-muted-foreground">In the {data.failure.step} step</p>}
          <Rendered html={data.failure.detailHtml} />
          <GateActions jobId={data.jobId} flags={{ retry: data.failure.retry }} done={leave} />
        </Card>
      )}

      {data.now && (
        <section aria-label="Now" className="flex flex-col gap-1.5 rounded-lg border bg-card p-4">
          <p className="flex flex-wrap items-center gap-2 text-sm">
            {data.now.liveness.label && (
              <span className={cn(data.now.liveness.kind === "stalled" ? "text-destructive" : "text-live")}>{data.now.liveness.label}</span>
            )}
            <span className="font-medium">Now, in {data.now.step ?? "this run"}</span>
            {data.now.lastActivityAt && <span className="text-xs text-muted-foreground">last activity {ago(data.now.lastActivityAt)}</span>}
          </p>
          {data.now.note && <p className="break-words text-sm text-muted-foreground">{data.now.note}</p>}
          {data.now.command && <code className="break-all rounded bg-muted px-2 py-1 font-mono text-xs">{data.now.command}</code>}
        </section>
      )}

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-3">
          <Steps body={data.body} />
          {data.body.result && (
            <Section id="result" title="Result">
              <Result result={data.body.result} />
            </Section>
          )}
          <Section id="changes" title="Diff" open={Boolean(data.decision)}>
            <Changes jobId={data.jobId} changes={data.body.changes} />
          </Section>
          <Section id="timeline" title="Event history">
            <Timeline runs={data.body.timeline} />
          </Section>
        </div>
        <SideRail side={data.body.side} />
      </div>
    </div>
  );
}
