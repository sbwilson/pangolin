import type { HomePlanRepo, HomePlanRow } from "@pangolin/app";
import { desc, isNull } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { homePlan } from "../schema/home-plan.ts";

type Orm = BetterSQLite3Database;

/**
 * `home_plan` (story HB-9 entry 7): shared by both partners (AD-28), so no viewer clause —
 * `check()` only guards the transaction. Insert-only: no update or delete ever runs here;
 * a changed plan is a fresh row. `list` skips the soft-deleted (no route soft-deletes this
 * entry) and answers newest-first on `createdAt`, with the ULID's creation order breaking ties.
 */
export function createHomePlanRepo(orm: Orm, check: () => void): HomePlanRepo {
  return {
    insert: (row) => {
      check();
      orm.insert(homePlan).values(row).run();
    },
    list: () => {
      check();
      return orm
        .select()
        .from(homePlan)
        .where(isNull(homePlan.deletedAt))
        .orderBy(desc(homePlan.createdAt), desc(homePlan.id))
        .all() as HomePlanRow[];
    },
  };
}
