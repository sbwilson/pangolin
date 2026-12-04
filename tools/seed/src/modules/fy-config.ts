// The `fy_config` seed module (story 15.2): the two hand-entered per-FY values of the home
// buying planner, one event per (FY, key), FY2020–FY2027. These are overwritable placeholders,
// not truth — Settings › Household edits them, and the seed test pins them as placeholders.
import type { SeedModule } from "../module.ts";
import type { FyConfigSetEvent } from "../world.ts";

/** The seeded FY span: labels from `shared/period` (AD-2: the label is the ending year). */
export const SEED_FIRST_FY = 2020;
export const SEED_LAST_FY = 2027;

/** The HEM living-cost benchmark in whole annual dollars, FY2020 first (stored as integer cents). */
const HEM_ANNUAL_DOLLARS = [46000, 47500, 49000, 51000, 52500, 54000, 56000, 58000] as const;

/** The CGT estimate rate placeholder: a decimal-string percent (`"39"` is 39%), constant per FY. */
export const CGT_ESTIMATE_RATE = "39";

/** The HEM placeholder for one seeded FY, in integer cents. */
export function hemCentsForFy(fy: number): number | undefined {
  const dollars = HEM_ANNUAL_DOLLARS[fy - SEED_FIRST_FY];
  return dollars === undefined ? undefined : dollars * 100;
}

export const fyConfig: SeedModule = {
  name: "fy-config",
  dependsOn: [],
  generate() {
    const events: FyConfigSetEvent[] = [];
    for (const [index, dollars] of HEM_ANNUAL_DOLLARS.entries()) {
      const fy = SEED_FIRST_FY + index;
      events.push({ type: "fy-config.set", fy, key: "hem", value: dollars * 100 });
      events.push({
        type: "fy-config.set",
        fy,
        key: "cgt_estimate_rate",
        value: CGT_ESTIMATE_RATE,
      });
    }
    return {
      events,
      expectations: {
        fyFirst: SEED_FIRST_FY,
        fyLast: SEED_LAST_FY,
        valueCount: events.length,
        /** The placeholder table, keyed by FY label, so tests pin it instead of hard-coding it. */
        hemCentsByFy: Object.fromEntries(
          HEM_ANNUAL_DOLLARS.map((dollars, index) => [
            String(SEED_FIRST_FY + index),
            dollars * 100,
          ]),
        ),
        cgtEstimateRate: CGT_ESTIMATE_RATE,
      },
    };
  },
};
