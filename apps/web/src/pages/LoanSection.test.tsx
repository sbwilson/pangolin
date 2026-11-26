// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountView, Me } from "../api.ts";
import * as api from "../api.ts";
import { LoanSection } from "./LoanSection.tsx";

vi.mock("../api.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.ts")>()),
  fetchLoanSchedule: vi.fn(),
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
});
