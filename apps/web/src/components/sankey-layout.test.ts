import { describe, expect, it } from "vitest";
import type { ProfitAndLossReport } from "../api.ts";
import { buildSankeyGraph } from "./sankey-layout.ts";

// A P&L where the group "Investment property" carries income (rent, repayments) *and* expenses:
// the shape the seed's investment property produces. Same group id on both sides.
const sharedGroupReport = (
  income: ProfitAndLossReport["income"],
  expense: ProfitAndLossReport["expense"],
): ProfitAndLossReport => ({
  from: "2026-04-01",
  to: "2026-06-30",
  by: "group",
  income,
  expense,
  uncategorised: { inCents: 0, outCents: 0 },
});

describe("buildSankeyGraph", () => {
  it("keeps node ids unique when one group appears on both sides of the P&L", () => {
    const pnl = sharedGroupReport(
      {
        totalCents: 1050000,
        rows: [
          { id: "grp-invest", name: "Investment property", cents: 1050000 },
          { id: "grp-income", name: "Income", cents: 3979595 },
        ],
      },
      {
        totalCents: 1058330,
        rows: [
          { id: "grp-invest", name: "Investment property", cents: 1058330 },
          { id: "grp-financial", name: "Financial", cents: 1552161 },
        ],
      },
    );
    const { nodes, links } = buildSankeyGraph({
      pnlGroup: pnl,
      pnlCategory: pnl,
      level: "groups",
      expandOther: false,
      keptCents: 2862063,
    });

    // ECharts keys the sankey graph by id, so no id may repeat (and none may be undefined-but-
    // colliding): the renamed income node drops its id and is identified by its "(In)" name.
    const ids = nodes.map((n) => n.id).filter((id): id is string => id !== undefined);
    expect(new Set(ids).size).toBe(ids.length);
    const names = nodes.map((n) => n.name);
    expect(new Set(names).size).toBe(names.length);
    expect(nodes.find((n) => n.name === "Investment property (In)")?.id).toBeUndefined();
    expect(nodes.find((n) => n.name === "Investment property")?.id).toBe("grp-invest");

    // Both sides still link through Total income under their distinct names.
    expect(links).toContainEqual({
      source: "Investment property (In)",
      target: "Total income",
      value: 1050000,
    });
    expect(links).toContainEqual({
      source: "Total income",
      target: "Investment property",
      value: 1058330,
    });
  });

  it("keeps the id on an income node that does not collide with an expense name", () => {
    const pnl = sharedGroupReport(
      { totalCents: 3979595, rows: [{ id: "grp-income", name: "Income", cents: 3979595 }] },
      { totalCents: 100, rows: [{ id: "grp-food", name: "Food", cents: 100 }] },
    );
    const { nodes } = buildSankeyGraph({
      pnlGroup: pnl,
      pnlCategory: pnl,
      level: "groups",
      expandOther: false,
      keptCents: 0,
    });
    expect(nodes.find((n) => n.name === "Income")?.id).toBe("grp-income");
  });
});
