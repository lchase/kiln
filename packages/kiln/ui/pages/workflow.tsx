import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StepPanel, WorkflowCanvas } from "@/components/workflow-graph";
import type { WorkflowDetail } from "@/lib/types";
import { cn } from "@/lib/utils";

/** One workflow drawn as steps top to bottom, with its loops boxed, and the selected step's details beside it. Read only. */
export function WorkflowPage({ name }: { name: string }) {
  const [detail, setDetail] = useState<WorkflowDetail>();
  const [failed, setFailed] = useState("");
  const [selected, setSelected] = useState("");
  useEffect(() => {
    document.title = `${name} · Workflows · Kiln`;
    let live = true;
    fetch(`/workflows/${encodeURIComponent(name)}.json`, { cache: "no-store", headers: { Accept: "application/json" } })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as WorkflowDetail & { error?: string };
        if (!res.ok) throw new Error(body.error ?? `The server answered ${res.status}`);
        return body;
      })
      .then((body) => live && (setDetail(body), setSelected(body.view?.nodes[0]?.id ?? "")))
      .catch((error: unknown) => live && setFailed(error instanceof Error ? error.message : String(error)));
    return () => {
      live = false;
    };
  }, [name]);
  const step = detail?.view?.nodes.find((node) => node.id === selected);
  const mine = detail?.source === "user";
  return (
    <div className="flex flex-col gap-4 p-6">
      <header className="flex flex-col gap-2">
        <Button variant="link" size="sm" className="w-fit px-0" asChild>
          <a href="/settings/workflows">← Workflows</a>
        </Button>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{name}</h1>
          {detail && mine && !detail.error && (
            <Button size="sm" asChild>
              <a href={`/workflows/${encodeURIComponent(name)}/edit`}>Edit</a>
            </Button>
          )}
          {detail && (
            <Badge variant="outline" className={cn("font-mono text-[11px] uppercase tracking-wide", mine ? "border-live text-live" : "text-muted-foreground")}>
              {mine ? "Yours" : "Built-in"}
            </Badge>
          )}
        </div>
        {detail && !detail.error && (
          <p className="text-sm text-muted-foreground">
            {detail.view?.nodes.length ?? 0} steps. {mine ? "Edit the file in your workflows folder to change it." : "Built-in workflows are read only. Copy it from the Workflows list to change it."}
          </p>
        )}
      </header>
      {failed && <p role="alert" className="text-sm text-destructive">{failed}</p>}
      {!detail && !failed && <p role="status" className="text-sm text-muted-foreground">Reading the workflow…</p>}
      {detail?.error && <p role="alert" className="text-sm text-human">{detail.error}</p>}
      {detail?.view && (
        <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <WorkflowCanvas view={detail.view} selected={selected} pick={setSelected} />
          {step && <StepPanel step={step} />}
        </div>
      )}
    </div>
  );
}
