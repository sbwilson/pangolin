// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../api.ts";
import { type AccountView, ApiError, type Me } from "../api.ts";
import { type Session, SessionContext } from "../session.tsx";
import { AccountsPage } from "./AccountsPage.tsx";

vi.mock("../api.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.ts")>()),
  listAccounts: vi.fn(),
  listPropertyCards: vi.fn(),
  fetchInstitutions: vi.fn(),
  fetchAccountBalance: vi.fn(),
  fetchLoanSchedule: vi.fn(),
  createAccount: vi.fn(),
  updateAccount: vi.fn(),
  setAccountPrivacy: vi.fn(),
  addLoanByHand: vi.fn(),
}));

afterEach(cleanup);
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.fetchInstitutions).mockResolvedValue([{ id: "i1", name: "Harbour Bank" }]);
  vi.mocked(api.fetchAccountBalance).mockResolvedValue(123_456);
  vi.mocked(api.listPropertyCards).mockResolvedValue([]);
  // Loans default to "no terms yet": the "% repaid" caption only shows where terms exist.
  vi.mocked(api.fetchLoanSchedule).mockResolvedValue({
    accountId: "a4",
    accountName: "Mortgage",
    pendingRateChangeProposals: 0,
    schedule: null,
  });
});

const me: Me = {
  personId: "p-alex",
  displayName: "Alex",
  colour: "#000000",
  authAt: "2026-10-07T00:00:00Z",
  canInvite: false,
  demo: false,
  enrolment: "complete",
  needs: [],
  recoveryCodes: { issued: true, remaining: 10 },
  partner: { personId: "p-sam", displayName: "Sam" },
};

/** `YYYY-MM-DD` of `days` ago, as the page's own local-day clock sees it. */
function daysAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const both = [
  { personId: "p-alex", shareBp: 5000 },
  { personId: "p-sam", shareBp: 5000 },
];

const account = (over: Partial<AccountView> = {}): AccountView => ({
  id: "a1",
  name: "Joint everyday",
  type: "transaction",
  currency: "AUD",
  isPrivate: false,
  institutionId: "i1",
  openedOn: null,
  closedOn: null,
  isSavings: false,
  lowBalanceThresholdCents: 0,
  owners: both,
  pool: "shared",
  lastImport: { through: daysAgo(2), source: "ofx", importedAt: "2026-10-05T04:05:00.000Z" },
  ...over,
});

const session: Session = {
  me,
  signOut: vi.fn(),
  refresh: vi.fn(),
  signedIn: vi.fn(),
  signedUp: vi.fn(),
  token: "",
};

