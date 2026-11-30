// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LoanScheduleChart } from "../api.ts";
import {
  buildLoanBalanceOption,
  LoanBalanceChart,
  loanBalanceAriaLabel,
  monthYear,
} from "./LoanBalanceChart.tsx";

afterEach(cleanup);

/** The seeded tracer loan's three lines, in miniature: Jan→today actual, the walk to Apr 2047. */
const chart: LoanScheduleChart = {
  actual: [
    { date: "2026-01-31", balanceCents: 59_866_667 },
    { date: "2026-06-30", balanceCents: 59_189_934 },
    { date: "2026-07-15", balanceCents: 59_077_213 },
  ],
  projected: [
    { date: "2026-07-15", balanceCents: 59_077_213 },
    { date: "2026-12-31", balanceCents: 58_950_000 },
    { date: "2027-01-31", balanceCents: 58_820_000 },
    { date: "2047-04-15", balanceCents: 0 },
  ],
  withExtras: [
    { date: "2026-07-15", balanceCents: 59_077_213 },
    { date: "2026-12-31", balanceCents: 58_700_000 },
    { date: "2045-06-15", balanceCents: 0 },
  ],
  payoffDate: "2047-04-15",
  payoffWithExtrasDate: "2045-06-15",
  yearlyExtraCapCents: 10_000_00,
};

const TODAY = "2026-07-15";

interface SeriesLike {
  name?: string;
  data?: (number | null)[];
  lineStyle?: Record<string, unknown>;
  markLine?: { label?: { formatter?: string }; data?: { xAxis?: string }[] };
  markPoint?: { label?: { formatter?: string }; data?: { coord?: [string, number] }[] };
}

const seriesOf = (option: ReturnType<typeof buildLoanBalanceOption>): SeriesLike[] =>
  option.series as SeriesLike[];

const axisData = (option: ReturnType<typeof buildLoanBalanceOption>): string[] =>
  (option.xAxis as { data: string[] }).data;

describe("monthYear", () => {
  it("renders a short month and a full year", () => {
    expect(monthYear("2047-04-15")).toBe("Apr 2047");
    expect(monthYear("2026-12-01")).toBe("Dec 2026");
  });
});

describe("buildLoanBalanceOption", () => {
  it("draws the three lines with distinct weights and dash patterns", () => {
    const lines = seriesOf(buildLoanBalanceOption(chart, TODAY));
    expect(lines.map((s) => s.name)).toEqual(["Actual", "Projected", "With extras"]);
    expect(lines[0]?.lineStyle?.["width"]).toBe(2.25);
    expect(lines[0]?.lineStyle?.["color"]).toBe("#A3441D");
    expect(lines[1]?.lineStyle?.["type"]).toEqual([4, 3]);
    expect(lines[1]?.lineStyle?.["color"]).toBe("#6A594B");
    expect(lines[2]?.lineStyle?.["width"]).toBe(1.25);
    expect(lines[2]?.lineStyle?.["color"]).toBe("#2A1F17");
  });

  it("hands the solid line over to the dashed one at today without guessing between", () => {
    const option = buildLoanBalanceOption(chart, TODAY);
    const dates = axisData(option);
    expect(dates).toEqual([...dates].sort());
    expect(dates[0]).toBe("2026-01-31");
    expect(dates.at(-1)).toBe("2047-04-15");
    const [actual, projected, extras] = seriesOf(option);
    // Actual stops at today; the forward lines start there.
    expect(actual?.data?.[dates.indexOf("2026-06-30")]).toBe(59_189_934);
    expect(actual?.data?.[dates.indexOf("2026-12-31")]).toBeNull();
    expect(projected?.data?.[dates.indexOf("2026-01-31")]).toBeNull();
    expect(projected?.data?.[dates.indexOf("2026-07-15")]).toBe(59_077_213);
    expect(extras?.data?.[dates.indexOf("2026-12-31")]).toBe(58_700_000);
  });

  it("puts a dotted Today divider on the actual line and both payoff labels on the zero line", () => {
    const [actual, projected, extras] = seriesOf(buildLoanBalanceOption(chart, TODAY));
    expect(actual?.markLine?.data?.[0]?.xAxis).toBe(TODAY);
    expect(actual?.markLine?.label?.formatter).toBe("Today");
    expect(projected?.markPoint?.data?.[0]?.coord).toEqual(["2047-04-15", 0]);
    expect(projected?.markPoint?.label?.formatter).toBe("Paid off Apr 2047");
    expect(extras?.markPoint?.data?.[0]?.coord).toEqual(["2045-06-15", 0]);
    expect(extras?.markPoint?.label?.formatter).toBe("With extras Jun 2045");
  });

  it("ticks the axis by year, keeping the first and last dates", () => {
    const axis = buildLoanBalanceOption(chart, TODAY).xAxis as {
      data: string[];
      axisLabel: { interval: (index: number) => boolean; formatter: (value: string) => string };
    };
    const { interval, formatter } = axis.axisLabel;
    expect(interval(0)).toBe(true);
    expect(interval(axis.data.length - 1)).toBe(true);
    expect(interval(axis.data.indexOf("2027-01-31"))).toBe(true);
    expect(interval(axis.data.indexOf("2026-12-31"))).toBe(false);
    expect(formatter("2027-01-31")).toBe("2027");
  });

  it("drops the extras line entirely when the terms record no cap", () => {
    const capNull: LoanScheduleChart = {
      ...chart,
      withExtras: null,
      payoffWithExtrasDate: null,
      yearlyExtraCapCents: null,
    };
    const lines = seriesOf(buildLoanBalanceOption(capNull, TODAY));
    expect(lines.map((s) => s.name)).toEqual(["Actual", "Projected"]);
    expect(axisData(buildLoanBalanceOption(capNull, TODAY))).not.toContain("2045-06-15");
  });

  it("draws only the ledger once the loan is paid off, payoff label on the zero line", () => {
    const paidOff: LoanScheduleChart = {
      actual: [
        { date: "2026-01-31", balanceCents: 10_150 },
        { date: "2026-07-15", balanceCents: 0 },
      ],
      projected: [],
      withExtras: null,
      payoffDate: "2026-02-15",
      payoffWithExtrasDate: null,
      yearlyExtraCapCents: 10_000_00,
    };
    const option = buildLoanBalanceOption(paidOff, TODAY);
    const lines = seriesOf(option);
    expect(lines.map((s) => s.name)).toEqual(["Actual"]);
    // Story 14.11: the empty Projected series used to swallow the payoff label with it;
    // the day the loan closed still rides the zero line, on the Actual line now.
    expect(lines[0]?.markPoint?.data?.[0]?.coord).toEqual(["2026-02-15", 0]);
    expect(lines[0]?.markPoint?.label?.formatter).toBe("Paid off Feb 2026");
    // The payoff day gets its axis slot even though no series plots that date.
    expect(axisData(option)).toContain("2026-02-15");
  });
});

