// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { LoanWhatIfExtras } from "../api.ts";
import { LoanWhatIfCard, type WhatIfValues } from "./LoanWhatIfCard.tsx";

afterEach(cleanup);

/** The card is controlled; this host types into it like LoanSection does. */
function renderCard(
  extras: LoanWhatIfExtras | null = null,
  error: string | null = null,
  baselinePayoffDate = "2047-04-15",
) {
  function Host() {
    const [values, setValues] = useState<WhatIfValues>({ extra: "", oneOff: "", oneOffDate: "" });
    return (
      <LoanWhatIfCard
        values={values}
        onChange={(field, value) => setValues((previous) => ({ ...previous, [field]: value }))}
        extras={extras}
        baselinePayoffDate={baselinePayoffDate}
        error={error}
      />
    );
  }
  render(<Host />);
}

/** A typed $500.00 a month + $5,000.00 in Dec, under the $10,000.00 cap (the mockup's run). */
const extras: LoanWhatIfExtras = {
  payoffDate: "2042-07-15",
  monthsToPayoff: 192,
  interestStillToPayCents: 40_000_000,
  monthsSooner: 53,
  interestSavedCents: 8_349_800,
  capped: false,
  usedThisFyCents: 900_000,
  capCents: 10_000_00,
  points: [
    { date: "2026-07-15", balanceCents: 59_077_213 },
    { date: "2042-07-15", balanceCents: 0 },
  ],
};

describe("LoanWhatIfCard", () => {
  it("shows the fields and an invitation while nothing is typed", () => {
    renderCard();
    expect(screen.getByRole("heading", { name: "What if I pay extra?" })).toBeTruthy();
    expect(screen.getByText("Try it out. Nothing here is saved.")).toBeTruthy();
    expect(screen.getByLabelText("Extra every month")).toBeTruthy();
    expect(screen.getByLabelText("One-off extra")).toBeTruthy();
    expect(screen.getByLabelText("One-off on")).toBeTruthy();
    expect(screen.getByText("Type an amount to see the difference.")).toBeTruthy();
    // The date belongs to the one-off; it wakes when the amount does.
    expect((screen.getByLabelText("One-off on") as HTMLInputElement).disabled).toBe(true);
  });

  it("answers typed extras over the baseline and names the cap without spending it", () => {
    renderCard(extras);
    expect(screen.getByText("Jul 2042")).toBeTruthy();
    expect(screen.getByText("4 years 5 months sooner than Apr 2047")).toBeTruthy();
    expect(screen.getByText("$83,498")).toBeTruthy();
    expect(screen.getByText("over the life of the loan")).toBeTruthy();
    const cap = screen.getByTestId("loan-what-if-cap");
    expect(cap.textContent).toBe("Your contract caps extras at $10,000 a year.");
  });

  it("says its piece when the run is at or over the cap", () => {
    renderCard({ ...extras, capped: true, usedThisFyCents: 1_000_004 });
    const cap = screen.getByTestId("loan-what-if-cap");
    expect(cap.textContent).toBe(
      "Your contract caps extras at $10,000 a year. This uses $10,000 of it this financial year.",
    );
  });

  it("counts the sentence in when the usage lands exactly on the cap, untrimmed", () => {
    // capped means "the scenario was trimmed"; usage that exactly meets the cap is at the
    // cap too, so the second sentence belongs there even though nothing had to be cut.
    renderCard({ ...extras, capped: false, usedThisFyCents: 1_000_000 });
    const cap = screen.getByTestId("loan-what-if-cap");
    expect(cap.textContent).toBe(
      "Your contract caps extras at $10,000 a year. This uses $10,000 of it this financial year.",
    );
  });

  it("stays quiet about caps the contract does not carry", () => {
    renderCard({ ...extras, capCents: null, usedThisFyCents: 0 });
    expect(screen.queryByTestId("loan-what-if-cap")).toBeNull();
  });

  it("shows the server’s refusal in the outputs’ place", () => {
    renderCard(null, "A one-off extra needs the date it is paid on");
    expect(screen.getByText("A one-off extra needs the date it is paid on")).toBeTruthy();
    expect(screen.queryByText("Type an amount to see the difference.")).toBeNull();
  });

  it("announces every answer politely and types through to the host", () => {
    renderCard(extras);
    const live = screen.getByText("Paid off").closest("[aria-live]") as HTMLElement;
    expect(live.getAttribute("aria-live")).toBe("polite");
    fireEvent.change(screen.getByLabelText("Extra every month"), { target: { value: "500" } });
    expect((screen.getByLabelText("Extra every month") as HTMLInputElement).value).toBe("500");
    fireEvent.change(screen.getByLabelText("One-off extra"), { target: { value: "5000" } });
    expect((screen.getByLabelText("One-off on") as HTMLInputElement).disabled).toBe(false);
  });
});
