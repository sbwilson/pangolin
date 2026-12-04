// Reading and writing `fy_config` (AD-10, story 15.2). The shared registry (AD-13) owns the
// keys and their value types; the row keeps the value as JSON text, so only here does a stored
// value become a typed one, and only here does user input become a stored value. No planner
// maths reads these rows yet — this module stores and checks them, nothing more.
import {
  FY_CONFIG_KEYS,
  type FyConfigKey,
  type FyConfigValue,
  isFyConfigKey,
  parseFyConfigValue,
} from "@pangolin/shared/fy-config";
import { formatInstant } from "@pangolin/shared/temporal";
import { z } from "zod";
import type { UseCaseContext } from "../context.ts";
import { AppError, parseInput, validationError } from "../errors.ts";
import { write } from "../write.ts";

/** One (FY, key) as the use case answers: the typed value, or `null` while the pair is unset. */
export interface FyConfigView {
  readonly fy: number;
  readonly key: FyConfigKey;
  readonly value: FyConfigValue | null;
}

/** The FY label from `shared/period` (AD-2: 2026 = FY2026): a positive integer year. */
const fySchema = z
  .number({ message: "Expected an FY label, e.g. 2026" })
  .int({ message: "Expected an FY label, e.g. 2026" })
  .positive({ message: "Expected an FY label, e.g. 2026" });

export const getFyConfigInput = z.object({ fy: fySchema, key: z.string() }).strict();
export type GetFyConfigInput = z.input<typeof getFyConfigInput>;

/**
 * `value` is deliberately `unknown` here: the key's own registry schema gives the typed,
 * specific refusal (cents for `hem`, a decimal-string percent for `cgt_estimate_rate`).
 */
export const updateFyConfigInput = z
  .object({ fy: fySchema, key: z.string(), value: z.unknown() })
  .strict();
export type UpdateFyConfigInput = z.input<typeof updateFyConfigInput>;

/** A key outside the registry does not exist; the refusal names it. */
function registeredKey(key: string): FyConfigKey {
  if (!isFyConfigKey(key)) {
    throw new AppError("Validation", `Unknown fy_config key "${key}"`);
  }
  return key;
}

/**
 * `system.getFyConfig`: the value stored for one (FY, key), in the key's registered type, or
 * `null` when nothing has been entered yet. Unknown keys and FY labels answer `Validation`.
 */
export function getFyConfig(ctx: UseCaseContext, input: GetFyConfigInput): FyConfigView {
  const parsed = parseInput(getFyConfigInput, input);
  const key = registeredKey(parsed.key);
  return ctx.uow.read((repos) => {
    const row = repos.fyConfig.get(parsed.fy, key);
    return {
      fy: parsed.fy,
      key,
      value: row === undefined ? null : parseFyConfigValue(key, row.valueJson),
    };
  });
}

/**
 * `system.updateFyConfig`: sets one key's value for one FY, audited as one `fy_config` update
 * with before/after values. A patch that changes nothing writes nothing, like the household
 * settings; an unknown key or a value the key's schema refuses is `Validation`, and nothing
 * is written. The first entry for an (FY, key) inserts its row.
 */
export function updateFyConfig(ctx: UseCaseContext, input: UpdateFyConfigInput): FyConfigView {
  const parsed = parseInput(updateFyConfigInput, input);
  const key = registeredKey(parsed.key);
  const typed = FY_CONFIG_KEYS[key].schema.safeParse(parsed.value);
  if (!typed.success) throw validationError(typed.error, `Invalid value for "${key}"`);
  const value: FyConfigValue = typed.data;
  const valueJson = JSON.stringify(value);
  const view: FyConfigView = { fy: parsed.fy, key, value };

  return write(ctx, (tx, audit) => {
    const before = tx.fyConfig.get(parsed.fy, key);
    if (before !== undefined && before.valueJson === valueJson) return view;
    const at = formatInstant(ctx.clock.now());
    tx.fyConfig.upsert({
      fy: parsed.fy,
      key,
      valueJson,
      createdAt: before?.createdAt ?? at,
      updatedAt: at,
    });
    audit({
      entity: "fy_config",
      entityId: `${parsed.fy}:${key}`,
      action: "update",
      before:
        before === undefined
          ? null
          : { fy: before.fy, key: before.key, value: parseFyConfigValue(key, before.valueJson) },
      after: { fy: parsed.fy, key, value },
    });
    return view;
  });
}
