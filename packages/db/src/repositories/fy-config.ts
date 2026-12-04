import type { FyConfigRepo, FyConfigRow } from "@pangolin/app";
import { and, asc, eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { fyConfig } from "../schema/fy-config.ts";

type Orm = BetterSQLite3Database;

/**
 * `fy_config` (AD-10): household-wide per-FY values, shared by both partners, so no viewer
 * clause is needed — `check()` only guards the transaction. On conflict the value and
 * `updated_at` change; `created_at` keeps the original insert time.
 */
export function createFyConfigRepo(orm: Orm, check: () => void): FyConfigRepo {
  return {
    get: (fy, key) => {
      check();
      const row = orm
        .select()
        .from(fyConfig)
        .where(and(eq(fyConfig.fy, fy), eq(fyConfig.key, key)))
        .get();
      return row as FyConfigRow | undefined;
    },
    listForFy: (fy) => {
      check();
      return orm
        .select()
        .from(fyConfig)
        .where(eq(fyConfig.fy, fy))
        .orderBy(asc(fyConfig.key))
        .all() as FyConfigRow[];
    },
    upsert: (row) => {
      check();
      orm
        .insert(fyConfig)
        .values(row)
        .onConflictDoUpdate({
          target: [fyConfig.fy, fyConfig.key],
          set: { valueJson: row.valueJson, updatedAt: row.updatedAt },
        })
        .run();
    },
  };
}
