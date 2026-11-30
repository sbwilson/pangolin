// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../api.ts";
import { type AccountView, ApiError, type Me } from "../api.ts";
import { LoanSection } from "./LoanSection.tsx";

vi.mock("../api.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.ts")>()),
  fetchLoanSchedule: vi.fn(),
  addLoanInterestEntry: vi.fn(),
  deleteLoanInterestEntry: vi.fn(),
  fetchLoanWhatIf: vi.fn(),
  fetchAccount: vi.fn(),
  fetchAccountBalance: vi.fn(),
  fetchAccountProperty: vi.fn(),
  fetchInstitutions: vi.fn(),
  updateAccount: vi.fn(),
}));

afterEach(cleanup);
beforeEach(() => {
  vi.resetAllMocks();
  // Story 14.9: the loan reads as unlinked unless a test says otherwise.
  vi.mocked(api.fetchAccountProperty).mockResolvedValue({ linked: false });
});

const me: Me = {
  personId: "p-alex",
  displayName: "Alex",
  colour: "#000000",
  authAt: "2026-07-15T00:00:00Z",
  canInvite: false,
  demo: false,
  enrolment: "complete",
  needs: [],
  recoveryCodes: { issued: true, remaining: 10 },
  partner: { personId: "p-sam", displayName: "Sam" },
};

const account: AccountView = {
  id: "loan-1",
  name: "Fortnightly home loan",
  type: "home_loan",
  currency: "AUD",
  isPrivate: false,
  institutionId: "i1",
  openedOn: null,
  closedOn: null,
  isSavings: false,
  lowBalanceThresholdCents: 0,
  owners: [
    { personId: "p-alex", shareBp: 5000 },
    { personId: "p-sam", shareBp: 5000 },
  ],
  pool: "shared",
  lastImport: null,
};

/** The seeded tracer loan, as the route answers on the seed's today. */
const seededFacts = {
  terms: {
    accountId: "loan-1",
    lender: "Harbour Bank",
    loanType: "principal_and_interest",
    borrowedCents: 60_000_000,
    startOn: "2026-01-15",
    termMonths: 360,
    repaymentCents: 200_000,
    repaymentCadence: "fortnightly",
    comparisonRate: "6.42",
    yearlyExtraCapCents: 10_000_00,
    offsetAccountId: null,
  },
  rateChanges: [
    { effectiveFrom: "2026-01-15", rate: "6" },
    { effectiveFrom: "2026-07-15", rate: "6.5" },
  ],
  currentRate: "6.5",
  monthlyRepaymentCents: 433_333,
  stillOwedCents: 59_077_213,
  repaidPercent: 2,
  interestStillToPayCents: 48_508_468,
  totalInterestCents: 50_619_012,
  monthsToPayoff: 256,
  payoffDate: "2047-04-15",
  nextDueDate: "2026-07-16",
  interestPaidCents: null,
  // The seeded loan's Balance-over-time lines (story 14.3): the ledger's walk to today, the
  // corrected projection to Apr 2047 and the $10,000-a-year-cap assumption to Jun 2045.
  chart: {
    actual: [
      { date: "2026-01-31", balanceCents: 59_866_667 },
      { date: "2026-06-30", balanceCents: 59_189_934 },
      { date: "2026-07-15", balanceCents: 59_077_213 },
    ],
    projected: [
      { date: "2026-07-15", balanceCents: 59_077_213 },
      { date: "2047-04-15", balanceCents: 0 },
    ],
    withExtras: [
      { date: "2026-07-15", balanceCents: 59_077_213 },
      { date: "2045-06-15", balanceCents: 0 },
    ],
    payoffDate: "2047-04-15",
    payoffWithExtrasDate: "2045-06-15",
    yearlyExtraCapCents: 10_000_00,
  },
} as const;

function renderSection(today = "2026-07-15") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <LoanSection account={account} me={me} today={today} />
    </QueryClientProvider>,
  );
}

