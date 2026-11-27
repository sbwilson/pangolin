// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LoanInterestEntryView } from "../api.ts";
import {
  buildRepaymentBarsOption,
  LoanRepaymentBars,
  periodLabel,
  repaymentBarSlots,
  repaymentBarsAriaLabel,
} from "./LoanRepaymentBars.tsx";

afterEach(cleanup);

const summer: LoanInterestEntryView = {
  id: "e-1",
  periodStart: "2025-07-01",
  periodEnd: "2025-09-30",
  interestCents: 850_000,
  principalCents: 350_000,
  source: "user",
};
const spring: LoanInterestEntryView = {
  id: "e-2",
  periodStart: "2026-04-01",
  periodEnd: "2026-06-30",
  interestCents: 900_000,
  principalCents: 300_000,
  source: "user",
};

/** Two monthly statements that both end inside the quarter ending March 2026. */
const january: LoanInterestEntryView = {
  id: "e-jan",
  periodStart: "2026-01-01",
  periodEnd: "2026-01-31",
  interestCents: 400_000,
  principalCents: 120_000,
  source: "user",
};
const february: LoanInterestEntryView = {
  id: "e-feb",
  periodStart: "2026-02-01",
  periodEnd: "2026-02-28",
  interestCents: 450_000,
  principalCents: 130_000,
  source: "user",
};

interface SeriesLike {
  name?: string;
  stack?: string;
  data: (number | null)[];
  itemStyle?: { color?: string };
}

const barsOf = (option: ReturnType<typeof buildRepaymentBarsOption>): SeriesLike[] =>
  option.series as SeriesLike[];

describe("periodLabel", () => {
  it("names the period the way the mockup does", () => {
    expect(periodLabel(summer)).toBe("Jul–Sep 25");
    expect(periodLabel(spring)).toBe("Apr–Jun 26");
    expect(periodLabel({ ...summer, periodStart: "2026-01-15", periodEnd: "2026-01-31" })).toBe(
      "Jan 26",
    );
  });
});

describe("repaymentBarSlots", () => {
  it("spans earliest to latest entered quarter and leaves the gap blank", () => {
    const slots = repaymentBarSlots([spring, summer]);
    // Jul 25 → Jun 26 is four quarters; only the two entered ones carry a bar.
    expect(slots.map((s) => (s.entry === null ? null : s.entry.id))).toEqual([
      "e-1",
      null,
      null,
      "e-2",
    ]);
  });

  it("is empty when nothing has been entered", () => {
    expect(repaymentBarSlots([])).toEqual([]);
  });

  it("sums two entries that end in the same quarter into one bar", () => {
    // A January and a February statement both end in the quarter ending March: both figures
    // belong on that bar, and the label spans what it now stands for.
    const slots = repaymentBarSlots([january, february]);
    expect(slots).toHaveLength(1);
    const merged = slots[0]?.entry as LoanInterestEntryView;
    expect(merged.interestCents).toBe(850_000);
    expect(merged.principalCents).toBe(250_000);
    expect(periodLabel(merged)).toBe("Jan–Feb 26");
    const bars = barsOf(buildRepaymentBarsOption([january, february]));
    expect(bars[0]?.data).toEqual([250_000]);
    expect(bars[1]?.data).toEqual([850_000]);
    // The spoken totals are the same sums the bar draws, so the card tells one story.
    expect(repaymentBarsAriaLabel([january, february])).toContain(
      "1 quarter with an entered figure (Mar 26), $2,500.00 principal and $8,500.00 interest.",
    );
  });
});

describe("buildRepaymentBarsOption", () => {
  it("stacks interest over principal on the quarter axis, null where nothing was entered", () => {
    const option = buildRepaymentBarsOption([spring, summer]);
    const axis = option.xAxis as { data: string[] };
    expect(axis.data).toEqual(["Sep 25", "Dec 25", "Mar 26", "Jun 26"]);
    const bars = barsOf(option);
    expect(bars.map((s) => s.name)).toEqual([
      "Principal (debt paid down)",
      "Interest (cost of the loan)",
    ]);
    for (const bar of bars) expect(bar.stack).toBe("repaid");
    expect(bars[0]?.data).toEqual([350_000, null, null, 300_000]);
    expect(bars[1]?.data).toEqual([850_000, null, null, 900_000]);
    expect(bars[0]?.itemStyle?.color).toBe("#A3441D");
    expect(bars[1]?.itemStyle?.color).toBe("#6A594B");
  });

  it("titles the tooltip with the entered period, not the quarter", () => {
    const tooltip = buildRepaymentBarsOption([spring, summer]).tooltip as {
      formatter: (params: unknown) => string;
    };
    const text = tooltip.formatter([
      { seriesName: "Principal (debt paid down)", dataIndex: 0, value: 350_000 },
      { seriesName: "Interest (cost of the loan)", dataIndex: 0, value: 850_000 },
    ]);
    expect(text).toContain("Jul–Sep 25");
    expect(text).toContain("Principal (debt paid down): $3,500.00");
    expect(text).toContain("Interest (cost of the loan): $8,500.00");
  });
});

describe("LoanRepaymentBars", () => {
  it("shows only the message while nothing is entered", () => {
    render(<LoanRepaymentBars entries={[]} />);
    expect(screen.getByRole("heading", { name: "Where your repayments went" })).toBeTruthy();
    expect(screen.getByText("From interest you’ve copied off your statements.")).toBeTruthy();
    expect(screen.getByText("Add interest from a statement to see the split.")).toBeTruthy();
    expect(screen.queryByTestId("loan-repayment-bars-chart")).toBeNull();
    expect(screen.queryByText("Principal (debt paid down)")).toBeNull();
  });

  it("names the quarters that carry a bar, so the canvas is not colour-only", () => {
    render(<LoanRepaymentBars entries={[summer, spring]} />);
    expect(screen.getByTestId("loan-repayment-bars-chart").getAttribute("aria-label")).toBe(
      "Where your repayments went: 2 quarters with an entered figure (Sep 25, Jun 26), " +
        "$6,500.00 principal and $17,500.00 interest.",
    );
    expect(screen.getByText("Principal (debt paid down)")).toBeTruthy();
    expect(screen.getByText("Interest (cost of the loan)")).toBeTruthy();
    // The legend totals the entered periods, per the mockup.
    expect(screen.getByText("$6,500.00")).toBeTruthy();
    expect(screen.getByText("$17,500.00")).toBeTruthy();
    expect(
      screen.getByText(
        "Quarters ending in the month shown. Only quarters with an entered figure show; earlier ones are blank, not guessed.",
      ),
    ).toBeTruthy();
  });
});
