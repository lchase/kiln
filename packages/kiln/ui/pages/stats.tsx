import type { ReactNode } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { usePoll } from "@/hooks/use-poll";
import type { LedgerRow, StatsDoc } from "@/lib/types";
import { dollars, localTime } from "@/lib/time";
import { cn } from "@/lib/utils";

const WINDOWS = [
  { id: "today", label: "Today" },
  { id: "7d", label: "7d" },
  { id: "30d", label: "30d" },
] as const;

export function Stat({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4"><CardTitle className="text-sm font-semibold">{title}</CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-1 px-4 text-sm">{children}</CardContent>
    </Card>
  );
}

export const Big = ({ children }: { children: ReactNode }) => <p className="text-3xl font-semibold tabular-nums">{children}</p>;
export const Muted = ({ children }: { children: ReactNode }) => <p className="text-xs text-muted-foreground">{children}</p>;

function Table({ rows, empty }: { rows: [string, string][]; empty: string }) {
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <table className="w-full text-sm">
      <tbody className="divide-y">
        {rows.map(([name, value]) => (
          <tr key={name}><td className="break-words py-1 pr-4">{name}</td><td className="py-1 text-right tabular-nums">{value}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

export function Interventions({ total, rows, reasons }: { total: number; rows: LedgerRow[]; reasons: boolean }) {
  if (total === 0) return <p className="text-sm text-muted-foreground">0 interventions</p>;
  return (
    <>
      <ul className="flex flex-col gap-2">
        {rows.map((row) => (
          <li key={`${row.repo}/${row.jobId}`}>
            <span className="font-mono text-xs">{row.repo} / {row.jobId}</span> {row.total}
            {reasons && (
              <ul className="ml-4 list-disc text-xs text-muted-foreground">
                {row.reasons.map((r) => <li key={r.reason}>{r.reason} {r.count}</li>)}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {reasons && <Muted>{total} {total === 1 ? "intervention" : "interventions"}</Muted>}
    </>
  );
}

/** What the run cost and how it went, over today, 7 days or 30 days (`?window=`). */
export function StatsPage() {
  const requested = new URLSearchParams(location.search).get("window");
  const win = WINDOWS.find((w) => w.id === requested)?.id ?? "today";
  const { data, failed } = usePoll<StatsDoc>(`/api/stats?window=${win}`);
  return (
    <div className="flex flex-col gap-4 p-6">
      <header className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
        <h1 className="text-xl font-semibold">Stats</h1>
        <nav aria-label="Window" className="flex gap-1 text-sm">
          {WINDOWS.map((w) => (
            <a
              key={w.id}
              href={`/stats?window=${w.id}`}
              aria-current={w.id === win ? "page" : undefined}
              className={cn("rounded-md px-2 py-1 hover:bg-accent", w.id === win && "bg-secondary font-medium")}
            >
              {w.label}
            </a>
          ))}
        </nav>
        {data && <p className="text-xs text-muted-foreground">Since {localTime(data.since)}</p>}
      </header>
      {failed && !data && <p role="alert" className="text-sm text-destructive">Could not load the stats.</p>}
      {data && (
        <>
          <div className="grid gap-4 md:grid-cols-3">
            <Stat title="Spend">
              <Big>{dollars(data.spend.usd)}</Big>
              <Muted>Today {data.spend.day} / {data.spend.cap === null ? "no cap" : dollars(data.spend.cap)}</Muted>
              <Muted>This window {dollars(data.windowUsd)}</Muted>
            </Stat>
            <Stat title="Runs">
              <Big>{data.runs.finished}</Big>
              <Muted>{data.runs.started} started · {data.runs.finished} finished · {data.runs.failed} failed</Muted>
              <Table rows={data.failuresByClass.map((r) => [r.class, String(r.count)])} empty="No failures in this window." />
            </Stat>
            <Stat title="Interventions">
              <Interventions total={data.interventions.total} rows={data.interventions.rows} reasons />
            </Stat>
          </div>
          <Stat title="Cost by repo">
            <Table rows={data.costByRepo.map((r) => [r.repo, dollars(r.usd)])} empty="No recorded cost in this window." />
          </Stat>
          <Stat title="Cost by workflow">
            <Table rows={data.costByWorkflow.map((r) => [r.workflow, dollars(r.usd)])} empty="No recorded cost in this window." />
          </Stat>
        </>
      )}
    </div>
  );
}