describe("LoanSection", () => {
  it("shows the header line, progress line and four tiles for a loan with terms", async () => {
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: seededFacts,
    });
    renderSection();
    // Header line: lender · type · in-force and comparison rate · term/start · share.
    const header = (await screen.findByText("Harbour Bank")).parentElement as HTMLElement;
    expect(header.textContent).toContain("Principal & interest");
    expect(header.textContent).toContain("6.5% nominal");
    expect(header.textContent).toContain("6.42% effective");
    expect(header.textContent).toContain("30 years from Jan 2026");
    expect(header.textContent).toContain("Yours: 50%");
    // Progress line with the real fortnightly figure and the next due date.
    expect(await screen.findByRole("img", { name: "2% repaid" })).toBeTruthy();
    expect(screen.getByText("2% repaid")).toBeTruthy();
    expect(screen.getByText(/next \$2,000\.00 on 16 Jul 2026/)).toBeTruthy();
    // The four KPI tiles.
    expect(screen.getByText("Still owed")).toBeTruthy();
    expect(screen.getByText("$590,772.13")).toBeTruthy();
    expect(screen.getByText("of $600,000.00 borrowed")).toBeTruthy();
    expect(screen.getByText("Paid off")).toBeTruthy();
    expect(screen.getByText("Apr 2047")).toBeTruthy();
    expect(screen.getByText("Interest paid")).toBeTruthy();
    expect(screen.getByText("—")).toBeTruthy();
    expect(screen.getByText("nothing entered yet")).toBeTruthy();
    expect(screen.getByText("Interest still to pay")).toBeTruthy();
    expect(screen.getByText("$485,084.68")).toBeTruthy();
    // The schedule caption from the Loan Detail screen.
    expect(screen.getByText("Estimate: worked out from the rate and term.")).toBeTruthy();
  });

  it("reads a paid-off loan closed: no next-payment line, no countdown captions, honest what-if (story 14.11)", async () => {
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: {
        ...seededFacts,
        // Story 14.11: a linked offset must not smuggle scenario POSTs back onto a closed loan.
        terms: { ...seededFacts.terms, offsetAccountId: "offset-1" },
        stillOwedCents: 0,
        repaidPercent: 100,
        interestStillToPayCents: 0,
        payoffDate: "2026-03-15",
        nextDueDate: null,
        chart: {
          ...seededFacts.chart,
          projected: [],
          withExtras: null,
          payoffDate: "2026-03-15",
          payoffWithExtrasDate: null,
        },
      },
    });
    renderSection();
    expect(await screen.findByText("100% repaid")).toBeTruthy();
    // The defect: the next-due line was captioned on a loan that has no next payment, and
    // the paid-off tile counted down "~1 year from today" off the clamped months.
    expect(screen.queryByText(/next \$2,000\.00 on/)).toBeNull();
    expect(screen.queryByText(/~\d+ years? from today/)).toBeNull();
    expect(screen.getByText("This loan is paid off")).toBeTruthy();
    expect(screen.getByText("Mar 2026")).toBeTruthy();
    expect(screen.getByText("nothing left to pay")).toBeTruthy();
    // The what-if card gives way to the honest state, and no scenario is ever asked for.
    expect(screen.getByTestId("what-if-paid-off").textContent).toContain("This loan is paid off");
    expect(screen.queryByText(/Type an amount/)).toBeNull();
    // The offset card carries its own scenario hooks: a linked offset must stay unmounted
    // on a closed loan too, or it POSTs what-ifs the paid-off loan can never answer.
    expect(screen.queryByTestId("loan-offset-card")).toBeNull();
    expect(api.fetchLoanWhatIf).not.toHaveBeenCalled();
  });

  it("offers the terms message when the loan has no terms", async () => {
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: null,
    });
    renderSection();
    expect(
      await screen.findByText("Add the loan’s rate and term to see the schedule"),
    ).toBeTruthy();
    expect(screen.queryByText(/repaid/)).toBeNull();
    expect(screen.queryByText("$590,772.13")).toBeNull();
    // The plan: the view never offers the interest form to a terms-free loan.
    expect(screen.queryByText("+ Add from a statement")).toBeNull();
    expect(screen.queryByText("Interest you’ve entered")).toBeNull();
  });

  it("offers the terms message when the schedule is refused", async () => {
    // A stored loan the projection cannot walk (repayment below the first month's interest)
    // surfaces as the same message, not figures and not a crash.
    vi.mocked(api.fetchLoanSchedule).mockRejectedValue(new Error("Validation"));
    renderSection();
    expect(
      await screen.findByText("Add the loan’s rate and term to see the schedule"),
    ).toBeTruthy();
    expect(screen.queryByText(/Estimate:/)).toBeNull();
  });

  // Story 14.2: interest entered from a statement, under the tiles.
  const quarterEntry = {
    id: "e-2",
    periodStart: "2026-04-01",
    periodEnd: "2026-06-30",
    interestCents: 900_000,
    principalCents: 300_000,
    source: "user",
  };
  const summerEntry = {
    id: "e-1",
    periodStart: "2026-01-15",
    periodEnd: "2026-03-31",
    interestCents: 850_000,
    principalCents: 350_000,
    source: "user",
  };

  it("shows the empty state and the add button while nothing is entered", async () => {
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: seededFacts,
    });
    renderSection();
    // Only the repayment card asks for the first statement figure; the list says its own piece.
    const barsCard = await screen.findByTestId("loan-repayment-bars-card");
    expect(
      within(barsCard).getByText("Add interest from a statement to see the split."),
    ).toBeTruthy();
    expect(screen.getAllByText("Add interest from a statement to see the split.")).toHaveLength(1);
    expect(
      screen.getByText("No periods entered yet. Add one below to see its split."),
    ).toBeTruthy();
    expect(screen.getByText("+ Add from a statement")).toBeTruthy();
  });

  it("adds a quarter from the statement form, in cents, and refreshes the schedule", async () => {
    const user = userEvent.setup();
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: seededFacts,
    });
    vi.mocked(api.addLoanInterestEntry).mockResolvedValue(quarterEntry);
    renderSection();
    await user.click(await screen.findByText("+ Add from a statement"));
    fireEvent.change(screen.getByLabelText("Period start"), { target: { value: "2026-04-01" } });
    fireEvent.change(screen.getByLabelText("Period end"), { target: { value: "2026-06-30" } });
    await user.type(screen.getByLabelText("Interest from the statement"), "9000");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await vi.waitFor(() =>
      expect(api.addLoanInterestEntry).toHaveBeenCalledWith("loan-1", {
        periodStart: "2026-04-01",
        periodEnd: "2026-06-30",
        interestCents: 900_000,
      }),
    );
    // Success closes the form and refetches the schedule, so the tiles re-project.
    await vi.waitFor(() => expect(api.fetchLoanSchedule).toHaveBeenCalledTimes(2));
    expect(screen.queryByLabelText("Period end")).toBeNull();
    expect(screen.getByText("+ Add from a statement")).toBeTruthy();
  });

  it("lists entered periods newest first with their split, and removes one", async () => {
    const user = userEvent.setup();
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: {
        ...seededFacts,
        interestPaidCents: 1_750_000,
        interestEntries: [summerEntry, quarterEntry],
      },
    });
    vi.mocked(api.deleteLoanInterestEntry).mockResolvedValue(undefined);
    renderSection();
    await vi.waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(2));
    const rows = screen
      .getAllByRole("listitem")
      .map((li) => (li.textContent ?? "").replace(/\s+/g, " "));
    expect(rows[0]).toContain(
      "1 Apr 2026 – 30 Jun 2026 · $9,000.00 interest · $3,000.00 to principal",
    );
    expect(rows[1]).toContain(
      "15 Jan 2026 – 31 Mar 2026 · $8,500.00 interest · $3,500.00 to principal",
    );
    await user.click(screen.getAllByRole("button", { name: "Remove" })[0] as HTMLElement);
    await vi.waitFor(() =>
      expect(api.deleteLoanInterestEntry).toHaveBeenCalledWith("loan-1", "e-2"),
    );
  });

  it("shows the server’s refusal and keeps the form open for the fix", async () => {
    const user = userEvent.setup();
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: seededFacts,
    });
    vi.mocked(api.addLoanInterestEntry).mockRejectedValue(
      new ApiError(
        400,
        "Validation",
        "The period overlaps the entered period 2026-04-01 to 2026-06-30",
      ),
    );
    renderSection();
    await user.click(await screen.findByText("+ Add from a statement"));
    fireEvent.change(screen.getByLabelText("Period start"), { target: { value: "2026-06-01" } });
    fireEvent.change(screen.getByLabelText("Period end"), { target: { value: "2026-07-31" } });
    await user.type(screen.getByLabelText("Interest from the statement"), "100");
    await user.click(screen.getByRole("button", { name: "Add" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("overlaps the entered period");
    expect(screen.getByLabelText("Period end")).toBeTruthy();
  });

  it("refuses an amount that is not money before the server is asked", async () => {
    const user = userEvent.setup();
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: seededFacts,
    });
    renderSection();
    await user.click(await screen.findByText("+ Add from a statement"));
    fireEvent.change(screen.getByLabelText("Period start"), { target: { value: "2026-04-01" } });
    fireEvent.change(screen.getByLabelText("Period end"), { target: { value: "2026-06-30" } });
    await user.type(screen.getByLabelText("Interest from the statement"), "9,000");
    await user.click(screen.getByRole("button", { name: "Add" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Enter the interest as an amount");
    expect(api.addLoanInterestEntry).not.toHaveBeenCalled();
  });

  // Story 14.3: the two chart cards, between the tiles and the interest entries.
  it("charts the balance lines and states the extras assumption", async () => {
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: seededFacts,
    });
    renderSection();
    await screen.findByTestId("loan-balance-card");
    expect(screen.getByRole("heading", { name: "Balance over time" })).toBeTruthy();
    expect(screen.getByText("The line you’re trying to get to zero.")).toBeTruthy();
    expect(screen.getByText("Actual")).toBeTruthy();
    expect(screen.getByText("Projected")).toBeTruthy();
    expect(screen.getByText("With extras")).toBeTruthy();
    expect(screen.getByText("If you paid extras up to your $10,000 a year cap.")).toBeTruthy();
    // Both payoff dates are spoken, so the zero line is not colour-only information.
    const label = screen.getByTestId("loan-balance-chart").getAttribute("aria-label") ?? "";
    expect(label).toContain("projected paid off Apr 2047");
    expect(label).toContain("with extras, Jun 2045");
  });

  it("swaps the balance chart for the balance-by-year table", async () => {
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: seededFacts,
    });
    renderSection();
    const toggle = await screen.findByTestId("loan-balance-view-toggle");
    expect(toggle.textContent).toContain("View as table");
    fireEvent.click(toggle);
    const table = screen.getByRole("region", { name: "Balance over time by year" });
    const cells = [...table.querySelectorAll("tbody tr")].map((tr) =>
      [...tr.querySelectorAll("td")].map((td) => td.textContent ?? ""),
    );
    // 2026's row carries the ledger's today figure and the two forward lines' year ends.
    expect(cells[0]).toEqual(["$590,772.13", "$590,772.13", "$590,772.13"]);
    expect(cells.at(-1)).toEqual(["", "$0.00", ""]); // 2047: the plain payoff
    expect(table.textContent).toContain("Paid off Apr 2047 · with extras Jun 2045.");
  });

  it("draws only Actual and Projected when the terms record no extras cap", async () => {
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: {
        ...seededFacts,
        terms: { ...seededFacts.terms, yearlyExtraCapCents: null },
        chart: {
          ...seededFacts.chart,
          withExtras: null,
          payoffWithExtrasDate: null,
          yearlyExtraCapCents: null,
        },
      },
    });
    renderSection();
    await screen.findByTestId("loan-balance-card");
    expect(screen.getByText("Actual")).toBeTruthy();
    expect(screen.getByText("Projected")).toBeTruthy();
    expect(screen.queryByText("With extras")).toBeNull();
    expect(screen.queryByText(/a year cap/)).toBeNull();
    expect(screen.getByTestId("loan-balance-chart").getAttribute("aria-label")).not.toContain(
      "extras",
    );
  });

  it("draws one bar per entered quarter, and none before the first entry", async () => {
    const user = userEvent.setup();
    // The first read carries the entered quarter; the refetch after the removal carries none.
    vi.mocked(api.fetchLoanSchedule)
      .mockResolvedValueOnce({
        accountId: "loan-1",
        accountName: "Fortnightly home loan",
        pendingRateChangeProposals: 0,
        schedule: {
          ...seededFacts,
          interestPaidCents: 900_000,
          interestEntries: [quarterEntry],
        },
      })
      .mockResolvedValueOnce({
        accountId: "loan-1",
        accountName: "Fortnightly home loan",
        pendingRateChangeProposals: 0,
        schedule: seededFacts,
      });
    vi.mocked(api.deleteLoanInterestEntry).mockResolvedValue(undefined);
    renderSection();
    const barsCard = await screen.findByTestId("loan-repayment-bars-card");
    expect(screen.getByRole("heading", { name: "Where your repayments went" })).toBeTruthy();
    expect(screen.getByTestId("loan-repayment-bars-chart").getAttribute("aria-label")).toBe(
      "Where your repayments went: 1 quarter with an entered figure (Jun 26), " +
        "$3,000.00 principal and $9,000.00 interest.",
    );
    expect(screen.queryByText("Add interest from a statement to see the split.")).toBeNull();
    // AC 2: removing the figure takes the card back to the message, with no canvas left.
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await vi.waitFor(() =>
      expect(api.deleteLoanInterestEntry).toHaveBeenCalledWith("loan-1", "e-2"),
    );
    await vi.waitFor(() =>
      expect(
        within(barsCard).getByText("Add interest from a statement to see the split."),
      ).toBeTruthy(),
    );
    expect(screen.queryByTestId("loan-repayment-bars-chart")).toBeNull();
  });

  // Story 14.4: the compute-only scenario cards, and the extras answer that redraws the
  // chart's thin line and the Paid off tile while the typing lasts.
  const extrasAnswer = {
    accountId: "loan-1",
    baseline: {
      payoffDate: "2047-04-15",
      monthsToPayoff: 230,
      interestStillToPayCents: 48_508_468,
    },
    extras: {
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
    },
    offset: null,
  };

  it("answers typed extras across the card, the tile and the chart line", async () => {
    const user = userEvent.setup();
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: seededFacts,
    });
    vi.mocked(api.fetchLoanWhatIf).mockResolvedValue(extrasAnswer);
    renderSection();
    const card = await screen.findByTestId("loan-what-if-card");
    expect(within(card).getByText("Try it out. Nothing here is saved.")).toBeTruthy();
    await user.type(screen.getByLabelText("Extra every month"), "500");
    await vi.waitFor(() =>
      expect(api.fetchLoanWhatIf).toHaveBeenCalledWith("loan-1", { extraPerPeriodCents: 50_000 }),
    );
    // The card answers over the baseline, and names the cap it stays under.
    expect(await within(card).findByText("Jul 2042")).toBeTruthy();
    expect(within(card).getByText("4 years 5 months sooner than Apr 2047")).toBeTruthy();
    expect(within(card).getByText("$83,498")).toBeTruthy();
    expect(within(card).getByText("Your contract caps extras at $10,000 a year.")).toBeTruthy();
    // Q2-B: the Paid off tile carries the scenario payoff beside the projection's.
    expect(screen.getByText("· Jul 2042 with your extras")).toBeTruthy();
    // And the thin line follows the scenario's points, retiring the cap-assumption caption.
    const canvas = await screen.findByTestId("loan-balance-chart");
    await vi.waitFor(() =>
      expect(canvas.getAttribute("aria-label")).toContain("with extras, Jul 2042"),
    );
    expect(screen.queryByText(/a year cap/)).toBeNull();
  });

  it("clearing the inputs hands the line back to the cap assumption and the tile to the plan", async () => {
    const user = userEvent.setup();
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: seededFacts,
    });
    vi.mocked(api.fetchLoanWhatIf).mockResolvedValue(extrasAnswer);
    renderSection();
    await screen.findByTestId("loan-what-if-card");
    await user.type(screen.getByLabelText("Extra every month"), "500");
    await vi.waitFor(() => expect(screen.getByText("· Jul 2042 with your extras")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Extra every month"), { target: { value: "" } });
    await vi.waitFor(() => expect(screen.queryByText("· Jul 2042 with your extras")).toBeNull());
    await vi.waitFor(() =>
      expect(screen.getByTestId("loan-balance-chart").getAttribute("aria-label")).toContain(
        "with extras, Jun 2045",
      ),
    );
    expect(screen.getByText("If you paid extras up to your $10,000 a year cap.")).toBeTruthy();
  });

  it("shows the server’s refusal when the one-off has no date", async () => {
    const user = userEvent.setup();
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: seededFacts,
    });
    vi.mocked(api.fetchLoanWhatIf).mockRejectedValue(
      new ApiError(400, "Validation", "A one-off extra needs the date it is paid on"),
    );
    renderSection();
    const card = await screen.findByTestId("loan-what-if-card");
    await user.type(screen.getByLabelText("One-off extra"), "5000");
    expect(
      await within(card).findByText("A one-off extra needs the date it is paid on"),
    ).toBeTruthy();
  });

  it("mounts the offset card only when the terms link an offset account", async () => {
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: seededFacts,
    });
    renderSection();
    await screen.findByTestId("loan-what-if-card");
    expect(screen.queryByTestId("loan-offset-card")).toBeNull();

    cleanup();
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: {
        ...seededFacts,
        terms: { ...seededFacts.terms, offsetAccountId: "offset-1" },
      },
    });
    vi.mocked(api.fetchAccount).mockResolvedValue({ id: "offset-1", institutionId: "i1" } as never);
    vi.mocked(api.fetchAccountBalance).mockResolvedValue(3_050_000);
    vi.mocked(api.fetchInstitutions).mockResolvedValue([{ id: "i1", name: "CommBank" }]);
    vi.mocked(api.fetchLoanWhatIf).mockResolvedValue({
      ...extrasAnswer,
      extras: null,
      offset: {
        payoffDate: "2047-04-15",
        monthsToPayoff: 256,
        interestStillToPayCents: 49_944_700,
        monthsSooner: -29,
        interestSavedCents: -9_944_700,
      },
    });
    renderSection();
    const offsetCard = await screen.findByTestId("loan-offset-card");
    expect(
      await within(offsetCard).findByText("Offset · CommBank · $30,500.00 today"),
    ).toBeTruthy();
    await vi.waitFor(() =>
      expect(api.fetchLoanWhatIf).toHaveBeenCalledWith("loan-1", { offsetCents: 0 }),
    );
    expect(await within(offsetCard).findByText("$99,447")).toBeTruthy();
  });
});

