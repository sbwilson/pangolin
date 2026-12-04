import { idSchema } from "@pangolin/shared";
import { parseDate, Temporal } from "@pangolin/shared/temporal";
import { describe, expect, it } from "vitest";
import { fixedClock } from "../clock.ts";
import type { UseCaseContext } from "../context.ts";
import { AppError } from "../errors.ts";
import { createIdGenerator } from "../ids.ts";
import { systemViewer } from "../system-viewer.ts";
import { type MemoryUnitOfWork, memoryUnitOfWork } from "../testing/memory-uow.ts";
import { personViewer, type Viewer } from "../viewer.ts";
import { getFyConfig, updateFyConfig } from "./fy-config.ts";

const personId = idSchema("Person").parse("01J0000000000000000000000A");
const partnerId = idSchema("Person").parse("01J0000000000000000000000B");
const now = Temporal.Instant.from("2026-09-27T01:02:03Z");
const NOW = "2026-09-27T01:02:03.000Z";

function context(viewer: Viewer = personViewer(personId, now)) {
  const uow = memoryUnitOfWork();
  const ctx: UseCaseContext = {
    viewer,
    clock: fixedClock(parseDate("2026-09-27"), now),
    newId: createIdGenerator({ now: () => now.epochMilliseconds, random: () => 0.5 }),
    uow,
  };
  return { ctx, uow };
}

/** A stored (FY, key) entered earlier, so reads and edits start from a known row. */
function seedRow(uow: MemoryUnitOfWork, fy: number, key: string, rawJson: string): void {
  uow.state.fyConfig.push({
    fy,
    key,
    valueJson: rawJson,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
}

function validationError(run: () => unknown): AppError {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError && error.code === "Validation") return error;
    throw error;
  }
  throw new Error("expected a Validation error");
}

describe("system.getFyConfig", () => {
  it("reads a stored hem in its registered type (integer cents)", () => {
    const { ctx, uow } = context();
    seedRow(uow, 2025, "hem", "5250000");
    expect(getFyConfig(ctx, { fy: 2025, key: "hem" })).toEqual({
      fy: 2025,
      key: "hem",
      value: 5250000,
    });
  });

  it("reads a stored CGT estimate rate in its registered type (decimal string)", () => {
    const { ctx, uow } = context();
    seedRow(uow, 2025, "cgt_estimate_rate", '"39"');
    expect(getFyConfig(ctx, { fy: 2025, key: "cgt_estimate_rate" })).toEqual({
      fy: 2025,
      key: "cgt_estimate_rate",
      value: "39",
    });
  });

  it("answers null for an unset FY and key (the UI shows blank until first entry)", () => {
    const { ctx } = context();
    expect(getFyConfig(ctx, { fy: 2030, key: "hem" })).toEqual({
      fy: 2030,
      key: "hem",
      value: null,
    });
  });

  it("refuses a key outside the registry", () => {
    const { ctx } = context();
    validationError(() => getFyConfig(ctx, { fy: 2025, key: "rent_index" }));
  });

  it.each([
    ["a missing FY", { fy: undefined, key: "hem" }],
    ["a string FY", { fy: "2025", key: "hem" }],
    ["a non-integer FY", { fy: 2025.5, key: "hem" }],
    ["a negative FY", { fy: -1, key: "hem" }],
    ["FY 0", { fy: 0, key: "hem" }],
    ["an extra field", { fy: 2025, key: "hem", extra: 1 }],
  ])("refuses %s", (_what, input) => {
    const { ctx } = context();
    validationError(() => getFyConfig(ctx, input as never));
  });
});

