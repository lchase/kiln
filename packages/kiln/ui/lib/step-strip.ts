/** The parts of a workflow view the strip reads. Kept local so this file has no imports. */
export interface StripNode {
  id: string;
  container: string | null;
}
export interface StripContainer {
  kind: string;
  id: string;
  steps: string[];
  maxIterations?: number | null;
  parent?: string | null;
}
export interface StripSegment {
  label: string;
  /** Hover text: every step inside, for a group. */
  title?: string;
  /** A loop, map or parallel group rather than one step. */
  group?: true;
}

const MAX_SHOWN = 3;

export const stepTitle = (id: string): string => (id ? id[0]!.toUpperCase() + id.slice(1).replace(/[-_]+/g, " ") : id);

function group(container: StripContainer, ids: string[]): StripSegment {
  const shown = ids.slice(0, MAX_SHOWN).map(stepTitle);
  const rest = ids.length - shown.length;
  const again = container.kind === "loop" && container.maxIterations ? ` Repeats up to ${container.maxIterations} times.` : "";
  return {
    label: rest > 0 ? `${shown.join(" · ")} · +${rest}` : shown.join(" · "),
    title: `${container.kind}: ${ids.map(stepTitle).join(", ")}.${again}`,
    group: true,
  };
}

/** One segment per top-level step, and one per loop, map or top-level parallel group, in workflow order. */
export function stepStrip(nodes: StripNode[], containers: StripContainer[]): StripSegment[] {
  const byId = new Map(containers.map((container) => [container.id, container]));
  const parallelOf = new Map<string, StripContainer>();
  for (const container of containers) {
    if (container.kind === "parallel" && !container.parent) for (const step of container.steps) parallelOf.set(step, container);
  }
  const emitted = new Set<string>();
  const out: StripSegment[] = [];
  for (const node of nodes) {
    const home = node.container ? byId.get(node.container) : parallelOf.get(node.id);
    if (!home) {
      out.push({ label: stepTitle(node.id) });
      continue;
    }
    if (emitted.has(home.id)) continue;
    emitted.add(home.id);
    out.push(group(home, home.steps));
  }
  return out;
}
