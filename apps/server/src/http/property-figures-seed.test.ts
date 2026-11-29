// Verification test for story 14.8 on the default seed: the "Kestrel Lane" investment
// property's figures as person A — the FY totals the ticket hand-computed (FY2026 rent
// $27,500.00, entered interest $34,587.06, costs $8,100.00, net −$15,187.06), the valuation
// and loan balance behind the LVR, and the July gap that keeps FY2027-to-date null. The seed
// enters twelve statement periods, so FY2026 reads whole and the months before its window do
// not exist; July has no period, and no estimate stands in for one.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createIdGenerator,
  fixedClockAt,
  personViewer,
  propertyFigures,
  type UseCaseContext,
} from "@pangolin/app";
import {
  createUnitOfWork,
  type Db,
  loadMigrations,
  migrate,
  openDatabase,
  packageMigrationsDir,
} from "@pangolin/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateSeedFile } from "../../scripts/demo-seed.ts";
import { linkSeed } from "../admin/seed.ts";

let dir: string;
let db: Db;
let seed: { today: string; expectations: Record<string, unknown> };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pangolin-property-figures-seed-"));
  const file = join(dir, "seed.json");
  generateSeedFile(file);
  const seedJson = readFileSync(file, "utf8");
  seed = JSON.parse(seedJson);
  db = openDatabase(join(dir, "pangolin.sqlite"));
  migrate(db, loadMigrations(packageMigrationsDir));
  // Person A is the oldest login, and the seed's `person-a` maps onto them (linkSeed's rule).
  for (const [user, name, at] of [
    ["user-a", "Alex", "2026-01-01T00:00:00.000Z"],
    ["user-b", "Sam", "2026-01-02T00:00:00.000Z"],
  ] as const) {
    db.prepare(
      `INSERT INTO auth_user (id, name, email, email_verified, two_factor_enabled, created_at, updated_at)
       VALUES (?, ?, ?, 0, 1, 'x', 'x')`,
    ).run(user, name, `${user}@example.com`);
    db.prepare(
      `INSERT INTO auth_passkey (id, user_id, public_key, credential_id, counter, device_type, backed_up)
       VALUES (?, ?, 'k', ?, 0, 'singleDevice', 0)`,
    ).run(`pk-${user}`, user, `c-${user}`);
    db.prepare(
      `INSERT INTO person (id, user_id, display_name, colour, created_at, updated_at)
       VALUES (?, ?, ?, '#2563eb', ?, ?)`,
    ).run(`01J0000000000000000000000${user === "user-a" ? "A" : "B"}`, user, name, at, at);
  }
  linkSeed(
    createUnitOfWork(db),
    {
      clock: fixedClockAt(seed.today),
      newId: createIdGenerator(),
    },
    seedJson,
  );
}, 120_000);

afterAll(() => {
  db?.close();
  rmSync(dir, { recursive: true, force: true });
});

function ctxAs(personId: string): UseCaseContext {
  const clock = fixedClockAt(seed.today);
  return {
    viewer: personViewer(personId as never, clock.now()),
    clock,
    newId: createIdGenerator(),
    uow: createUnitOfWork(db),
  };
}

const propertyId = () =>
  db.prepare("SELECT id FROM property WHERE name = 'Kestrel Lane'").pluck().get() as string;

describe("propertyFigures on the seeded world", () => {
  it("answers person A the ticket's balance-side figures", () => {
    const f = propertyFigures(ctxAs("01J0000000000000000000000A"), propertyId());
    // The value account's own snapshot on the seed's today, and the walked loan: the same
    // closings the seed module pins (`investment-property.*ClosingCents`).
    expect(f.valuation).toEqual({ cents: 86_157_500, asOfMonth: "2026-07" });
    expect(f.loanBalanceCents).toBe(53_258_706);
    expect(f.equityCents).toBe(32_898_794);
    // 53,258,706 ÷ 86,157,500 = 618.15…‰.
    expect(f.lvrPermille).toBe(618);
  });

  it("folds FY2026 whole and leaves FY2027-to-date null on its July gap", () => {
    const f = propertyFigures(ctxAs("01J0000000000000000000000A"), propertyId());
    expect(f.fys).toEqual([
      {
        fy: "FY2027",
        rentCents: 250_000, // the 2026-07-01 rent
        costsCents: 32_500, // the 2026-07-02 agent fee
        enteredInterestCents: null,
        netCashCents: null,
        principalCents: 0,
        monthsWithoutInterest: ["2026-07"],
      },
      {
        fy: "FY2026",
        rentCents: 2_750_000, // eleven rents, 2025-08-01 .. 2026-06-01
        costsCents: 810_000, // 11 agent fees + 4 rates + 4 insurances + 1 repair
        enteredInterestCents: 3_458_706, // twelve entered periods
        netCashCents: -1_518_706,
        principalCents: 4_200_000, // twelve repayments; the ledger's own interest is not cost
        monthsWithoutInterest: [],
      },
    ]);
    expect(f.gearing).toEqual({ label: "negative", netCashCents: -1_518_706 });
  });

  it("runs the months from the first activity to the seed's today, newest first", () => {
    const f = propertyFigures(ctxAs("01J0000000000000000000000A"), propertyId());
    expect(f.months.map((m) => m.month)).toEqual([
      "2026-07",
      "2026-06",
      "2026-05",
      "2026-04",
      "2026-03",
      "2026-02",
      "2026-01",
      "2025-12",
      "2025-11",
      "2025-10",
      "2025-09",
      "2025-08",
      "2025-07",
    ]);
    // June: rent on the 1st, an agent fee and council rates, the last entered period, and
    // the 2026-06-20 repayment — principal, not cost.
    const june = f.months.find((m) => m.month === "2026-06");
    expect(june).toMatchObject({
      month: "2026-06",
      rentCents: 250_000,
      costsCents: 73_500,
      enteredInterestCents: 297_653,
      netCashCents: 250_000 - 297_653 - 73_500,
      principalCents: 350_000,
    });
    expect(
      [...(june?.costsByCategory ?? [])]
        .sort((x, y) => ((x.name ?? "") < (y.name ?? "") ? -1 : 1))
        .map((c) => [c.name, c.cents]),
    ).toEqual([
      ["Agent fees", 32_500],
      ["Council rates", 41_000],
    ]);
    // July 2025: the statement figure exists, but the rent and fee sit before the window —
    // the month folds at zero income and still counts in FY2026.
    expect(f.months.at(-1)).toMatchObject({
      month: "2025-07",
      rentCents: 0,
      costsCents: 0,
      enteredInterestCents: 279_000,
      netCashCents: -279_000,
      principalCents: 350_000,
    });
    // July: the gap month — rent and a fee, but no interest figure to net them against.
    expect(f.months[0]).toMatchObject({
      month: "2026-07",
      rentCents: 250_000,
      costsCents: 32_500,
      enteredInterestCents: null,
      netCashCents: null,
      principalCents: 0,
    });
  });

  it("answers B the same whole-property figures (share lines are entry 9)", () => {
    const a = propertyFigures(ctxAs("01J0000000000000000000000A"), propertyId());
    const b = propertyFigures(ctxAs("01J0000000000000000000000B"), propertyId());
    expect(b).toEqual(a);
  });
});