describe("system.updateFyConfig", () => {
  it("inserts the row on first entry and audits it with before null", () => {
    const { ctx, uow } = context();
    const result = updateFyConfig(ctx, { fy: 2025, key: "hem", value: 5250000 });
    expect(result).toEqual({ fy: 2025, key: "hem", value: 5250000 });
    expect(uow.state.fyConfig).toEqual([
      {
        fy: 2025,
        key: "hem",
        valueJson: "5250000",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ]);
    expect(uow.state.audit).toHaveLength(1);
    const [row] = uow.state.audit;
    expect(row).toMatchObject({
      actor: `person:${personId}`,
      entity: "fy_config",
      entityId: "2025:hem",
      action: "update",
      at: NOW,
      accountId: null,
      personId: null,
    });
    expect(row?.before).toBeNull();
    expect(JSON.parse(row?.after ?? "")).toEqual({ fy: 2025, key: "hem", value: 5250000 });
  });

  it("edits a stored value: the row is replaced, the audit carries the typed before and after", () => {
    const { ctx, uow } = context();
    seedRow(uow, 2025, "hem", "5250000");
    updateFyConfig(ctx, { fy: 2025, key: "hem", value: 5400000 });
    expect(uow.state.fyConfig).toEqual([
      {
        fy: 2025,
        key: "hem",
        valueJson: "5400000",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: NOW,
      },
    ]);
    const [row] = uow.state.audit;
    expect(JSON.parse(row?.before ?? "")).toEqual({ fy: 2025, key: "hem", value: 5250000 });
    expect(JSON.parse(row?.after ?? "")).toEqual({ fy: 2025, key: "hem", value: 5400000 });
    expect(getFyConfig(ctx, { fy: 2025, key: "hem" })).toEqual({
      fy: 2025,
      key: "hem",
      value: 5400000,
    });
  });

  it("writes nothing for a save that changes nothing", () => {
    const { ctx, uow } = context();
    seedRow(uow, 2025, "cgt_estimate_rate", '"39"');
    const result = updateFyConfig(ctx, { fy: 2025, key: "cgt_estimate_rate", value: "39" });
    expect(result).toEqual({ fy: 2025, key: "cgt_estimate_rate", value: "39" });
    expect(uow.state.audit).toHaveLength(0);
    expect(uow.state.fyConfig).toHaveLength(1);
    expect(uow.state.fyConfig[0]).toMatchObject({
      valueJson: '"39"',
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  it("stores the CGT estimate rate as a decimal string, quoted JSON", () => {
    const { ctx, uow } = context();
    updateFyConfig(ctx, { fy: 2026, key: "cgt_estimate_rate", value: "39.5" });
    expect(uow.state.fyConfig[0]).toMatchObject({ valueJson: '"39.5"' });
  });

  it("refuses a key outside the registry and writes nothing", () => {
    const { ctx, uow } = context();
    validationError(() => updateFyConfig(ctx, { fy: 2025, key: "rent_index", value: 1 }));
    expect(uow.state.fyConfig).toHaveLength(0);
    expect(uow.state.audit).toHaveLength(0);
  });

  it.each<[string, string, unknown]>([
    ["hem as a non-integer", "hem", 42000.5],
    ["hem as text", "hem", "abc"],
    ["hem as a cents string", "hem", "52500"],
    ["hem as zero", "hem", 0],
    ["hem as a negative", "hem", -1],
    ["hem as a float over safe integers", "hem", 2 ** 53],
    ["the CGT rate as a float", "cgt_estimate_rate", 39],
    ["the CGT rate as 101", "cgt_estimate_rate", "101"],
    ["the CGT rate as an empty string", "cgt_estimate_rate", ""],
    ["a missing value", "hem", undefined],
  ])("refuses %s and writes nothing", (_what, key, value) => {
    const { ctx, uow } = context();
    validationError(() => updateFyConfig(ctx, { fy: 2025, key, value }));
    expect(uow.state.fyConfig).toHaveLength(0);
    expect(uow.state.audit).toHaveLength(0);
  });

  it("refuses FY 0 and writes nothing (the table CHECK requires fy > 0)", () => {
    const { ctx, uow } = context();
    validationError(() => updateFyConfig(ctx, { fy: 0, key: "hem", value: 5250000 }));
    expect(uow.state.fyConfig).toHaveLength(0);
    expect(uow.state.audit).toHaveLength(0);
  });

  it("audits a system viewer by its actor (the seeder)", () => {
    const { ctx, uow } = context(systemViewer("cli:seed"));
    updateFyConfig(ctx, { fy: 2025, key: "hem", value: 5250000 });
    expect(uow.state.audit.map((row) => row.actor)).toEqual(["cli:seed"]);
  });

  it("is household-wide: the partner reads the value the first person saved", () => {
    const { ctx, uow } = context();
    updateFyConfig(ctx, { fy: 2025, key: "hem", value: 5250000 });
    const partner: UseCaseContext = {
      ...ctx,
      viewer: personViewer(partnerId, now),
      uow,
    };
    expect(getFyConfig(partner, { fy: 2025, key: "hem" })).toEqual({
      fy: 2025,
      key: "hem",
      value: 5250000,
    });
  });
});
