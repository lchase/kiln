import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Rendered } from "@/components/rendered";
import { GateActions } from "@/components/gate-actions";
import { usePoll } from "@/hooks/use-poll";
import type { InboxKind, InboxPayload, InboxRow } from "@/lib/types";
import { ago } from "@/lib/time";
import { cn } from "@/lib/utils";

const KINDS: { id: InboxKind; label: string; tone: string }[] = [
  { id: "decide", label: "Decide", tone: "text-human" },
  { id: "merge", label: "Merge", tone: "text-live" },
  { id: "answer", label: "Answer", tone: "text-human" },
  { id: "stuck", label: "Stuck", tone: "text-changes" },
];
const toneOf = (kind: InboxKind) => KINDS.find((k) => k.id === kind)?.tone ?? "";
const labelOf = (kind: InboxKind) => KINDS.find((k) => k.id === kind)?.label ?? kind;

const params = () => new URLSearchParams(location.search);

function Detail({ row, done }: { row: InboxRow; done: () => void }) {
  return (
    <article aria-label={row.title} className="flex min-w-0 flex-col gap-4">
      <header>
        <h2 className="break-words text-lg font-semibold">{row.title}</h2>
        <p className="text-sm text-muted-foreground">
          {row.repo} · {row.workflow} · <a className="underline" href={`/jobs/${encodeURIComponent(row.jobId)}`}>Open the job</a>
        </p>
      </header>
      {row.recommendation && row.kind !== "decide" && (
        <p className="text-sm break-words"><strong>Suggested:</strong> {row.recommendation.verdict}. {row.recommendation.why}</p>
      )}
      {row.decision ? (
        <section aria-label="Your decision" className="flex flex-col gap-3">
          <h3 className="text-sm font-semibold">Your decision</h3>
          {row.decision.verdicts.length > 0 && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              {row.decision.verdicts.map((v) => (
                <div key={v.label} className="contents">
                  <dt className="text-muted-foreground">{v.label}</dt>
                  <dd className="break-words">{v.verdict}</dd>
                </div>
              ))}
            </dl>
          )}
          <Rendered html={row.decision.html} />
        </section>
      ) : row.failure ? (
        <section aria-label="What went wrong" className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">What went wrong</h3>
          <p className="break-words text-sm">{row.reason}</p>
          {row.failure.tag && <p className="font-mono text-xs text-muted-foreground">{row.failure.tag}</p>}
          {row.failure.step && <p className="text-xs text-muted-foreground">In the {row.failure.step} step</p>}
          <Rendered html={row.failure.detailHtml} />
        </section>
      ) : (
        <section aria-label="Waiting on you" className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">Waiting on you</h3>
          <p className="break-words text-sm">{row.reason}</p>
          {row.pr && (
            <p className="text-sm">
              <a className="underline" href={row.pr.href} target="_blank" rel="noopener">
                Open the pull request{row.pr.number !== undefined ? ` #${row.pr.number}` : ""}
              </a>
            </p>
          )}
        </section>
      )}
      <GateActions
        jobId={row.jobId}
        flags={{ approve: row.decision?.approve, reject: row.decision?.reject, revise: row.decision?.revise, retry: row.failure?.retry }}
        done={() => done()}
      />
    </article>
  );
}

/** The Inbox: everything waiting on a person, most blocking first, with the open item beside it. */
export function InboxPage() {
  const { data, failed, refresh } = usePoll<InboxPayload>("/api/inbox");
  const [kind, setKind] = useState<InboxKind | "">(() => (KINDS.find((k) => k.id === params().get("kind"))?.id ?? ""));
  const [jobId, setJobId] = useState(() => params().get("job") ?? "");
  const shown = useMemo(() => (data?.items ?? []).filter((item) => !kind || item.kind === kind), [data, kind]);
  const open = shown.find((item) => item.jobId === jobId) ?? shown[0];

  const go = useCallback((nextKind: InboxKind | "", nextJob: string) => {
    setKind(nextKind);
    setJobId(nextJob);
    const query = new URLSearchParams();
    if (nextKind) query.set("kind", nextKind);
    if (nextJob) query.set("job", nextJob);
    history.replaceState(null, "", query.size ? `/inbox?${query}` : "/inbox");
  }, []);

  // j and k step through the list, like on the old page.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.metaKey || event.ctrlKey || event.altKey || target?.matches("input, textarea, select") || target?.isContentEditable) return;
      if (event.key !== "j" && event.key !== "k") return;
      const at = open ? shown.indexOf(open) : -1;
      const next = shown[Math.min(shown.length - 1, Math.max(0, at + (event.key === "j" ? 1 : -1)))];
      if (next) go(kind, next.jobId);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shown, open, kind, go]);

  return (
    <div className="flex flex-col gap-4 p-6">
      <header>
        <h1 className="text-xl font-semibold">Inbox</h1>
        <p className="text-sm text-muted-foreground">What is waiting on you, with the jobs it holds up first.</p>
      </header>
      {failed && !data && <p role="alert" className="text-sm text-destructive">Could not load the Inbox.</p>}
      <nav aria-label="Filter by kind" className="flex flex-wrap gap-1">
        {[{ id: "" as const, label: "All" }, ...KINDS].map((k) => (
          <Button
            key={k.id || "all"}
            size="sm"
            variant={kind === k.id ? "secondary" : "ghost"}
            aria-current={kind === k.id ? "page" : undefined}
            onClick={() => go(k.id, "")}
          >
            {k.label}
            <Badge variant="outline">{data?.counts[k.id || "all"] ?? 0}</Badge>
          </Button>
        ))}
      </nav>
      {data && shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">{kind ? "Nothing of this kind is waiting on you." : "Nothing is waiting on you."}</p>
      ) : (
        <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(18rem,26rem)_1fr]">
          <ol aria-label="Waiting on you" className="flex min-w-0 flex-col divide-y rounded-lg border">
            {shown.map((item) => (
              <li key={item.jobId}>
                <a
                  href={`/inbox?${new URLSearchParams({ ...(kind ? { kind } : {}), job: item.jobId })}`}
                  aria-current={item === open ? "true" : undefined}
                  onClick={(event) => {
                    event.preventDefault();
                    go(kind, item.jobId);
                  }}
                  className={cn("flex min-w-0 flex-col gap-1 px-4 py-3 no-underline hover:bg-accent", item === open && "bg-accent")}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Badge variant="outline" className={cn("shrink-0", toneOf(item.kind))}>{labelOf(item.kind)}</Badge>
                    <span className="min-w-0 break-words font-medium">{item.title}</span>
                  </span>
                  <span className="break-words text-sm text-muted-foreground">{item.reason}</span>
                  {item.recommendation && <span className="break-words text-sm">{item.recommendation.why}</span>}
                  <span className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                    <span>{item.repo}</span>
                    {item.unblocks > 0 && <span>holds up {item.unblocks} {item.unblocks === 1 ? "job" : "jobs"}</span>}
                    <span>{ago(item.since)}</span>
                  </span>
                </a>
              </li>
            ))}
          </ol>
          <section aria-label="Detail" className="min-w-0">{open && <Detail row={open} done={refresh} />}</section>
        </div>
      )}
    </div>
  );
}
