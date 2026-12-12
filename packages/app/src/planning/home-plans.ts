// `planning.homePlans` (story HB-9 entry 7): saved home-buying plans, shared by both
// partners (AD-28 — the table carries no person scope, only a `created_by` provenance note).
// A save stores exactly the closed list the plan allows (D4, AD-11): the typed inputs (with
// the save's top-level property choices folded into the stored JSON, loopback #1, so a row can
// replay the exact plan that produced its headline), the scenario cards, and the headline
// triple read off the hero the server computes during the save request — the web never sends
// or computes a figure. Saving is insert-only: a change creates a new row, nothing updates or
// deletes. Reopening needs no endpoint of its own: the list carries every input, and the page
// replays it through the compute-only `POST /api/planning/home-buying`.
import { formatInstant } from "@pangolin/shared/temporal";
import { z } from "zod";
import { AppError, parseInput } from "../errors.ts";
import { ratePercentInput } from "../loans/loan-terms.ts";
import type { HomePlanRow } from "../ports/unit-of-work.ts";
import { type UseCaseContext, write } from "../write.ts";
import {
  boundedPercent,
  homeBuying,
  homeBuyingScenarioInput,
  propertyChoicesInput,
} from "./home-buying.ts";

/** One stored property choice, as the save body carries it. */
export interface HomePlanPropertyChoice {
  readonly id: string;
  readonly choice: "equity" | "sell";
}

/** One stored scenario card, as the save body carries it. */
export interface HomePlanScenario {
  readonly name: string;
  readonly annualRatePercent: string;
  readonly termYears: number;
  readonly rateVariabilityPercent?: string | undefined;
  readonly properties?: readonly HomePlanPropertyChoice[] | undefined;
}

/**
 * The stored typed inputs — `homeBuyingInput`'s typed fields minus `scenarios`,
 * `calculatorAmountCents` and `properties` (siblings of the save body), plus the name of the
 * card that was selected so a reopen restores it without guessing by rate, and the save's
 * top-level `properties` folded in (loopback #1).
 */
export interface HomePlanInputs {
  readonly takeHomeFortnightlyCents?: number | undefined;
  readonly usualSpendingMonthlyCents?: number | undefined;
  readonly depositCents?: number | undefined;
  readonly homeCostsMonthlyCents?: number | undefined;
  readonly termYears?: number | undefined;
  readonly annualRatePercent?: string | undefined;
  readonly bufferPercentagePoints?: string | undefined;
  readonly livingExpensesMonthlyCents?: number | undefined;
  readonly rentIncludedPercent?: string | undefined;
  readonly cardRatePercentPerMonth?: string | undefined;
  readonly dtiMultiple?: string | undefined;
  readonly selectedScenarioName?: string | undefined;
  readonly properties?: readonly HomePlanPropertyChoice[] | undefined;
}

/**
 * The headline snapshot (HB-9 "store the headline"): the three hero figures the server
 * computed at save time — the AD-28 triple, in cents.
 */
export interface HomePlanHeadline {
  readonly borrowCents: number;
  readonly repaymentMonthlyCents: number;
  readonly leftForActualLifeMonthlyCents: number;
}

/** One saved plan as the list answers it — everything a reopen replays (no GET-by-id). */
export interface HomePlanView {
  readonly id: string;
  readonly name: string;
  /** The save's instant, ISO text. */
  readonly createdAt: string;
  /** The stored `inputs.annualRatePercent` — a typed value, never a derived figure; null
   *  when the save stored none. */
  readonly annualRatePercent: string | null;
  readonly inputs: HomePlanInputs;
  readonly scenarios: readonly HomePlanScenario[];
  readonly headline: HomePlanHeadline;
}

/**
 * The stored typed inputs (Code Map): `homeBuyingInput`'s typed fields minus
 * `scenarios`/`calculatorAmountCents`/`properties`, plus the optional selected card's name.
 * Strict like the compute route's body: an unknown key answers 400.
 */
