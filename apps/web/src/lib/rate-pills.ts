// The rate shapes and pill styling the planner page, the cash-flow glimpse and the search
// handoff share (stories HB-8 + HB-13). The maths is Decimal (AD-13) — plain floats would
// turn "6.5" − 0.5 into "6" happily but "6.1" − 0.5 into "5.5999999999999996", and a pill
// label is a rate the server must accept.
import { Decimal } from "@pangolin/shared";

/**
 * A plain non-negative decimal-string percent — the exact shape the server's
 * `ratePercentInput` accepts (AD-13). The server sets no decimal places or ceiling, so
 * neither does this: a derived rate like `6.175` must pass, or the slider would show a
 * fallback the plan never applied.
 */
export const RATE_RE = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

/** A decimal-string number inside `[min, max]`; anything else never reaches a request. */
export function decimalWithin(min: number, max: number): (text: string) => string | undefined {
  return (text) =>
    RATE_RE.test(text) && Number(text) >= min && Number(text) <= max ? text : undefined;
}

/** The quick-rate pill classes — the planner's own, shared with the glimpse card. */
export const PILL =
  "inline-flex items-center gap-1 rounded-full border border-border bg-card px-3 py-1 text-xs tabular-nums text-foreground";
export const PILL_ON = "border-primary bg-primary font-semibold text-primary-foreground";

/** The four pill rates, in order: today − 0.5, today, today + 0.5, today + 1 percentage points. */
export function quickRatePills(todayAnnualRatePercent: string): string[] {
  const today = new Decimal(todayAnnualRatePercent);
  return [today.minus("0.5"), today, today.plus("0.5"), today.plus("1")].map((rate) =>
    rate.toString(),
  );
}
