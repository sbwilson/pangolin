// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountPropertyResult, AccountView, Me, PropertyMonthFiguresView } from "../api.ts";
import * as api from "../api.ts";
import { PropertySection } from "./PropertySection.tsx";

vi.mock("../api.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.ts")>()),
  fetchAccountProperty: vi.fn(),
  recordBalanceSnapshot: vi.fn(),
  updateAccount: vi.fn(),
}));

afterEach(cleanup);
beforeEach(() => vi.resetAllMocks());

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
  id: "prop-1",
  name: "Investment property",
  type: "property",
  currency: "AUD",
  isPrivate: false,
  institutionId: null,
  openedOn: null,
  closedOn: null,
  isSavings: false,
  lowBalanceThresholdCents: 0,
  owners: [{ personId: "p-alex", shareBp: 10000 }],
  pool: "shared",
  lastImport: null,
};

function month(
  monthId: string,
  netCashCents: number | null,
  enteredInterestCents: number | null,
): PropertyMonthFiguresView {
  return {
    month: monthId,
    rentCents: 250_000,
    costsCents: 116_662,
    costsByCategory: [
      { categoryId: "cat-agent", name: "Agent’s fees", cents: 41_662 },
      { categoryId: "cat-rates", name: "Council rates", cents: 25_000 },
      { categoryId: "cat-ins", name: "Insurance", cents: 30_000 },
      { categoryId: "cat-rep", name: "Repairs and maintenance", cents: 20_000 },
    ],
    enteredInterestCents,
    netCashCents,
    principalCents: 381_171,
  };
}

/** The seed's shape: an FY2027 July gap, three entered FY2026 months. Newest first. */
function figures(overrides: Partial<AccountPropertyResult> = {}): AccountPropertyResult {
  return {
    linked: true,
    role: "value",
    property: {
      id: "property-1",
      name: "Investment property",
      place: "Newcastle NSW",
      kind: "investment",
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
        month("2026-07", null, null),
        month("2026-06", -266_662, 400_000),
        month("2026-05", -266_662, 400_000),
        month("2026-04", -266_662, 400_000),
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
        {
          fy: "FY2026",
          rentCents: 750_000,
          costsCents: 349_986,
          enteredInterestCents: 1_200_000,
          netCashCents: -799_986,
          principalCents: 1_143_513,
          monthsWithoutInterest: [],
        },
      ],
      gearing: { label: "negative", netCashCents: -799_986 },
    },
    viewerShareBp: 6000,
    ...overrides,
  };
}

