import { Badge } from "@/components/ui/badge";
import { usePoll } from "@/hooks/use-poll";
import type { DayReportDoc } from "@/lib/types";
import { ago, dollars } from "@/lib/time";
import { Big, Interventions, Muted, Stat } from "@/pages/stats";

/** The Today report: spend, what ran, and what needed a person. */
export function TodayPage() {
  const { data, failed } = usePoll<DayReportDoc>("/api/report");
  return (
    <div className="flex flex-col gap-4 p-6">
      <header className="flex items-baseline gap-4">
        <h1 className="text-xl font-semibold">Today</h1>
        {data && <p className="text-xs text-muted-foreground">{data.day}</p>}
      </header>
      {failed && !data && <p role="alert" className="text-sm text-destructive">Could not load the report.</p>}
      {data && (
        <>
          <div className="grid gap-4 md:grid-cols-3">
            <Stat title="Spend"><Big>{dollars(data.spend.usd)}</Big><Muted>of {data.spend.cap === null ? "no cap" : dollars(data.spend.cap)}</Muted></Stat>
            <Stat title="Runs"><Big>{data.runs.length}</Big></Stat>
            <Stat title="Interventions"><Interventions total={data.interventions.total} rows={data.interventions.rows} reasons={false} /></Stat>
          </div>
          <Stat title="What ran">
            {data.runs.length === 0 ? (
              <p className="text-muted-foreground">Nothing ran today.</p>
            ) : (
              <ul className="flex flex-col divide-y">
                {data.runs.map((run) => (
                  <li key={`${run.jobId}-${run.at}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                    <a className="break-words underline" href={`/jobs/${encodeURIComponent(run.jobId)}`}>{run.title}</a>
                    <Badge variant={run.outcome === "failed" ? "destructive" : "outline"}>{run.outcome}</Badge>
                    <span className="text-xs text-muted-foreground">
                      {run.repo}{run.failureClass ? ` · ${run.failureClass}` : ""}{run.usd === null ? "" : ` · ${dollars(run.usd)}`}
                    </span>
                    <span className="text-xs text-muted-foreground">{ago(run.at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Stat>
        </>
      )}
    </div>
  );
}