function renderPage() {
  const root = createRootRoute({ component: AccountsPage });
  const detail = createRoute({
    getParentRoute: () => root,
    path: "/accounts/$id",
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([detail]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    isServer: false,
    origin: "http://localhost",
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SessionContext.Provider value={session}>
        <RouterProvider router={router} />
      </SessionContext.Provider>
    </QueryClientProvider>,
  );
  return router;
}

describe("AccountsPage", () => {
  it("groups the accounts, says quietly when there are no properties and shows the right balances", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([
      account(),
      account({ id: "a2", name: "Rainy day", type: "savings" }),
      account({ id: "a3", name: "Visa", type: "credit_card" }),
      account({ id: "a4", name: "Mortgage", type: "home_loan" }),
      account({ id: "a5", name: "Shares", type: "brokerage" }),
      account({ id: "a6", name: "Ute", type: "vehicle" }),
    ]);
    renderPage();
    for (const [label, name] of [
      ["Cash · 1", "Joint everyday"],
      ["Savings · 1", "Rainy day"],
      ["Cards · 1", "Visa"],
      ["Loans · 1", "Mortgage"],
      ["Investments · 1", "Shares"],
      ["Other · 1", "Ute"],
    ] as const) {
      const heading = await screen.findByRole("heading", { name: label });
      const group = heading.closest("section") as HTMLElement;
      expect(within(group).getByRole("link", { name })).toBeTruthy();
    }
    // Story 14.9: no properties is a quiet line, not a card with an affordance.
    expect(screen.getByTestId("properties-empty")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /^Properties/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Add property/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /property/i })).toBeNull();
    // Only the cash types have a balance, and the web shows the server's figure as is.
    expect(api.fetchAccountBalance).toHaveBeenCalledTimes(4);
    const shares = screen.getByRole("link", { name: "Shares" }).closest("li") as HTMLElement;
    expect(within(shares).queryByText("$1,234.56")).toBeNull();
    const everyday = screen.getByRole("link", { name: "Joint everyday" }).closest("li");
    expect(await within(everyday as HTMLElement).findByText("$1,234.56")).toBeTruthy();
  });

  it("lists one row per property with its card figures and links", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([
      account({ id: "prop-1", name: "Investment property", type: "property", owners: both }),
    ]);
    vi.mocked(api.listPropertyCards).mockResolvedValue([
      {
        property: {
          id: "property-1",
          name: "Investment property",
          place: "Newcastle NSW",
          kind: "investment",
          weeklyRentCents: 57_500,
          valueAccountId: "prop-1",
          loanAccountId: "loan-1",
        },
        valueCents: 86_157_500,
        valueAsOfMonth: "2026-07",
        loanName: "Investment property loan",
        monthlyRentCents: 250_000,
        netCashCents: -799_986,
        netCashMonths: 3,
        viewerShareBp: 6000,
      },
    ]);
    renderPage();
    const row = await screen.findByTestId("property-row");
    expect(within(row).getByText(/Investment property · Newcastle NSW/)).toBeTruthy();
    expect(within(row).getByText("$861,575")).toBeTruthy();
    expect(within(row).getByText("Jul 2026")).toBeTruthy();
    expect(within(row).getByText("$2,500.00")).toBeTruthy();
    expect(within(row).getByText("-$2,666.62")).toBeTruthy(); // net cash / months elapsed
    expect(
      within(row).getByRole("link", { name: "Investment property loan" }).getAttribute("href"),
    ).toBe("/accounts/loan-1");
    expect(
      within(row).getByRole("link", { name: "Open Investment property" }).getAttribute("href"),
    ).toBe("/accounts/prop-1");
    // The property account never joins the type groups (the card owns it).
    expect(screen.queryByRole("heading", { name: /Other/ })).toBeNull();
  });

  it("shows an unvalued property card without figures", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([
      account({ id: "prop-1", name: "Investment property", type: "property" }),
    ]);
    vi.mocked(api.listPropertyCards).mockResolvedValue([
      {
        property: {
          id: "property-1",
          name: "Holiday flat",
          place: null,
          kind: "home",
          weeklyRentCents: null,
          valueAccountId: "prop-1",
          loanAccountId: null,
        },
        valueCents: null,
        valueAsOfMonth: null,
        loanName: null,
        monthlyRentCents: null,
        netCashCents: null,
        netCashMonths: 0,
        viewerShareBp: null,
      },
    ]);
    renderPage();
    const row = await screen.findByTestId("property-row");
    expect(within(row).getByText(/Home/)).toBeTruthy();
    expect(within(row).getAllByText("—")).toHaveLength(3);
    expect(within(row).getByText("no valuation")).toBeTruthy();
    expect(within(row).getByText("No loan")).toBeTruthy();
  });

  it("marks a stale account in the warning colour and a private one with a lock", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([
      account({
        id: "a1",
        name: "Old",
        lastImport: { through: daysAgo(46), source: "csv", importedAt: "2026-10-05T04:05:00.000Z" },
      }),
      account({
        id: "a2",
        name: "Fresh",
        lastImport: { through: daysAgo(45), source: "csv", importedAt: "2026-10-05T04:05:00.000Z" },
      }),
      account({
        id: "a3",
        name: "Mine",
        isPrivate: true,
        owners: [{ personId: "p-alex", shareBp: 10000 }],
        pool: "p-alex",
        lastImport: null,
      }),
    ]);
    renderPage();
    const old = (await screen.findByRole("link", { name: "Old" })).closest("li") as HTMLElement;
    const caption = within(old).getByText(/\(stale\)/);
    expect(caption.className).toContain("text-warning");
    const fresh = screen.getByRole("link", { name: "Fresh" }).closest("li") as HTMLElement;
    expect(within(fresh).queryByText(/stale/)).toBeNull();
    expect(within(fresh).getByText(/^imported up to \d+ \w{3} from csv, \d\d:\d\d$/)).toBeTruthy();
    // No import at all reads as such and is never stale.
    const none = screen.getByRole("link", { name: "Mine" }).closest("li") as HTMLElement;
    expect(within(none).getByText("No imports yet")).toBeTruthy();
    const mine = screen.getByRole("link", { name: "Mine" }).closest("li") as HTMLElement;
    expect(within(mine).getByRole("img", { name: "Private" })).toBeTruthy();
    expect(within(old).queryByRole("img", { name: "Private" })).toBeNull();
  });

  it("creates an account for its owner", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([]);
    vi.mocked(api.createAccount).mockResolvedValue(account({ name: "Holiday" }));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Add account" }));
    await user.type(screen.getByLabelText("Name"), "Holiday");
    await user.selectOptions(screen.getByLabelText("Type"), "savings");
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Add account" }),
    );
    await waitFor(() => expect(api.createAccount).toHaveBeenCalledTimes(1));
    expect(api.createAccount).toHaveBeenCalledWith({
      name: "Holiday",
      type: "savings",
      currency: "AUD",
      isPrivate: false,
      owners: [{ personId: "p-alex", shareBp: 10000 }],
      isSavings: false,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("splits the shares evenly when a second owner is ticked", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([]);
    vi.mocked(api.createAccount).mockResolvedValue(account());
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Add account" }));
    await user.type(screen.getByLabelText("Name"), "Joint");
    await user.click(screen.getByRole("checkbox", { name: "Sam" }));
    expect((screen.getByLabelText("Alex share (%)") as HTMLInputElement).value).toBe("50");
    expect((screen.getByLabelText("Sam share (%)") as HTMLInputElement).value).toBe("50");
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Add account" }),
    );
    await waitFor(() => expect(api.createAccount).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createAccount).mock.calls[0]?.[0].owners).toEqual(both);
  });

  it("shows the server's message when it refuses an owner change", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([account()]);
    vi.mocked(api.updateAccount).mockRejectedValue(
      new ApiError(400, "Validation", "You can only join this account, not change its owners"),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Edit Joint everyday" }));
    await user.click(screen.getByRole("checkbox", { name: "Sam" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "You can only join this account, not change its owners",
    );
    expect(api.updateAccount).toHaveBeenCalledWith("a1", {
      owners: [{ personId: "p-alex", shareBp: 10000 }],
    });
  });

  it("shows a privacy refusal and what the server listed with it", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([
      account({
        isPrivate: true,
        owners: [{ personId: "p-alex", shareBp: 10000 }],
        pool: "p-alex",
      }),
    ]);
    vi.mocked(api.setAccountPrivacy).mockRejectedValue(
      new ApiError(409, "Conflict", "These are private to Alex and cannot be used yet", {
        payees: [{ name: "Corner Cafe" }],
        tags: [{ name: "Holiday" }],
        activities: [],
        owners: [{ personId: "p-alex", displayName: "Alex" }],
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Edit Joint everyday" }));
    await user.click(screen.getByRole("button", { name: "Make public" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("These are private to Alex and cannot be used yet");
    expect(alert.textContent).toContain('payee "Corner Cafe"');
    expect(alert.textContent).toContain('tag "Holiday"');
    expect(alert.textContent).toContain("Owners: Alex");
    expect(api.setAccountPrivacy).toHaveBeenCalledWith("a1", false);
  });

  it("shows the server's message when it refuses to make an account private", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([account({ owners: [both[0] as never] })]);
    vi.mocked(api.setAccountPrivacy).mockRejectedValue(
      new ApiError(409, "Conflict", "The account has splits for someone other than its owner"),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Edit Joint everyday" }));
    await user.click(screen.getByRole("button", { name: "Make private" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The account has splits for someone other than its owner",
    );
  });
  it("makes a private account for its owner only", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([]);
    vi.mocked(api.createAccount).mockResolvedValue(account());
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Add account" }));
    await user.type(screen.getByLabelText("Name"), "Mine");
    await user.click(screen.getByRole("checkbox", { name: "Sam" }));
    await user.click(screen.getByRole("checkbox", { name: /^Private/ }));
    const sam = screen.getByRole("checkbox", { name: "Sam" }) as HTMLInputElement;
    expect(sam.disabled).toBe(true);
    expect(sam.checked).toBe(false);
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Add account" }),
    );
    await waitFor(() => expect(api.createAccount).toHaveBeenCalledTimes(1));
    const sent = vi.mocked(api.createAccount).mock.calls[0]?.[0];
    expect(sent?.isPrivate).toBe(true);
    expect(sent?.owners).toEqual([{ personId: "p-alex", shareBp: 10000 }]);
  });

  it("sends only the details that changed", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([account({ institutionId: null })]);
    vi.mocked(api.updateAccount).mockResolvedValue(account());
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Edit Joint everyday" }));
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Renamed");
    await user.selectOptions(screen.getByLabelText("Institution"), "i1");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.updateAccount).toHaveBeenCalledTimes(1));
    expect(api.updateAccount).toHaveBeenCalledWith("a1", { name: "Renamed", institutionId: "i1" });
  });

  it("sends null, not an empty string, when the institution is cleared", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([account()]);
    vi.mocked(api.updateAccount).mockResolvedValue(account());
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Edit Joint everyday" }));
    await user.selectOptions(screen.getByLabelText("Institution"), "");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.updateAccount).toHaveBeenCalledTimes(1));
    expect(api.updateAccount).toHaveBeenCalledWith("a1", { institutionId: null });
  });

  it("makes no call and still closes when nothing changed", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([account()]);
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Edit Joint everyday" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.updateAccount).not.toHaveBeenCalled();
  });

  it("never sends owners for a private account", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([
      account({
        isPrivate: true,
        owners: [{ personId: "p-alex", shareBp: 10000 }],
        pool: "p-alex",
      }),
    ]);
    vi.mocked(api.updateAccount).mockResolvedValue(account());
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Edit Joint everyday" }));
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Renamed");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.updateAccount).toHaveBeenCalledTimes(1));
    expect(api.updateAccount).toHaveBeenCalledWith("a1", { name: "Renamed" });
  });

  it("sends the typed low-balance line as cents when it changes", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([account()]);
    vi.mocked(api.updateAccount).mockResolvedValue(account({ lowBalanceThresholdCents: 20_000 }));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Edit Joint everyday" }));
    expect((screen.getByLabelText("Low-balance line") as HTMLInputElement).value).toBe("0.00");
    await user.clear(screen.getByLabelText("Low-balance line"));
    await user.type(screen.getByLabelText("Low-balance line"), "200");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.updateAccount).toHaveBeenCalledTimes(1));
    expect(api.updateAccount).toHaveBeenCalledWith("a1", { lowBalanceThresholdCents: 20_000 });
  });

  it("seeds the low-balance line from the stored value and sends nothing when unchanged", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([account({ lowBalanceThresholdCents: 20_000 })]);
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Edit Joint everyday" }));
    expect((screen.getByLabelText("Low-balance line") as HTMLInputElement).value).toBe("200.00");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.updateAccount).not.toHaveBeenCalled();
  });

  it("sends zero when the low-balance line is cleared", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([account({ lowBalanceThresholdCents: 20_000 })]);
    vi.mocked(api.updateAccount).mockResolvedValue(account());
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Edit Joint everyday" }));
    await user.clear(screen.getByLabelText("Low-balance line"));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.updateAccount).toHaveBeenCalledTimes(1));
    expect(api.updateAccount).toHaveBeenCalledWith("a1", { lowBalanceThresholdCents: 0 });
  });

  it("blocks the save on an invalid low-balance line and sends no request", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([account()]);
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Edit Joint everyday" }));
    for (const text of ["abc", "-5", "1.234"]) {
      await user.clear(screen.getByLabelText("Low-balance line"));
      await user.type(screen.getByLabelText("Low-balance line"), text);
      await user.click(screen.getByRole("button", { name: "Save changes" }));
      expect((await screen.findByRole("alert")).textContent).toContain("low-balance line");
      expect(api.updateAccount).not.toHaveBeenCalled();
    }
  });

  it("shows no low-balance line for a savings account, editing or adding", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([
      account({ id: "a2", name: "Rainy day", type: "savings" }),
    ]);
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Edit Rainy day" }));
    expect(screen.queryByLabelText("Low-balance line")).toBeNull();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Done" }));
    await user.click(screen.getByRole("button", { name: "Add account" }));
    // The add form starts as a transaction account, so it has the field; savings loses it.
    expect(screen.getByLabelText("Low-balance line")).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Type"), "savings");
    expect(screen.queryByLabelText("Low-balance line")).toBeNull();
  });

  it("sends a low-balance line above zero when adding an account", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([]);
    vi.mocked(api.createAccount).mockResolvedValue(account({ name: "Holiday" }));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Add account" }));
    await user.type(screen.getByLabelText("Name"), "Holiday");
    await user.clear(screen.getByLabelText("Low-balance line"));
    await user.type(screen.getByLabelText("Low-balance line"), "200");
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Add account" }),
    );
    await waitFor(() => expect(api.createAccount).toHaveBeenCalledTimes(1));
    expect(api.createAccount).toHaveBeenCalledWith({
      name: "Holiday",
      type: "transaction",
      currency: "AUD",
      isPrivate: false,
      owners: [{ personId: "p-alex", shareBp: 10000 }],
      isSavings: false,
      lowBalanceThresholdCents: 20_000,
    });
  });

  it("shows the '% repaid' caption only where a loan has terms", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([
      account({ id: "a4", name: "Fortnightly home loan", type: "home_loan" }),
      account({ id: "a7", name: "Joint home loan", type: "home_loan" }),
      account({ id: "a2", name: "Rainy day", type: "savings" }),
    ]);
    vi.mocked(api.fetchLoanSchedule).mockImplementation(async (id) =>
      id === "a4"
        ? {
            accountId: id,
            accountName: "Fortnightly home loan",
            pendingRateChangeProposals: 0,
            schedule: {
              terms: {
                accountId: id,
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
              rateChanges: [{ effectiveFrom: "2026-01-15", rate: "6" }],
              currentRate: "6",
              monthlyRepaymentCents: 433_333,
              stillOwedCents: 59_077_213,
              repaidPercent: 2,
              interestStillToPayCents: 48_508_468,
              totalInterestCents: 50_619_012,
              monthsToPayoff: 256,
              payoffDate: "2047-04-15",
              nextDueDate: "2026-07-16",
              interestPaidCents: null,
              chart: {
                actual: [{ date: "2026-07-15", balanceCents: 59_077_213 }],
                projected: [
                  { date: "2026-07-15", balanceCents: 59_077_213 },
                  { date: "2047-04-15", balanceCents: 0 },
                ],
                withExtras: null,
                payoffDate: "2047-04-15",
                payoffWithExtrasDate: null,
                yearlyExtraCapCents: null,
              },
            },
          }
        : {
            accountId: id,
            accountName: "Joint home loan",
            pendingRateChangeProposals: 0,
            schedule: null,
          },
    );
    renderPage();
    const seeded = (await screen.findByRole("link", { name: "Fortnightly home loan" })).closest(
      "li",
    ) as HTMLElement;
    expect(await within(seeded).findByText("2% repaid of $600,000.00")).toBeTruthy();
    const bare = (await screen.findByRole("link", { name: "Joint home loan" })).closest(
      "li",
    ) as HTMLElement;
    expect(within(bare).queryByText(/repaid/)).toBeNull();
    // Non-loan rows never ask for a schedule.
    expect(api.fetchLoanSchedule).not.toHaveBeenCalledWith("a2");
  });
});

