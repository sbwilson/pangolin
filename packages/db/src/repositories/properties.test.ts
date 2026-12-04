// The property repository (story 14.7): a row is visible to a viewer only when both its value
// account and, when present, its loan account are — the most restrictive of the two (AD-22).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Id, PropertyRow } from "@pangolin/app";
import { personViewer } from "@pangolin/app";
import { systemViewer } from "@pangolin/app/system-viewer";
import { Temporal } from "@pangolin/shared/temporal";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrate, packageMigrationsDir } from "../migrate.ts";
import { type Db, openDatabase } from "../open.ts";
import { createUnitOfWork } from "../unit-of-work.ts";

let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pangolin-property-"));
  db = openDatabase(join(dir, "test.sqlite"));
  migrate(db, loadMigrations(packageMigrationsDir));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const now = Temporal.Instant.from("2026-10-01T00:00:00Z");
const T = "2026-10-01T00:00:00.000Z";
const system = systemViewer("cli:test");

const person = (id: string) => ({
  id: id as Id<"Person">,
  userId: null,
  displayName: id,
  colour: "#000000",
  createdAt: T,
  updatedAt: T,
  deletedAt: null,
});

const account = (id: string, isPrivate: boolean, type: "property" | "home_loan") => ({
  id: id as Id<"Account">,
  name: id,
  type,
  currency: "AUD",
  isPrivate,
  institutionId: null,
  openedOn: null,
  closedOn: null,
  isSavings: false,
  lowBalanceThresholdCents: 0,
  creditLimitCents: null,
  createdAt: T,
  updatedAt: T,
});

const owner = (accountId: string, personId: string, shareBp: number) => ({
  accountId: accountId as Id<"Account">,
  personId: personId as Id<"Person">,
  shareBp,
  createdAt: T,
  updatedAt: T,
});

const property = (
  id: string,
  valueAccountId: string,
  loanAccountId: string | null,
): PropertyRow => ({
  id: id as Id<"Property">,
  name: "Flat",
  place: null,
  kind: "investment",
  valueAccountId: valueAccountId as Id<"Account">,
  loanAccountId: loanAccountId as Id<"Account"> | null,
  weeklyRentCents: 65_000,
  purchasePriceCents: 900_000,
  purchasedOn: "2024-03-01",
  costBaseAdjustmentsCents: null,
  createdAt: T,
  updatedAt: T,
});

describe("properties repo", () => {
  // A world: a public value account both partners own, B's private value account, and A's
  // private home loan. `propA` rides the loan, so only A (and the system) sees it; `propB`
  // sits behind B's private value account alone.
  function seedWorld(uow: ReturnType<typeof createUnitOfWork>) {
    uow.transaction((tx) => {
      tx.person.insert(person("A"));
      tx.person.insert(person("B"));
      tx.accounts.insert(account("val-shared", false, "property"), [
        owner("val-shared", "A", 5000),
        owner("val-shared", "B", 5000),
      ]);
      tx.accounts.insert(account("val-b", true, "property"), [owner("val-b", "B", 10000)]);
      tx.accounts.insert(account("loan-a", true, "home_loan"), [owner("loan-a", "A", 10000)]);
      tx.properties.insert(property("prop-a", "val-shared", "loan-a"));
      tx.properties.insert(property("prop-b", "val-b", null));
    });
  }

  it("scopes reads to the most restrictive of the value and loan accounts", () => {
    const uow = createUnitOfWork(db);
    seedWorld(uow);
    const asA = personViewer("A" as Id<"Person">, now);
    const asB = personViewer("B" as Id<"Person">, now);
    uow.transaction((tx) => {
      expect(tx.properties.get(asA, "prop-a" as Id<"Property">)?.id).toBe("prop-a");
      expect(tx.properties.get(asA, "prop-b" as Id<"Property">)).toBeUndefined();
      expect(tx.properties.get(asB, "prop-a" as Id<"Property">)).toBeUndefined();
      expect(tx.properties.get(asB, "prop-b" as Id<"Property">)?.id).toBe("prop-b");
      expect(tx.properties.listVisible(asA).map((p) => p.id)).toEqual(["prop-a"]);
      expect(tx.properties.listVisible(asB).map((p) => p.id)).toEqual(["prop-b"]);
      expect(tx.properties.listVisible(system).map((p) => p.id)).toEqual(["prop-a", "prop-b"]);
    });
  });

  it("returns the row exactly as stored, and hides soft-deleted rows", () => {
    const uow = createUnitOfWork(db);
    seedWorld(uow);
    uow.transaction((tx) => {
      expect(tx.properties.get(system, "prop-a" as Id<"Property">)).toEqual(
        property("prop-a", "val-shared", "loan-a"),
      );
    });
    db.prepare("UPDATE property SET deleted_at = ? WHERE id = 'prop-a'").run(T);
    uow.transaction((tx) => {
      expect(tx.properties.get(system, "prop-a" as Id<"Property">)).toBeUndefined();
      expect(tx.properties.listVisible(system).map((p) => p.id)).toEqual(["prop-b"]);
    });
  });

  it("shows a property with no loan on the value account's visibility alone", () => {
    const uow = createUnitOfWork(db);
    seedWorld(uow);
    const asA = personViewer("A" as Id<"Person">, now);
    uow.transaction((tx) => {
      tx.properties.insert(property("prop-plain", "val-shared", null));
      expect(tx.properties.get(asA, "prop-plain" as Id<"Property">)?.loanAccountId).toBeNull();
    });
  });

  it("throws without a viewer", () => {
    const uow = createUnitOfWork(db);
    seedWorld(uow);
    uow.transaction((tx) => {
      expect(() => tx.properties.get(undefined as never, "prop-a" as Id<"Property">)).toThrow(
        TypeError,
      );
      expect(() => tx.properties.listVisible(undefined as never)).toThrow(TypeError);
    });
  });
});