describe("loanBalanceAriaLabel", () => {
  it("names today’s balance and both payoff dates", () => {
    expect(loanBalanceAriaLabel(chart)).toBe(
      "Balance over time: $590,772 today; projected paid off Apr 2047; with extras, Jun 2045.",
    );
  });

  it("names only the lines that exist", () => {
    const capNull: LoanScheduleChart = {
      ...chart,
      withExtras: null,
      payoffWithExtrasDate: null,
      yearlyExtraCapCents: null,
    };
    expect(loanBalanceAriaLabel(capNull)).toBe(
      "Balance over time: $590,772 today; projected paid off Apr 2047.",
    );
    const paidOff: LoanScheduleChart = { ...chart, projected: [] };
    expect(loanBalanceAriaLabel(paidOff)).toBe("Balance over time: paid off Apr 2047.");
  });
});

describe("LoanBalanceChart", () => {
  it("lists the three lines in the legend and states the extras assumption", () => {
    render(<LoanBalanceChart chart={chart} today={TODAY} />);
    expect(screen.getByRole("heading", { name: "Balance over time" })).toBeTruthy();
    expect(screen.getByText("The line you’re trying to get to zero.")).toBeTruthy();
    expect(screen.getByText("Actual")).toBeTruthy();
    expect(screen.getByText("Projected")).toBeTruthy();
    expect(screen.getByText("With extras")).toBeTruthy();
    expect(screen.getByTestId("loan-balance-chart").getAttribute("aria-label")).toContain(
      "with extras, Jun 2045",
    );
    expect(screen.getByText("If you paid extras up to your $10,000 a year cap.")).toBeTruthy();
  });

  it("swaps the canvas for the balance-by-year table and back", () => {
    render(<LoanBalanceChart chart={chart} today={TODAY} />);
    fireEvent.click(screen.getByTestId("loan-balance-view-toggle"));
    const table = screen.getByRole("region", { name: "Balance over time by year" });
    expect(screen.queryByTestId("loan-balance-chart")).toBeNull();
    // Year rows for the whole span, each line's year-end value, blanks where a line stops.
    const rows = table.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(22); // 2026 through 2047
    const cells = (row: Element | undefined): string[] =>
      [...(row?.querySelectorAll("td") ?? [])].map((td) => td.textContent ?? "");
    expect(cells(rows[0])).toEqual(["$590,772.13", "$589,500.00", "$587,000.00"]);
    // 2027: the ledger line stopped last year, so its cell stays blank.
    expect(cells(rows[1])).toEqual(["", "$588,200.00", ""]);
    // 2045: the extras run reaches zero; 2046 carries nothing until the plain payoff.
    expect(cells(rows[19])[2]).toBe("$0.00");
    expect(cells(rows[20])).toEqual(["", "", ""]);
    expect(cells(rows[21])[1]).toBe("$0.00");
    expect(table.textContent).toContain("Paid off Apr 2047 · with extras Jun 2045.");
    fireEvent.click(screen.getByTestId("loan-balance-view-toggle"));
    expect(screen.getByTestId("loan-balance-chart")).toBeTruthy();
  });

  it("renders the table on a phone, with no toggle that cannot switch back", () => {
    const width = window.innerWidth;
    window.innerWidth = 500;
    try {
      render(<LoanBalanceChart chart={chart} today={TODAY} />);
      expect(screen.getByRole("region", { name: "Balance over time by year" })).toBeTruthy();
      expect(screen.queryByTestId("loan-balance-view-toggle")).toBeNull();
    } finally {
      window.innerWidth = width;
    }
  });

  it("shows only the lines the payload carries", () => {
    const capNull: LoanScheduleChart = {
      ...chart,
      withExtras: null,
      payoffWithExtrasDate: null,
      yearlyExtraCapCents: null,
    };
    render(<LoanBalanceChart chart={capNull} today={TODAY} />);
    expect(screen.queryByText("With extras")).toBeNull();
    expect(screen.queryByText(/a year cap/)).toBeNull();
    fireEvent.click(screen.getByTestId("loan-balance-view-toggle"));
    expect(screen.getByRole("region", { name: "Balance over time by year" })).toBeTruthy();
    // Without the extras run there is no second payoff label anywhere.
    expect(screen.queryByText(/with extras/i)).toBeNull();
  });
});

