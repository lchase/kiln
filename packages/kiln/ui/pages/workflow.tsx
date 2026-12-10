import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NODE_H, NODE_W, layoutWorkflow } from "@/lib/workflow-layout";
import { stepTitle } from "@/lib/step-strip";
import type { WorkflowDetail, WorkflowStep } from "@/lib/types";
import { cn } from "@/lib/utils";

const KIND_TONE: Record<string, string> = { agent: "text-foreground", command: "text-muted-foreground", gate: "text-human" };

function Prompt({ prompt }: { prompt: NonNullable<WorkflowStep["prompt"]> }) {
  const block = (label: string, text: string | null) =>
    text ? (
      <details className="rounded-md border">
        <summary className="cursor-pointer px-2 py-1 font-mono text-xs">{label}</summary>
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap border-t bg-muted p-2 font-mono text-xs leading-5">{text}</pre>
      </details>
    ) : null;
  if ("inline" in prompt) return block("inline prompt", prompt.inline);
  if ("file" in prompt) return <p className="font-mono text-xs break-all">{prompt.file}</p>;
  return (
    <div className="flex flex-col gap-1">
      {block(prompt.preambleRel, prompt.preamble)}
      {prompt.factoryRel && block(prompt.factoryRel, prompt.factory)}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-sm">{children}</dd>
    </div>
  );
}

const list = (items: string[]) => (items.length ? items.join(", ") : "none");

/** What one step is, read only: how it runs, what it takes in and hands on, and the prompt it is given. */
function StepPanel({ step }: { step: WorkflowStep }) {
  return (
    <aside aria-label={`Step ${step.id}`} className="flex flex-col gap-3 rounded-lg border bg-card p-4 xl:sticky xl:top-4 xl:self-start">
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{stepTitle(step.id)}</h2>
        <Badge variant="outline" className={cn("font-mono text-[11px] uppercase", KIND_TONE[step.kind])}>
          {step.kind}
        </Badge>
      </header>
      <dl className="flex flex-col gap-2.5">
        {step.model && <Fact label="Model">{step.model}</Fact>}
        <Fact label="Needs">{list(step.needs)}</Fact>
        {step.produces && <Fact label="Produces">{step.produces}{step.schemaFields.length > 0 && <span className="text-muted-foreground"> ({step.schemaFields.join(", ")})</span>}</Fact>}
        {step.skills && <Fact label="Skills">{step.skills === "all" ? "all the skills Kiln has" : list(step.skills)}</Fact>}
        {step.tools && <Fact label="Tools">{list(step.tools)}</Fact>}
        {step.kind === "command" && <Fact label="Runs">a command on this machine</Fact>}
      </dl>
      {step.prompt && (
        <div className="flex flex-col gap-1">
          <h3 className="text-xs text-muted-foreground">Prompt</h3>
          <Prompt prompt={step.prompt} />
        </div>
      )}
    </aside>
  );
}

function Canvas({ view, selected, pick }: { view: NonNullable<WorkflowDetail["view"]>; selected: string; pick: (id: string) => void }) {
  const layout = layoutWorkflow(view.nodes, view.edges, view.containers);
  const byId = new Map(view.nodes.map((node) => [node.id, node]));
  const container = new Map(view.containers.map((c) => [c.id, c]));
  // Shrink to the width on offer, down to 70%, then scroll: a wide workflow stays readable.
  const frame = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  useEffect(() => {
    const node = frame.current;
    if (!node) return;
    const watch = new ResizeObserver(() => setRoom(node.clientWidth));
    watch.observe(node);
    setRoom(node.clientWidth);
    return () => watch.disconnect();
  }, []);
  const scale = room > 0 ? Math.min(1, Math.max(0.7, room / layout.width)) : 1;
  return (
    <div ref={frame} className="overflow-auto rounded-lg border bg-card">
      <div style={{ width: layout.width * scale, height: layout.height * scale }}>
      <div className="relative origin-top-left" style={{ width: layout.width, height: layout.height, transform: `scale(${scale})` }}>
        {layout.boxes.map((box) => {
          const c = container.get(box.id);
          const label =
            c?.kind === "loop" ? `Loop${c.maxIterations ? `, up to ${c.maxIterations} rounds` : ""}` : c?.kind === "map" ? `For each ${c.over}` : box.id;
          return (
            <div
              key={box.id}
              title={c?.kind === "loop" ? `Repeats until ${c.until}` : undefined}
              style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
              className="absolute rounded-xl border border-dashed border-muted-foreground/50"
            >
              <span className="absolute left-3 top-1 font-mono text-[11px] uppercase tracking-wide text-muted-foreground">{label}</span>
            </div>
          );
        })}
        <svg aria-hidden="true" width={layout.width} height={layout.height} className="pointer-events-none absolute inset-0 text-muted-foreground/60">
          <defs>
            <marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
              <path d="M0 0L8 4L0 8z" fill="currentColor" />
            </marker>
          </defs>
          {layout.links.map((link) => (
            <path key={`${link.from}-${link.to}`} d={link.d} fill="none" stroke="currentColor" strokeWidth="1.5" markerEnd="url(#arrow)" />
          ))}
        </svg>
        {layout.nodes.map((placed) => {
          const step = byId.get(placed.id)!;
          return (
            <button
              key={step.id}
              type="button"
              aria-pressed={selected === step.id}
              onClick={() => pick(step.id)}
              style={{ left: placed.x, top: placed.y, width: NODE_W, height: NODE_H }}
              className={cn(
                "absolute flex flex-col justify-center gap-0.5 rounded-lg border bg-background px-3 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                selected === step.id && "border-live ring-1 ring-live",
              )}
            >
              <span className="truncate text-sm font-medium">{stepTitle(step.id)}</span>
              <span className={cn("truncate font-mono text-[11px]", KIND_TONE[step.kind] ?? "text-muted-foreground")}>
                {[step.kind, step.model].filter(Boolean).join(" · ")}
              </span>
            </button>
          );
        })}
      </div>
      </div>
    </div>
  );
}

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
          <Canvas view={detail.view} selected={selected} pick={setSelected} />
          {step && <StepPanel step={step} />}
        </div>
      )}
    </div>
  );
}
