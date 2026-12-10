import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { NODE_H, NODE_W, layoutWorkflow } from "@/lib/workflow-layout";
import { stepTitle } from "@/lib/step-strip";
import type { WorkflowDetail, WorkflowStep } from "@/lib/types";
import { cn } from "@/lib/utils";

export const KIND_TONE: Record<string, string> = { agent: "text-foreground", command: "text-muted-foreground", gate: "text-human" };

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
export function StepPanel({ step }: { step: WorkflowStep }) {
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

export function WorkflowCanvas({ view, selected, pick, stale }: { view: NonNullable<WorkflowDetail["view"]>; selected: string; pick: (id: string) => void; stale?: boolean }) {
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
    <div ref={frame} className={cn("overflow-auto rounded-lg border bg-card transition-opacity", stale && "opacity-50")}>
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

