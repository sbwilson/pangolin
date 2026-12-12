import { sql } from "drizzle-orm";
import { check, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { person } from "./person.ts";

/**
 * `home_plan` (story HB-9 entry 7): one saved home-buying plan, shared by both partners —
 * no `person_id` (AD-28), so either can list and reopen it. `created_by` records who saved
 * it, nothing more. What is stored is the closed list the plan allows (D4): the typed inputs
 * (JSON, the top-level property choices folded in), the scenario cards, and the headline
 * triple the server recomputed at save time — never any other computed figure. Saving is
 * insert-only; a change creates a new row. `deleted_at` follows the data-model convention —
 * no route uses it this entry.
 */
export const homePlan = sqliteTable(
  "home_plan",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /** Who saved it; a provenance note only — the row is shared either way. */
    createdBy: text("created_by")
      .notNull()
      .references(() => person.id),
    /** The typed compute inputs plus the save's top-level `properties` and, when known,
     *  `selectedScenarioName` — everything a reopen replays besides the scenarios. */
    inputsJson: text("inputs_json").notNull(),
    /** The scenario cards in request order; `[]` when the save carried none. */
    scenariosJson: text("scenarios_json").notNull(),
    /** The headline triple read off the hero computed during the save request. */
    headlineJson: text("headline_json").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (t) => [
    check("home_plan_inputs_json", sql`json_valid(${t.inputsJson})`),
    check("home_plan_scenarios_json", sql`json_valid(${t.scenariosJson})`),
    check("home_plan_headline_json", sql`json_valid(${t.headlineJson})`),
  ],
);