const savedInputsInput = z
  .object({
    takeHomeFortnightlyCents: z.int().nonnegative().optional(),
    usualSpendingMonthlyCents: z.int().nonnegative().optional(),
    depositCents: z.int().nonnegative().optional(),
    homeCostsMonthlyCents: z.int().nonnegative().optional(),
    termYears: z.int().min(1).max(50).optional(),
    annualRatePercent: ratePercentInput.optional(),
    bufferPercentagePoints: boundedPercent("0", "10").optional(),
    livingExpensesMonthlyCents: z.int().min(0).max(10_000_000).optional(),
    rentIncludedPercent: boundedPercent("0", "100").optional(),
    cardRatePercentPerMonth: boundedPercent("0", "10").optional(),
    dtiMultiple: boundedPercent("1", "15").optional(),
    /** Which card was selected at save time — top-level rate/term duplicate one card's. */
    selectedScenarioName: z.string().trim().min(1).max(40).optional(),
  })
  .strict();

/** The save body: a name, the typed inputs, the scenario cards, and the top-level choices. */
export const homePlanSaveInput = z
  .object({
    /** The plan's name, 1–80 trimmed characters. */
    name: z.string().trim().min(1, { message: "Name the plan" }).max(80),
    inputs: savedInputsInput,
    /** The scenario cards, request order; the same bounds as the compute body. */
    scenarios: z.array(homeBuyingScenarioInput).min(1).max(3).optional(),
    /** The active card's property choices — a body sibling the save folds into `inputs`. */
    properties: propertyChoicesInput.optional(),
  })
  .strict();

export type HomePlanSaveInput = z.input<typeof homePlanSaveInput>;

function viewOf(row: HomePlanRow): HomePlanView {
  const inputs = JSON.parse(row.inputsJson) as HomePlanInputs;
  return {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt,
    annualRatePercent: inputs.annualRatePercent ?? null,
    inputs,
    scenarios: JSON.parse(row.scenariosJson) as HomePlanScenario[],
    headline: JSON.parse(row.headlineJson) as HomePlanHeadline,
  };
}

/**
 * Saves one plan: re-runs the compute use case with the saved body, refuses when there is no
 * hero (the empty planner and no-headroom store nothing), then inserts the row and exactly one
 * `home_plan create` audit in one transaction. A change is a new save — never an update.
 */
export function saveHomePlan(ctx: UseCaseContext, rawInput: HomePlanSaveInput): HomePlanView {
  const parsed = parseInput(homePlanSaveInput, rawInput);
  if (ctx.viewer.kind !== "person") throw new AppError("Unauthenticated", "Sign in first");

  // The headline is computed here, from the saved body — the only stored derived figure
  // (D4/AD-11). `selectedScenarioName` steers the reopen's card, never the maths, so it is
  // not part of the compute body; the top-level `properties` is a save-body sibling and
  // rides the compute the way the page sends it.
  const { selectedScenarioName: _selected, ...computeInputs } = parsed.inputs;
  const plan = homeBuying(ctx, {
    ...computeInputs,
    ...(parsed.scenarios === undefined ? {} : { scenarios: parsed.scenarios }),
    ...(parsed.properties === undefined ? {} : { properties: parsed.properties }),
  });
  if (plan.hero === null) {
    throw new AppError(
      "Validation",
      "There is nothing to save while the planner has no borrowing figure.",
    );
  }
  const headline: HomePlanHeadline = {
    borrowCents: plan.hero.borrowCents,
    repaymentMonthlyCents: plan.hero.repaymentMonthlyCents,
    leftForActualLifeMonthlyCents: plan.hero.leftForActualLifeMonthlyCents,
  };

  // Loopback #1: the top-level choices are folded into the stored inputs JSON — the row must
  // be able to replay the exact plan that produced its headline, however the save body
  // split them between the top level and the cards.
  const storedInputs: HomePlanInputs = {
    ...parsed.inputs,
    ...(parsed.properties === undefined ? {} : { properties: parsed.properties }),
  };
  const now = formatInstant(ctx.clock.now());
  const row: HomePlanRow = {
    id: ctx.newId<"HomePlan">(),
    name: parsed.name,
    createdBy: ctx.viewer.personId,
    inputsJson: JSON.stringify(storedInputs),
    scenariosJson: JSON.stringify(parsed.scenarios ?? []),
    headlineJson: JSON.stringify(headline),
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };

  write(ctx, (tx, audit) => {
    tx.homePlans.insert(row);
    audit({
      entity: "home_plan",
      entityId: row.id,
      action: "create",
      before: null,
      after: row,
    });
  });
  return viewOf(row);
}

/** The household's saved plans, newest first — shared bytes for both partners (AD-28). */
export function listHomePlans(ctx: UseCaseContext): HomePlanView[] {
  return ctx.uow.read(({ homePlans }) => homePlans.list().map(viewOf));
}
