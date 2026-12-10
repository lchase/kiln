/** The job page's cost bar. No imports: node tests load this file directly. */

/** Mirrors `CostPart` in src/job-body-view.ts: keep the two in step. */
export interface CostPart {
  label: string;
  usd: number;
  live?: boolean;
}

const dollars = (usd: number) => `$${usd.toFixed(2)}`;

export function costTotal(parts: readonly CostPart[]): string {
  return dollars(parts.reduce((sum, part) => sum + part.usd, 0));
}

/** One segment per step, sized by its share of the total. A step with no cost has no segment. */
export function costSegments(parts: readonly CostPart[]): { label: string; share: number; live: boolean }[] {
  const total = parts.reduce((sum, part) => sum + part.usd, 0);
  if (total <= 0) return [];
  return parts.filter((part) => part.usd > 0).map((part) => ({ label: part.label, share: part.usd / total, live: part.live === true }));
}

/** "Spec $0.20 · Build $0.45 · Evidence $0.13 so far". */
export function costCaption(parts: readonly CostPart[]): string {
  return parts.map((part) => `${part.label} ${dollars(part.usd)}${part.live ? " so far" : ""}`).join(" · ");
}
