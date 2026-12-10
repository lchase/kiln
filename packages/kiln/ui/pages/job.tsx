import { useEffect, useRef, useState } from "react";
import { GateActions } from "@/components/gate-actions";
import { BackToPipeline, FactsCard, StateBadges } from "@/components/job-head";
import { Changes, Result, Section, Steps, Timeline } from "@/components/job-body";
import { JobTabs, RawLog } from "@/components/job-tabs";
import { SideRail } from "@/components/job-side";
import { PhaseChain } from "@/components/phase-chain";
import { Rendered } from "@/components/rendered";
import { usePoll } from "@/hooks/use-poll";
import type { JobPageView } from "@/lib/types";
import { ago } from "@/lib/time";
import { tabFromUrl, type JobTab } from "@/lib/job-tabs";
import { markSeen, readSeen } from "@/lib/seen";
import { cn } from "@/lib/utils";

function Card({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <h2 className="text-sm font-semibold">{label}</h2>
      {children}
    </section>
  );
}

const NOW_LOOK: Record<string, { border: string; chip: string; word: string }> = {
  working: { border: "border-live/60", chip: "bg-live text-background", word: "Running" },
  quiet: { border: "border-changes/70", chip: "bg-changes text-background", word: "Quiet" },
  stalled: { border: "border-destructive/70", chip: "bg-destructive text-white", word: "Stalled" },
};

/** The running step in one strip: its state, what it is doing, and where it sits in the workflow. */
function NowStrip({ now }: { now: NonNullable<JobPageView["now"]> }) {
  const look = NOW_LOOK[now.liveness.kind] ?? NOW_LOOK.working!;
  const where = [now.step, now.progress && `step ${now.progress.index} of ${now.progress.total}`, now.progress?.elapsed].filter(Boolean).join(" · ");
  return (
    <section aria-label="Now" className={cn("flex flex-col gap-2 rounded-lg border bg-card px-4 py-3", look.border)}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className={cn("rounded px-2 py-0.5 font-mono text-[11px] font-medium uppercase tracking-wider", look.chip)}>{now.liveness.label ?? look.word}</span>
        <strong className="min-w-0 flex-1 basis-72 break-words text-[15px] font-medium">{now.note ?? `Working in ${now.step ?? "this run"}`}</strong>
        <span className="text-xs text-muted-foreground">
          {where}
          {now.lastActivityAt && ` · last activity ${ago(now.lastActivityAt)}`}
        </span>
      </div>
      {now.command && <code className="break-all rounded bg-muted px-2 py-1 font-mono text-xs">{now.command}</code>}
    </section>
  );
}

const tabsOf = (hasLog: boolean): JobTab[] => (hasLog ? ["activity", "changes", "log"] : ["activity", "changes"]);

/** The top half of a job: its header and details, what to do about it, its steps, and what is happening or went wrong. */
export function JobPage({ jobId }: { jobId: string }) {
  const { data, failed, refresh } = usePoll<JobPageView>(`/api/jobs/${encodeURIComponent(jobId)}/page`);
  const [unseen, setUnseen] = useState(0);
  const [picked, setPicked] = useState<JobTab>();
  const loaded = data !== undefined;
  const latestNow = useRef<string | undefined>(undefined);
  latestNow.current = data?.latest;
  // Once per visit: count what changed since this job was last opened, then remember where it is now.
  useEffect(() => {
    if (!loaded) return;
    let live = true;
    const seen = readSeen();
    const params = new URLSearchParams();
    for (const [id, at] of Object.entries(seen)) params.append("seen", `${id}|${at}`);
    void fetch(`/api/unseen?${params}`, { cache: "no-store", headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? (res.json() as Promise<{ jobs?: { jobId: string; count: number }[] }>) : undefined))
      .then((out) => live && setUnseen(out?.jobs?.find((row) => row.jobId === jobId)?.count ?? 0))
      .catch(() => undefined);
    if (latestNow.current) markSeen(jobId, latestNow.current);
    return () => {
      live = false;
    };
  }, [jobId, loaded]);
  useEffect(() => {
    document.title = data ? `${data.title} · Kiln` : "Kiln";
  }, [data]);
  const hasLog = data?.body.side.links.some((link) => link.href.endsWith("/log")) ?? false;
  const tabs = tabsOf(hasLog);
  // `?tab=changes` and `#changes` open that tab, now and when a link on the page points at it.
  useEffect(() => {
    const named = () => {
      const tab = tabFromUrl(location.search, location.hash, tabsOf(hasLog));
      if (!tab) return;
      setPicked(tab);
      document.getElementById(tab)?.scrollIntoView();
    };
    named();
    window.addEventListener("hashchange", named);
    return () => window.removeEventListener("hashchange", named);
  }, [hasLog, loaded]);
  if (!data) {
    return <p role="status" className="p-6 text-sm text-muted-foreground">{failed ? "Could not load this job." : "Loading…"}</p>;
  }
  const { facts, actions } = data;
  // A job at its gate opens on the diff, since that is what you are there to read.
  const tab = picked && tabs.includes(picked) ? picked : data.decision ? "changes" : "activity";
  const files = data.body.changes.files.length;
  const header = { ...actions, approve: !data.decision && actions.approve, reject: !data.decision && actions.reject, revise: !data.decision && actions.revise, retry: false };
  const leave = (removed: boolean) => (removed ? void (location.href = "/") : refresh());
  return (
    <div className="flex max-w-7xl flex-col gap-4 p-6">
      <header className="flex flex-col gap-3">
        <BackToPipeline />
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 break-words text-2xl font-semibold tracking-tight">{data.title}</h1>
          <StateBadges tone={data.tone} stateWord={data.stateWord} held={data.held} />
        </div>
        <FactsCard jobId={data.jobId} facts={facts} />
        {unseen > 0 && (
          <p role="status" className="text-xs text-muted-foreground">
            {unseen === 1 ? "1 change since you last looked" : `${unseen} changes since you last looked`}
          </p>
        )}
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

      {data.now && <NowStrip now={data.now} />}

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-3">
          <JobTabs
            value={tab}
            onChange={setPicked}
            panels={[
              { tab: "activity", body: <Steps body={data.body} /> },
              { tab: "changes", ...(files > 0 ? { badge: String(files) } : {}), body: <Changes jobId={data.jobId} changes={data.body.changes} /> },
              ...(hasLog ? [{ tab: "log" as const, body: <RawLog jobId={data.jobId} /> }] : []),
            ]}
          />
          {data.body.result && (
            <Section id="result" title="Result">
              <Result result={data.body.result} />
            </Section>
          )}
          <Section id="timeline" title="Event history">
            <Timeline runs={data.body.timeline} />
          </Section>
        </div>
        <SideRail side={data.body.side} cost={data.body.costParts} {...(data.now || actions.revise ? { noteJobId: data.jobId } : {})} />
      </div>
    </div>
  );
}
