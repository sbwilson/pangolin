import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createUnitOfWork,
  type Db,
  loadMigrations,
  migrate,
  openDatabase,
  packageMigrationsDir,
} from "@pangolin/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FyConfigRow, UnitOfWork } from "../ports/unit-of-work.ts";
import { memoryUnitOfWork } from "./memory-uow.ts";

/**
 * `fy_config` (AD-10): the same transcript against the SQLite adapter and the memory mirror.
 * Ordering, the unset read, and the upsert that keeps `createdAt` must answer identically.
 */
describe("fy_config repository parity (SQLite vs Memory)", () => {
  let dir: string;
  let db: Db;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pangolin-fy-config-parity-"));
    db = openDatabase(join(dir, "test.sqlite"));
    migrate(db, loadMigrations(packageMigrationsDir));
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const row = (fy: number, key: string, valueJson: string, at: string): FyConfigRow => ({
    fy,
    key,
    valueJson,
    createdAt: at,
    updatedAt: at,
  });

  function runScenario(uow: UnitOfWork) {
    uow.transaction((tx) => {
      tx.fyConfig.upsert(row(2025, "hem", "5250000", "2026-01-01T00:00:00Z"));
      tx.fyConfig.upsert(row(2025, "cgt_estimate_rate", '"39"', "2026-01-01T00:00:00Z"));
      tx.fyConfig.upsert(row(2026, "hem", "5400000", "2026-01-01T00:00:00Z"));
    });

    const hem2025 = uow.read((r) => r.fyConfig.get(2025, "hem"));
    const cgt2025 = uow.read((r) => r.fyConfig.get(2025, "cgt_estimate_rate"));
    const fy2025 = uow.read((r) => r.fyConfig.listForFy(2025));
    const fy2030 = uow.read((r) => r.fyConfig.listForFy(2030));
    const unset = uow.read((r) => r.fyConfig.get(2030, "hem"));

    // Replace: `createdAt` keeps the original insert time, the rest of the row is the new one.
    uow.transaction((tx) => {
      tx.fyConfig.upsert(row(2025, "hem", "5300000", "2026-06-01T00:00:00Z"));
    });
    const hemAfter = uow.read((r) => r.fyConfig.get(2025, "hem"));
    const fy2025After = uow.read((r) => r.fyConfig.listForFy(2025));

    return { hem2025, cgt2025, fy2025, fy2030, unset, hemAfter, fy2025After };
  }

  it("produces identical results in SQLite and in-memory unit of work", () => {
    const sqliteResults = runScenario(createUnitOfWork(db));
    const memoryResults = runScenario(memoryUnitOfWork());
    expect(memoryResults).toEqual(sqliteResults);
  });

  it("answers the expected shape on both adapters", () => {
    for (const uow of [createUnitOfWork(db), memoryUnitOfWork()]) {
      const results = runScenario(uow);
      expect(results.hem2025).toMatchObject({ fy: 2025, key: "hem", valueJson: "5250000" });
      expect(results.cgt2025).toMatchObject({ key: "cgt_estimate_rate", valueJson: '"39"' });
      // The FY's rows, ordered by key: the CGT rate before the HEM.
      expect(results.fy2025.map((r) => r.key)).toEqual(["cgt_estimate_rate", "hem"]);
      expect(results.fy2030).toEqual([]);
      expect(results.unset).toBeUndefined();
      expect(results.hemAfter).toMatchObject({
        valueJson: "5300000",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-06-01T00:00:00Z",
      });
      expect(results.fy2025After).toHaveLength(2);
    }
  });

  it("holds at most one row per (FY, key)", () => {
    for (const uow of [createUnitOfWork(db), memoryUnitOfWork()]) {
      uow.transaction((tx) => {
        tx.fyConfig.upsert(row(2027, "hem", "5800000", "2026-01-01T00:00:00Z"));
        tx.fyConfig.upsert(row(2027, "hem", "5850000", "2026-02-01T00:00:00Z"));
      });
      expect(uow.read((r) => r.fyConfig.listForFy(2027))).toHaveLength(1);
      expect(uow.read((r) => r.fyConfig.get(2027, "hem"))?.valueJson).toBe("5850000");
    }
  });
});