// Story 14.6: while a rate-change proposal for the loan waits in Needs review, the section
// says so under its header and links there — on a loan with terms and one without.
describe("LoanSection pending rate-change line", () => {
  function renderWithRouter() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => (
          <QueryClientProvider client={client}>
            <LoanSection account={account} me={me} today="2026-07-15" />
          </QueryClientProvider>
        ),
      }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
      isServer: false,
      origin: "http://localhost",
    });
    return render(<RouterProvider router={router} />);
  }

  it("shows the line linking to Needs review while a proposal is open", async () => {
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 1,
      schedule: seededFacts,
    });
    renderWithRouter();
    const line = await screen.findByText("A rate change from AI waits in Needs review.");
    const link = within(line.parentElement as HTMLElement).getByRole("link", {
      name: "Open in Needs review",
    });
    expect(link.getAttribute("href")).toBe("/review");
  });

  it("is absent at zero and rides the terms-free answer at two", async () => {
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 0,
      schedule: seededFacts,
    });
    const first = renderWithRouter();
    await screen.findByText("Harbour Bank");
    expect(screen.queryByText(/in Needs review\./)).toBeNull();
    first.unmount();

    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
      pendingRateChangeProposals: 2,
      schedule: null,
    });
    renderWithRouter();
    expect(await screen.findByText("2 rate changes from AI wait in Needs review.")).toBeTruthy();
  });
});

