// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { PropertyMonthFiguresView } from "../api.ts";
import {
  buildPropertyCashOption,
  monthShort,
  PropertyCashChart,
  propertyCashAriaLabel,
} from "./PropertyCashChart.tsx";

afterEach(cleanup);

function month(
  monthId: string,
  rentCents: number,
  interest: number | null,
  costs: number,
  netCash: number | null,
): PropertyMonthFiguresView {
  return {
    month: monthId,
    rentCents,
    costsCents: costs,
    costsByCategory: [],
    enteredInterestCents: interest,
    netCashCents: netCash,
    principalCents: 0,
  };
}

// Newest first, as the server sends them; the builder reverses.
const months = [
  month("2026-07", 250_000, null, 116_662, null),
  month("2026-06", 250_000, 400_000, 116_662, -266_662),
  month("2026-05", 250_000, 400_000, 116_662, -266_662),
];

describe("buildPropertyCashOption", () => {
  it("labels months oldest first and shortens them", () => {
    const option = buildPropertyCashOption(months.slice().reverse(), "#000000");
    const axis = option.xAxis as { data: string[] };
    expect(axis.data).toEqual(["May 26", "Jun 26", "Jul 26"]);
    expect(monthShort("2026-07")).toBe("Jul 26");
  });

  it("keeps missing interest and net cash as null points, never zero", () => {
    const option = buildPropertyCashOption(months.slice().reverse(), "#000000");
    const series = option.series as Array<{ name: string; data: unknown[] }>;
    const interest = series.find((s) => s.name === "Loan interest")!;
    const net = series.find((s) => s.name === "Net cash")!;
    expect(interest.data).toEqual([-400_000, -400_000, null]);
    expect(net.data).toEqual([-266_662, -266_662, null]);
    const line = net as unknown as { connectNulls: boolean };
    expect(line.connectNulls).toBe(false);
  });

  it("stacks interest and costs and divides the financial years at July", () => {
    const option = buildPropertyCashOption(months.slice().reverse(), "#000000");
    const series = option.series as Array<{ name: string; stack?: string }>;
    expect(series.find((s) => s.name === "Loan interest")!.stack).toBe("out");
    expect(series.find((s) => s.name === "Running costs")!.stack).toBe("out");
    const rent = series.find((s) => s.name === "Rent")! as unknown as {
      markLine: { data: Array<{ xAxis: string }> };
    };
    expect(rent.markLine.data).toEqual([{ xAxis: "Jul 26" }]);
  });
});

describe("propertyCashAriaLabel", () => {
  it("states the newest month's net cash, naming a gap", () => {
    expect(propertyCashAriaLabel(months.slice().reverse())).toContain("missing");
    expect(propertyCashAriaLabel([months[1]!])).toContain("-$2,666.62");
  });
});

describe("PropertyCashChart", () => {
  it("toggles to the months table and renders missing states there", async () => {
    const { container } = render(<PropertyCashChart months={months} rentColor="#000000" />);
    expect(screen.getByText("Rent in, costs out")).toBeTruthy();
    expect(screen.getByText("Loan interest (entered from statements)")).toBeTruthy();
    await userEvent.click(screen.getByTestId("property-cash-view-toggle"));
    expect(await screen.findByText("View as chart")).toBeTruthy();
    // The July gap stands as "missing" in two columns, never as $0.
    expect(screen.getAllByText("missing")).toHaveLength(2);
    expect(screen.getByText("May 26")).toBeTruthy();
    // Story 14.11 CI fix: the table scrolls at 320 px, so its region must be
    // keyboard-reachable (axe scrollable-region-focusable).
    const scrollContainer = container.querySelector(".overflow-x-auto");
    expect(scrollContainer?.getAttribute("tabIndex")).toBe("0");
  });
});