// Story 14.5: the "Add loan by hand" sheet on the Accounts page. It sends the ten entered
// facts in one call; on success the page refreshes and opens the loan's detail. Refusals —
// the client's own (shares that miss 100%) and the server's (an unwalkable repayment) — show
// in the sheet with their own words and keep it open.
describe("AccountsPage: Add loan by hand", () => {
  /** Fills the sheet with the AC 2 loan: $400,000.00 @ 6%, 20 years, $2,865.75 a month. */
  async function fillLoan(user: ReturnType<typeof userEvent.setup>) {
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Name"), "Home loan");
    await user.type(within(dialog).getByLabelText("Lender"), "Hand Bank");
    fireEvent.change(within(dialog).getByLabelText("Start"), {
      target: { value: "2026-09-15" },
    });
    await user.type(within(dialog).getByLabelText("Rate (%)"), "6");
    await user.type(within(dialog).getByLabelText("Term (months)"), "240");
    await user.type(within(dialog).getByLabelText("Balance at start"), "400000");
    await user.type(within(dialog).getByLabelText("Repayment"), "2865.75");
  }

  it("opens from the header and adds the loan in one save, then opens its detail", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([]);
    vi.mocked(api.addLoanByHand).mockResolvedValue(
      account({ id: "a9", name: "Home loan", type: "home_loan" }),
    );
    const user = userEvent.setup();
    const router = renderPage();
    await user.click(await screen.findByRole("button", { name: "Add loan by hand" }));
    await fillLoan(user);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Add loan" }));
    await waitFor(() => expect(api.addLoanByHand).toHaveBeenCalledTimes(1));
    expect(api.addLoanByHand).toHaveBeenCalledWith({
      name: "Home loan",
      lender: "Hand Bank",
      loanType: "principal_and_interest",
      rate: "6",
      termMonths: 240,
      startOn: "2026-09-15",
      borrowedCents: 40_000_000,
      repaymentCents: 286_575,
      repaymentCadence: "monthly",
      owners: [{ personId: "p-alex", shareBp: 10_000 }],
    });
    // The loan row refetches and the page lands on the detail.
    await waitFor(() => expect(api.listAccounts).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(router.state.location.pathname).toBe("/accounts/a9"));
  });

  it("sends a fortnightly repayment and a 50/50 split as entered", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([]);
    vi.mocked(api.addLoanByHand).mockResolvedValue(account({ id: "a9" }));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Add loan by hand" }));
    await fillLoan(user);
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("checkbox", { name: "Sam" }));
    await user.selectOptions(within(dialog).getByLabelText("every"), "fortnightly");
    await user.click(within(dialog).getByRole("button", { name: "Add loan" }));
    await waitFor(() => expect(api.addLoanByHand).toHaveBeenCalledTimes(1));
    const sent = vi.mocked(api.addLoanByHand).mock.calls[0]?.[0];
    expect(sent?.repaymentCadence).toBe("fortnightly");
    expect(sent?.owners).toEqual([
      { personId: "p-alex", shareBp: 5_000 },
      { personId: "p-sam", shareBp: 5_000 },
    ]);
  });

  it("refuses shares that miss 100% before asking the server", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([]);
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Add loan by hand" }));
    await fillLoan(user);
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("checkbox", { name: "Sam" }));
    fireEvent.change(within(dialog).getByLabelText("Alex share (%)"), {
      target: { value: "60" },
    });
    await user.click(within(dialog).getByRole("button", { name: "Add loan" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Owner shares must add up to 100%");
    expect(api.addLoanByHand).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("shows the server's words when it refuses an unwalkable repayment", async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([]);
    vi.mocked(api.addLoanByHand).mockRejectedValue(
      new ApiError(400, "Validation", "The repayment never covers the first-month interest"),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Add loan by hand" }));
    await fillLoan(user);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Add loan" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The repayment never covers the first-month interest",
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});
