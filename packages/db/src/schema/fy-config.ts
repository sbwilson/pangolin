import { sql } from "drizzle-orm";
import { check, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * `fy_config` (AD-10): one value per financial year per registered key — the household-wide
 * per-FY config (HEM, CGT estimate rate). `key` is only ever a key of the shared registry
 * (`@pangolin/shared/fy-config`); the schema stays generic so a later epic adds a registry
 * entry, never a column or a table. `value_json` holds the value as JSON text, typed by the
 * registry when read. A later story may add a `source` column; nothing here assumes one.
 */
export const fyConfig = sqliteTable(
  "fy_config",
  {
    /** The financial year ending this FY (AD-2: 2026 = FY2026). */
    fy: integer("fy").notNull(),
    /** A registered key; its value's type is the registry's, not this schema's. */
    key: text("key").notNull(),
    /** The value as JSON text: integer cents for `hem`, a decimal-string percent for the rest. */
    valueJson: text("value_json").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.fy, t.key] }),
    check("fy_config_fy", sql`${t.fy} > 0`),
    check("fy_config_key", sql`length(${t.key}) > 0`),
  ],
);
