export interface SpendMeter {
  /** "$6.40" */
  spent: string;
  /** "$25", or undefined when the config sets no cap. */
  cap?: string;
  /** Share of the cap used, 0 to 100. Undefined without a cap. */
  percent?: number;
  /** Which status colour the bar takes: calm, close to the cap, or stopped at it. */
  tone: "pass" | "changes" | "human";
}

const money = (value: number): string => (Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`);

/** What the sidebar's "Spend today $6.40 of $25" line and bar show. */
export function spendMeter(spend: { usd: number; cap: number | null; blocked: boolean }): SpendMeter {
  const spent = `$${spend.usd.toFixed(2)}`;
  if (spend.cap === null || spend.cap <= 0) return { spent, tone: spend.blocked ? "human" : "pass" };
  const percent = Math.min(100, Math.max(0, (spend.usd / spend.cap) * 100));
  return {
    spent,
    cap: money(spend.cap),
    percent,
    tone: spend.blocked ? "human" : percent >= 80 ? "changes" : "pass",
  };
}
