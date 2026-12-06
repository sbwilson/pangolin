// The hero's quick-rate pills (story HB-8 entry 4): today ± half a point and a full point up.
// The maths is Decimal (AD-13) — plain floats would turn "6.5" − 0.5 into "6" happily but
// "6.1" − 0.5 into "5.5999999999999996", and a pill label is a rate the server must accept.
import { Decimal } from "@pangolin/shared";

/** The four pill rates, in order: today − 0.5, today, today + 0.5, today + 1 percentage points. */
export function quickRatePills(todayAnnualRatePercent: string): string[] {
  const today = new Decimal(todayAnnualRatePercent);
  return [today.minus("0.5"), today, today.plus("0.5"), today.plus("1")].map((rate) =>
    rate.toString(),
  );
}