// Story 14.9: the property behind the loan, and the loan's own ownership editor.
describe("LoanSection property behind it (14.9)", () => {
  const propertyAccountView: AccountView = {
    ...account,
    id: "prop-1",
    name: "Investment property",
    type: "property",
  };
  const loanSide = {
    linked: true as const,
    role: "loan" as const,
    property: {
      id: "property-1",
      name: "Investment property",
      place: "Newcastle NSW",
      kind: "investment" as const,
      weeklyRentCents: 57_500,
      valueAccountId: "prop-1",
      loanAccountId: "loan-1",
    },
    figures: {
      valuation: { cents: 86_157_500, asOfMonth: "2026-07" },
      loanBalanceCents: 53_258_706,
      equityCents: 32_898_794,
      lvrPermille: 618,
      months: [
        {
          month: "2026-07",
          rentCents: 250_000,
          costsCents: 116_662,
          costsByCategory: [],
          enteredInterestCents: null,
          netCashCents: null,
          principalCents: 381_171,
        },
      ],
      fys: [
        {
          fy: "FY2027",
          rentCents: 250_000,
          costsCents: 116_662,
          enteredInterestCents: null,
          netCashCents: null,
          principalCents: 381_171,
          monthsWithoutInterest: ["2026-07"],
        },
      ],
      gearing: { label: "negative" as const, netCashCents: -799_986 },
    },
    viewerShareBp: 5000,
  };

  function renderWithRouter() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const rootRoute = createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <LoanSection account={account} me={me} today="2026-07-15" />
        </QueryClientProvider>
      ),
    });
    const detailRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/accounts/$id",
      component: () => null,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([detailRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
      isServer: false,
      origin: "http://localhost",
    });
    return render(<RouterProvider router={router} />);
  }

  it("shows the property card with its value, gearing and a way across", async () => {
    vi.mocked(api.fetchAccountProperty).mockResolvedValue(loanSide);
    vi.mocked(api.fetchAccount).mockResolvedValue(propertyAccountView);
    renderWithRouter();
    const card = await screen.findByTestId("property-behind-card");
    expect(card.textContent).toContain("Investment property");
    expect(card.textContent).toContain("Newcastle NSW");
    expect(card.textContent).toContain("$861,575");
    expect(card.textContent).toContain("Negatively geared");
    expect(within(card).getByRole("link", { name: "View property →" }).getAttribute("href")).toBe(
      "/accounts/prop-1",
    );
    expect(await screen.findByTestId("ownership-card")).toBeTruthy();
    expect(api.fetchAccountProperty).toHaveBeenCalledWith("loan-1");
  });

  it("stays absent when the loan has no property — behind card and ownership alike", async () => {
    renderWithRouter();
    await vi.waitFor(() => expect(api.fetchAccountProperty).toHaveBeenCalledWith("loan-1"));
    expect(screen.queryByTestId("property-behind-card")).toBeNull();
    expect(screen.queryByTestId("ownership-card")).toBeNull();
  });

  it("edits the loan's owners through updateAccount", async () => {
    vi.mocked(api.fetchAccountProperty).mockResolvedValue(loanSide);
    vi.mocked(api.fetchAccount).mockResolvedValue(propertyAccountView);
    vi.mocked(api.updateAccount).mockResolvedValue(account);
    renderWithRouter();
    const card = await screen.findByTestId("ownership-card");
    expect(within(card).getByText("Who owns this loan")).toBeTruthy();
    await userEvent.click(within(card).getByRole("button", { name: "All to you" }));
    await userEvent.click(within(card).getByRole("button", { name: "Save" }));
    await vi.waitFor(() =>
      expect(api.updateAccount).toHaveBeenCalledWith("loan-1", {
        owners: [{ personId: "p-alex", shareBp: 10000 }],
      }),
    );
  });
});
