// The `fy_config` key registry (AD-10, story 15.2): the one list of per-FY config keys, each with
// the epic that owns it and the schema its value must satisfy. `fy_config` itself stays generic —
// a later epic adds an entry here, never a column or a table. The DB stores the value as JSON
// text; only this registry types it, so validation happens in `app` use cases, never in routes.
import { z } from "zod";
import { cents, Decimal } from "./money.ts";

/** `hem`: the HEM living-cost benchmark for an FY, in positive integer cents (AD-13). */
const hemCentsSchema = z
  .int({ message: "Expected integer cents" })
  .positive({ message: "Expected positive cents" })
  .refine((value) => Number.isSafeInteger(value), {
    message: "Beyond the safe-integer cents range",
  })
  .transform((value) => cents(value));

const PERCENT_MESSAGE = `Expected a decimal-string percent from 0 to 100, e.g. "39"`;
const PERCENT_RE = /^\d+(?:\.\d+)?$/;

/**
 * `cgt_estimate_rate`: a decimal-string percent (AD-13) from 0 to 100 — `"39"` is 39%. A float
 * never passes: the value is a string like the loan rates, so no binary rounding enters a figure.
 * The regex runs before `Decimal` sees the text, so malformed input is refused rather than thrown.
 */
const decimalPercentSchema = z
  .string({ message: PERCENT_MESSAGE })
  .refine((value) => PERCENT_RE.test(value) && new Decimal(value).lessThanOrEqualTo(100), {
    message: PERCENT_MESSAGE,
  });

/**
 * Every registered key, its owning epic, and the schema its value must satisfy. This literal is
 * the registry: a later epic adds its entry here, and `FyConfigKey` widens with it.
 */
export const FY_CONFIG_KEYS = {
  hem: { owner: "epic-home-buying-planner", schema: hemCentsSchema },
  cgt_estimate_rate: { owner: "epic-home-buying-planner", schema: decimalPercentSchema },
} as const;

/** A registered key. Keys outside the registry do not exist (`isFyConfigKey` says so at runtime). */
export type FyConfigKey = keyof typeof FY_CONFIG_KEYS;

/** The value a key carries, in its registered type: `Cents` for `hem`, a decimal string for the rest. */
export type FyConfigValueOf<K extends FyConfigKey> = z.output<(typeof FY_CONFIG_KEYS)[K]["schema"]>;

/** Any registered value's type: integer cents or a decimal-string percent. */
export type FyConfigValue = FyConfigValueOf<FyConfigKey>;

/** True when `key` is a registered `fy_config` key. */
export function isFyConfigKey(key: string): key is FyConfigKey {
  return Object.hasOwn(FY_CONFIG_KEYS, key);
}

/**
 * The typed value behind a stored `value_json`. Throws `TypeError` when `rawJson` is not JSON or
 * the key's schema refuses it — a stored value that fails the registry is a corruption, not user
 * input; callers validate live input through `FY_CONFIG_KEYS[key].schema` instead.
 */
export function parseFyConfigValue<K extends FyConfigKey>(
  key: K,
  rawJson: string,
): FyConfigValueOf<K> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new TypeError(`fy_config "${key}" stores invalid JSON: ${JSON.stringify(rawJson)}`);
  }
  const result = FY_CONFIG_KEYS[key].schema.safeParse(parsed);
  if (!result.success) {
    throw new TypeError(`fy_config "${key}" stores a value its schema refuses: ${rawJson}`);
  }
  return result.data as FyConfigValueOf<K>;
}
