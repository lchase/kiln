/** The parts of a workflow view the layout reads. Kept local so this file has no imports. */
export interface LayoutNode {
  id: string;
  container: string | null;
}
export interface LayoutEdge {
  from: string;
  to: string;
  previousRound?: true;
}
export interface LayoutContainer {
  kind: string;
  id: string;
  steps: string[];
}

export const NODE_W = 168;
export const NODE_H = 60;
const GAP_X = 20;
const GAP_Y = 48;
const PAD = 14;
const LABEL = 24;

export interface Placed {
  id: string;
  x: number;
  y: number;
}
export interface Link {
  from: string;
  to: string;
  /** SVG path from the bottom of one step to the top of the next. */
  d: string;
}
export interface Box {
  id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Layout {
  nodes: Placed[];
  links: Link[];
  boxes: Box[];
  width: number;
  height: number;
}

/**
 * Steps in rows by how far they sit from the start, side by side when several are at the same distance. Only the direct dependencies are
 * drawn: a step that needs `spec` and `build` shows an edge from `build` alone when `build` already needs `spec`. A
 * loop or map is a box around its steps, and an edge from the loop itself starts at the steps nothing else in it
 * follows. The `input` edges and the previous-round edges are left out.
 */
export function layoutWorkflow(nodes: LayoutNode[], edges: LayoutEdge[], containers: LayoutContainer[]): Layout {
  const ids = nodes.map((node) => node.id);
  const known = new Set(ids);
  const members = new Map(containers.filter((c) => c.kind !== "parallel").map((c) => [c.id, c.steps.filter((s) => known.has(s))]));

  const into = new Map<string, Set<string>>(ids.map((id) => [id, new Set()]));
  const out = new Map<string, Set<string>>(ids.map((id) => [id, new Set()]));
  const add = (from: string, to: string) => {
    if (from === to || !known.has(from) || !known.has(to)) return;
    out.get(from)!.add(to);
    into.get(to)!.add(from);
  };
  // Steps in a container nothing else in the container follows: where an edge from the container leaves it.
  const exits = (id: string): string[] => {
    const inside = new Set(members.get(id) ?? []);
    return [...inside].filter((step) => ![...(out.get(step) ?? [])].some((next) => inside.has(next)));
  };
  for (const edge of edges) {
    if (edge.previousRound || edge.from === "input") continue;
    if (members.has(edge.from)) continue; // second pass, once the in-container edges exist
    add(edge.from, edge.to);
  }
  for (const edge of edges) {
    if (edge.previousRound || !members.has(edge.from)) continue;
    for (const exit of exits(edge.from)) add(exit, edge.to);
  }

  // Drop an edge when another path already links the same two steps.
  const reaches = (from: string, to: string): boolean => {
    const seen = new Set<string>();
    const walk = (at: string): boolean => {
      if (at === to) return true;
      if (seen.has(at)) return false;
      seen.add(at);
      return [...(out.get(at) ?? [])].some(walk);
    };
    return [...(out.get(from) ?? [])].some((next) => next !== to && walk(next));
  };
  for (const from of ids) {
    for (const to of [...(out.get(from) ?? [])]) {
      if (reaches(from, to)) {
        out.get(from)!.delete(to);
        into.get(to)!.delete(from);
      }
    }
  }

  const layerOf = new Map<string, number>();
  const settle = (id: string, trail: Set<string>): number => {
    const known = layerOf.get(id);
    if (known !== undefined) return known;
    if (trail.has(id)) return 0; // a cycle: treat the step as a start
    trail.add(id);
    const layer = Math.max(-1, ...[...(into.get(id) ?? [])].map((p) => settle(p, trail))) + 1;
    trail.delete(id);
    layerOf.set(id, layer);
    return layer;
  };
  for (const id of ids) settle(id, new Set());

  const layers: string[][] = [];
  for (const id of ids) (layers[layerOf.get(id)!] ??= []).push(id);
  const widest = Math.max(1, ...layers.map((layer) => layer?.length ?? 0));
  const pos = new Map<string, Placed>();
  layers.forEach((layer, index) => {
    if (!layer) return;
    const left = ((widest - layer.length) * (NODE_W + GAP_X)) / 2;
    layer.forEach((id, slot) => pos.set(id, { id, x: PAD + left + slot * (NODE_W + GAP_X), y: LABEL + PAD + index * (NODE_H + GAP_Y) }));
  });

  const links: Link[] = [];
  for (const [from, targets] of out) {
    for (const to of targets) {
      const a = pos.get(from)!;
      const b = pos.get(to)!;
      const x1 = a.x + NODE_W / 2;
      const y1 = a.y + NODE_H;
      const x2 = b.x + NODE_W / 2;
      const y2 = b.y;
      const bend = Math.max(20, (y2 - y1) / 2);
      links.push({ from, to, d: `M${x1} ${y1} C${x1} ${y1 + bend} ${x2} ${y2 - bend} ${x2} ${y2}` });
    }
  }

  const boxes: Box[] = [];
  for (const container of containers.filter((c) => c.kind !== "parallel")) {
    const placed = (members.get(container.id) ?? []).map((id) => pos.get(id)).filter((p): p is Placed => Boolean(p));
    if (placed.length === 0) continue;
    const x = Math.min(...placed.map((p) => p.x)) - PAD;
    const y = Math.min(...placed.map((p) => p.y)) - PAD - LABEL;
    boxes.push({
      id: container.id,
      kind: container.kind,
      x,
      y,
      w: Math.max(...placed.map((p) => p.x + NODE_W)) + PAD - x,
      h: Math.max(...placed.map((p) => p.y + NODE_H)) + PAD - y,
    });
  }

  const all = [...pos.values()];
  return {
    nodes: ids.map((id) => pos.get(id)!),
    links,
    boxes,
    width: Math.max(0, ...all.map((p) => p.x + NODE_W)) + PAD * 2,
    height: Math.max(0, ...all.map((p) => p.y + NODE_H)) + PAD * 2,
  };
}