// Story 14.4: the what-if card's typed extras drive the thin line, replacing the cap
// assumption until the inputs clear; the legend and both payoff labels follow the override.
describe("extras override (story 14.4)", () => {
  const override = [
    { date: "2026-07-15", balanceCents: 59_077_213 },
    { date: "2042-07-15", balanceCents: 0 },
  ];

  it("draws the scenario points instead of the cap assumption", () => {
    const option = buildLoanBalanceOption(chart, TODAY, override);
    const dates = axisData(option);
    const extras = seriesOf(option).find((s) => s.name === "With extras");
    expect(extras?.data?.[dates.indexOf("2042-07-15")]).toBe(0);
    expect(dates).not.toContain("2045-06-15"); // the cap run is gone, points and all
    expect(extras?.markPoint?.data?.[0]?.coord).toEqual(["2042-07-15", 0]);
    expect(extras?.markPoint?.label?.formatter).toBe("With extras Jul 2042");
  });

  it("dates the spoken line off the scenario and falls back when it clears", () => {
    expect(loanBalanceAriaLabel(chart, override)).toContain("with extras, Jul 2042");
    expect(loanBalanceAriaLabel(chart, null)).toContain("with extras, Jun 2045");
    expect(loanBalanceAriaLabel(chart, [])).toContain("with extras, Jun 2045");
  });

  it("draws the thin line for a scenario even when the terms record no cap", () => {
    const capNull: LoanScheduleChart = {
      ...chart,
      withExtras: null,
      payoffWithExtrasDate: null,
      yearlyExtraCapCents: null,
    };
    const lines = seriesOf(buildLoanBalanceOption(capNull, TODAY, override));
    expect(lines.map((s) => s.name)).toContain("With extras");
  });

  it("keeps the legend but retires the cap caption while the scenario drives the line", () => {
    render(<LoanBalanceChart chart={chart} today={TODAY} extrasOverride={override} />);
    expect(screen.getByText("With extras")).toBeTruthy();
    expect(screen.queryByText(/a year cap/)).toBeNull();
    expect(screen.getByTestId("loan-balance-chart").getAttribute("aria-label")).toContain(
      "with extras, Jul 2042",
    );
  });

  it("presents the same scenario numbers in table mode", () => {
    render(<LoanBalanceChart chart={chart} today={TODAY} extrasOverride={override} />);
    fireEvent.click(screen.getByTestId("loan-balance-view-toggle"));
    const table = screen.getByRole("region", { name: "Balance over time by year" });
    const cells = (row: Element | undefined): string[] =>
      [...(row?.querySelectorAll("td") ?? [])].map((td) => td.textContent ?? "");
    // The extras column is the scenario's: zero in 2042, where the thin line now ends...
    expect(cells(table.querySelectorAll("tbody tr")[16])[2]).toBe("$0.00");
    // ...and blank from 2043 on, where only the GET's cap run used to reach.
    expect(cells(table.querySelectorAll("tbody tr")[17])[2]).toBe("");
    // The footnote dates off the scenario too.
    expect(table.textContent).toContain("Paid off Apr 2047 · with extras Jul 2042.");
    expect(table.textContent).not.toContain("Jun 2045");
  });
});