function renderSection() {
  const rootRoute = createRootRoute();
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/accounts/$id",
    component: () => <PropertySection account={account} me={me} today="2026-07-15" />,
  });
  const transactionsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/transactions" });
  const routeTree = rootRoute.addChildren([indexRoute, transactionsRoute]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/accounts/prop-1"] }),
    isServer: false,
    origin: "http://localhost",
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

async function renderWith(result: AccountPropertyResult) {
  vi.mocked(api.fetchAccountProperty).mockResolvedValue(result);
  renderSection();
  await screen.findByTestId("property-detail");
}

describe("PropertySection", () => {
  it("shows the header line, tiles and share lines from the server's figures", async () => {
    await renderWith(figures());
    expect(
      screen.getByText("Investment property · Newcastle NSW · rented at $575.00 a week"),
    ).toBeTruthy();
    // Whole-property figures.
    expect(screen.getByText("$861,575")).toBeTruthy();
    expect(screen.getByText("$328,988")).toBeTruthy();
    expect(screen.getByText("value less the $532,587 loan (62% of value)")).toBeTruthy();
    expect(screen.getAllByText("-$7,999.86").length).toBeGreaterThan(0);
    // The viewer's 60% share rides its own line, never replacing the figure.
    const shareLines = screen.getAllByTestId("share-line").map((el) => el.textContent ?? "");
    expect(shareLines).toContain("Your share (60%) · $516,945.00");
    expect(shareLines).toContain("Your share (60%) · $197,392.76");
    expect(shareLines).toContain("Your share (60%) · -$4,799.92");
  });

  it("keeps a missing valuation missing — never zero", async () => {
    const result = figures();
    if (!result.linked) throw new Error("fixture");
    await renderWith({ ...result, figures: { ...result.figures, valuation: null } });
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Add a valuation to count this property.").length).toBeGreaterThan(
      0,
    );
    // A zero never stands in for the missing figure outside the costs table's real zeros.
    expect(screen.queryAllByText("$0.00").every((el) => el.closest("table") !== null)).toBe(true);
  });

  it("names a missing interest month as a gap, not a zero", async () => {
    await renderWith(figures());
    // FY2027 net cash is null for the July gap; the tile waits rather than estimating.
    expect(screen.getByText("waiting on interest entered from a statement")).toBeTruthy();
    expect(screen.getByText("missing · add from a statement")).toBeTruthy();
  });

  it("renders the by-FY table with categories and the per-month line", async () => {
    await renderWith(figures());
    const table = screen.getByTestId("property-fy-table");
    expect(table.textContent).toContain("FY2026");
    expect(table.textContent).toContain("$7,500.00"); // rent
    expect(table.textContent).toContain("$12,000.00"); // interest entered
    // One column per real category name, ordered by the window's totals: Agent, Insurance,
    // Council rates, Repairs — merged buckets are gone.
    expect(table.textContent).toContain("Agent’s fees");
    expect(table.textContent).toContain("Council rates");
    expect(table.textContent).toContain("Insurance");
    expect(table.textContent).toContain("Repairs and maintenance");
    expect(table.textContent).toContain("$1,249.86"); // agent's fees (FY2026, 3 months)
    expect(table.textContent).toContain("$900.00"); // insurance (3 × $300)
    expect(table.textContent).toContain("$750.00"); // council rates (3 × $250)
    expect(table.textContent).toContain("$600.00"); // repairs (3 × $200)
    expect(table.textContent).not.toContain("Rates, water & insurance");
    expect(table.textContent).toContain("-$2,666.62"); // net cash per month
    // The out-of-pocket caption rides the completed FY2026, not the in-progress FY2027.
    expect(table.textContent).toContain("out of pocket");
  });

  it("shows the gearing verdict with the estimate caveat", async () => {
    await renderWith(figures());
    const card = screen.getByTestId("gearing-card");
    expect(card.textContent).toContain("Negatively geared");
    expect(card.textContent).toContain("estimate, not tax advice");
  });

  it("updates the valuation through the snapshots route", async () => {
    vi.mocked(api.recordBalanceSnapshot).mockResolvedValue(undefined);
    await renderWith(figures());
    await userEvent.clear(screen.getByLabelText(/^Value$/));
    await userEvent.type(screen.getByLabelText(/^Value$/), "870000");
    await userEvent.click(screen.getByRole("button", { name: "Update value" }));
    await waitFor(() =>
      expect(api.recordBalanceSnapshot).toHaveBeenCalledWith("prop-1", {
        asOf: "2026-07-15",
        balanceCents: 87_000_000,
      }),
    );
  });

  it("shows nothing for an unlinked or loan-role account", async () => {
    vi.mocked(api.fetchAccountProperty).mockResolvedValue({ linked: false });
    renderSection();
    await vi.waitFor(() => expect(api.fetchAccountProperty).toHaveBeenCalledWith("prop-1"));
    expect(screen.queryByTestId("property-detail")).toBeNull();
  });

  it("shows nothing when the requested account is the loan side", async () => {
    const loanSide = figures();
    if (!loanSide.linked) throw new Error("fixture");
    vi.mocked(api.fetchAccountProperty).mockResolvedValue({ ...loanSide, role: "loan" });
    renderSection();
    await vi.waitFor(() => expect(api.fetchAccountProperty).toHaveBeenCalledWith("prop-1"));
    expect(screen.queryByTestId("property-detail")).toBeNull();
  });

  it("omits share lines for a sole owner", async () => {
    const result = figures();
    if (!result.linked) throw new Error("fixture");
    await renderWith({ ...result, viewerShareBp: null });
    expect(screen.queryAllByTestId("share-line")).toHaveLength(0);
  });

  it("links the rent and net cash figures to the property's transactions", async () => {
    await renderWith(figures());
    const links = screen
      .getAllByRole("link")
      .filter((l) => (l.getAttribute("href") ?? "").startsWith("/transactions"));
    expect(links.length).toBeGreaterThan(0);
    expect(links[0]!.getAttribute("href")).toContain("account=prop-1");
    expect(links[0]!.getAttribute("href")).toContain("from=2026-07-01");
  });
});
