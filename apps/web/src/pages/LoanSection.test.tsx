// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
}));

afterEach(cleanup);
beforeEach(() => {
  vi.resetAllMocks();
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
    yearlyExtraCapCents: null,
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

  it("offers the terms message when the loan has no terms", async () => {
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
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
      schedule: seededFacts,
    });
    renderSection();
    expect(await screen.findByText("Interest you’ve entered")).toBeTruthy();
    expect(screen.getByText("Add interest from a statement to see the split.")).toBeTruthy();
    expect(screen.getByText("+ Add from a statement")).toBeTruthy();
  });

  it("adds a quarter from the statement form, in cents, and refreshes the schedule", async () => {
    const user = userEvent.setup();
    vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
      accountId: "loan-1",
      accountName: "Fortnightly home loan",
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
});
