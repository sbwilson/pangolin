// @vitest-environment jsdom
// The home buying page (story 15.1): the hero and its lines from the server's plan, the
// debounced rate slider, last-figures-on-failure, the empty planner and the no-headroom
// warning. The client mocks at `api.ts`, so every figure below is what a plan would carry;
// the page shows it un-recomputed.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HomeBuyingPlan, HomeBuyingPropertyCard, HomePlanView } from "../api.ts";
import * as api from "../api.ts";
import { parseSearch, stringifySearch, validateHomeBuyingSearch } from "../routes/search.ts";
import { HomeBuyingPage } from "./HomeBuyingPage.tsx";

vi.mock("../api.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.ts")>()),
  fetchHomeBuying: vi.fn(),
  fetchHomePlans: vi.fn(),
  saveHomePlan: vi.fn(),
}));

afterEach(() => cleanup());
beforeEach(() => {
  vi.resetAllMocks();
  // The Saved-plans card fetches on mount, so every test needs the list to answer; the
  // default household has nothing saved (the pinned empty state), and a save succeeds.
  vi.mocked(api.fetchHomePlans).mockResolvedValue([]);
  vi.mocked(api.saveHomePlan).mockResolvedValue(savedView());
});

const plan = (over: Partial<HomeBuyingPlan> = {}): HomeBuyingPlan => ({
  asOf: "2026-07-15",
  status: "ok",
  inputs: {
    takeHomeMonthlyCents: 1_527_500,
    takeHomeFortnightlyCents: 705_000,
    usualSpendingMonthlyCents: 500_000,
    depositCents: 500_000,
    homeCostsMonthlyCents: 0,
    termYears: 30,
    annualRatePercent: "6.5",
    todayAnnualRatePercent: "6.5",
    tags: {
      takeHome: "fromPangolin",
      usualSpending: "fromPangolin",
      deposit: "fromPangolin",
      rate: "fromPangolin",
    },
    depositSource: "House deposit",
  },
  hero: {
    borrowCents: 160_000_000,
    repaymentMonthlyCents: 1_027_500,
    repaymentFortnightlyCents: 474_231,
    leftForActualLifeFortnightlyCents: 230_769,
    leftForActualLifeMonthlyCents: 500_000,
    placeUpToCents: 160_500_000,
  },
  lender: {
    bufferPercentagePoints: "3",
    rentIncludedPercent: "80",
    cardRatePercentPerMonth: "3.8",
    dtiMultiple: "6",
    assessmentRatePercent: "9.5",
    hemMonthlyCents: 483_333,
    assessedLivingMonthlyCents: 500_000,
    livingCostSource: "yours",
    cardCommitmentMonthlyCents: 38_000,
    headroomMonthlyCents: 989_500,
    serviceableBorrowCents: 117_677_953,
    dtiCapCents: 125_580_000,
    dtiCapped: false,
    // The hero above is the same lender borrow; the tiles show all three figures side by side.
    borrowCents: 160_000_000,
    dtiRatioText: "5.6",
    sharedCardLimitsCents: 1_000_000,
    simpleBorrowCents: 162_561_619,
  },
  calculator: {
    amountCents: 160_000_000,
    annualRatePercent: "6.5",
    repaymentMonthlyCents: 1_010_000,
    repaymentFortnightlyCents: 466_154,
  },
  nextPayDate: "2026-07-15",
  ...over,
});

// ———— Scenario helpers (story HB-8 entry 4) ————

const TODAY = "Today\u2019s rate";

/** One card's wire entry, as the page sends it (entry 6: every card carries its choices array). */
const card = (
  name: string,
  annualRatePercent: string,
  termYears = 30,
  extra: Record<string, unknown> = {},
) => ({ name, annualRatePercent, termYears, properties: [], ...extra });

/** The body once the seed has landed: the one card drives the top-level rate and term, and
 *  its (initially empty) property choices ride the top level too (entry 6). */
const seedBody = (over: Record<string, unknown> = {}) => ({
  annualRatePercent: "6.5",
  termYears: 30,
  scenarios: [card(TODAY, "6.5")],
  properties: [],
  ...over,
});

/** The body of the most recent ask. */
const lastBody = () => vi.mocked(api.fetchHomeBuying).mock.calls.at(-1)?.[0];

// ———— Saved-plan helpers (story HB-9 entry 7) ————

/** One stored row as the list answers it; the defaults replay the seeded page's own body. */
const savedView = (over: Partial<HomePlanView> = {}): HomePlanView => ({
  id: "plan-1",
  name: "First look, Oct 2026",
  createdAt: "2026-10-05T21:42:00.000Z",
  annualRatePercent: "6.5",
  inputs: { takeHomeFortnightlyCents: 705_000, termYears: 30, annualRatePercent: "6.5" },
  scenarios: [card(TODAY, "6.5")],
  headline: {
    borrowCents: 154_000_000,
    repaymentMonthlyCents: 1_027_500,
    leftForActualLifeMonthlyCents: 500_000,
  },
  ...over,
});

/**
 * A mock server for the scenarios: rows in request order, and the hero's figure driven by the
 * top-level rate — repayments rate×$1,000, left rate×$100 — so selecting a card visibly moves
 * the page. `todayAnnualRatePercent` stays 6.5: the shared reading never follows typing.
 */
function mockServer(): void {
  vi.mocked(api.fetchHomeBuying).mockImplementation(async (overrides) => {
    const rate = overrides.annualRatePercent ?? "6.5";
    const term = overrides.termYears ?? 30;
    const rows = overrides.scenarios?.map((s) => ({
      name: s.name,
      annualRatePercent: s.annualRatePercent,
      termYears: s.termYears,
      rateVariabilityPercent: s.rateVariabilityPercent ?? null,
      repaymentMonthlyCents: Math.round(Number(s.annualRatePercent) * 100_000),
      leftForActualLifeFortnightlyCents: Math.round(Number(s.annualRatePercent) * 10_000),
    }));
    return plan({
      inputs: { ...plan().inputs, annualRatePercent: rate, termYears: term },
      hero: { ...plan().hero!, borrowCents: Math.round(Number(rate) * 10_000_000) },
      ...(rows === undefined ? {} : { scenarios: rows }),
    });
  });
}

function renderPage(url = "/planning/home-buying") {
  const root = createRootRoute();
  const page = createRoute({
    getParentRoute: () => root,
    path: "/planning/home-buying",
    validateSearch: validateHomeBuyingSearch,
    component: HomeBuyingPage,
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    parseSearch,
    stringifySearch,
    history: createMemoryHistory({ initialEntries: [url] }),
    isServer: false,
    origin: "http://localhost",
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe("HomeBuyingPage", () => {
  it("renders the hero, deposit line and tiles from the server's plan", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan());
    renderPage();
    await screen.findByTestId("hero-borrow");
    expect(screen.getByTestId("hero-borrow").textContent).toBe("$1,600,000");
    expect(screen.getByTestId("deposit-line").textContent).toContain("$1,605,000");
    expect(screen.getByTestId("deposit-line").textContent).toContain("$5,000");
    expect(screen.getByTestId("left-to-live-line").textContent).toContain("6.5%");
    expect(screen.getByTestId("left-to-live-line").textContent).toContain("$2,308 a fortnight");
    expect(screen.getByTestId("repayments-tile").textContent).toContain("$10,275 / mo");
    expect(screen.getByTestId("repayments-tile").textContent).toContain("$4,742 a fortnight");
    expect(screen.getByTestId("repayments-tile").textContent).toContain("next 15 Jul");
    expect(screen.getByTestId("left-for-actual-life-tile").textContent).toContain("$5,000 / mo");
    expect(screen.getByTestId("left-for-actual-life-tile").textContent).toContain(
      "Room for the odd smashed avo.",
    );
    // The inputs card echoes the derived figures, tagged, with the deposit source named.
    expect((screen.getByTestId("take-home-input") as HTMLInputElement).value).toBe("7,050");
    expect((screen.getByTestId("usual-spending-input") as HTMLInputElement).value).toBe("5,000");
    expect((screen.getByTestId("deposit-input") as HTMLInputElement).value).toBe("5,000");
    expect(screen.getByTestId("derivation-caption").textContent).toContain(
      "Deposit = House deposit $5,000.",
    );
    // The calculator answers the hero's own borrow.
    expect(screen.getByTestId("calc-monthly").textContent).toContain("$10,100");
    expect(screen.getByTestId("calc-fortnightly").textContent).toContain("$4,662");
    expect(screen.getByTestId("calc-monthly").textContent).toContain("over 30 years");
  });

  it("slides and types the rate into a debounced recalc", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan());
    renderPage();
    await screen.findByTestId("hero-borrow");
    expect(api.fetchHomeBuying).toHaveBeenCalledWith({});
    // The seed lands once the first plan does: the card's rate/term now ride the top level.
    await vi.waitFor(() => expect(lastBody()).toEqual(seedBody()));
    await userEvent.type(screen.getByTestId("rate-input"), "7");
    await vi.waitFor(() =>
      expect(lastBody()).toEqual(
        seedBody({ annualRatePercent: "6.57", scenarios: [card(TODAY, "6.57")] }),
      ),
    );
    await userEvent.clear(screen.getByTestId("rate-input"));
    await userEvent.type(screen.getByTestId("rate-input"), "7.5");
    await vi.waitFor(() =>
      expect(lastBody()).toEqual(
        seedBody({ annualRatePercent: "7.5", scenarios: [card(TODAY, "7.5")] }),
      ),
    );
  });

  it("opens at the rate the cash-flow glimpse carries as ?rate=", async () => {
    // Today's 6.59 % makes 7.09 % a quick pill (today + 0.5); the echo applies what was asked.
    vi.mocked(api.fetchHomeBuying).mockImplementation(async (overrides) => {
      const rate = overrides.annualRatePercent ?? "6.59";
      return plan({
        inputs: { ...plan().inputs, annualRatePercent: rate, todayAnnualRatePercent: "6.59" },
        hero: { ...plan().hero!, borrowCents: Math.round(Number(rate) * 10_000_000) },
      });
    });
    renderPage("/planning/home-buying?rate=7.09");
    await screen.findByTestId("hero-borrow");
    // The `?rate=` intake seeds the fields at mount: the very first ask already carries it.
    expect(vi.mocked(api.fetchHomeBuying).mock.calls[0]?.[0]).toEqual({
      annualRatePercent: "7.09",
    });
    // The hero lands at the carried rate and the same pill sits pressed (the "same scenario"
    // of the glimpse handoff, read as the same pill rate applied).
    await vi.waitFor(() =>
      expect(screen.getByTestId("rate-pill-7.09").getAttribute("aria-pressed")).toBe("true"),
    );
    expect(screen.getByTestId("hero-borrow").textContent).toBe("$709,000");
    // No default ask ever went out — every call, the seeded re-ask included, carries a rate.
    expect(
      vi
        .mocked(api.fetchHomeBuying)
        .mock.calls.every((call) => call[0]?.annualRatePercent !== undefined),
    ).toBe(true);
  });

  it("keeps the last figures when a recalc fails", async () => {
    vi.mocked(api.fetchHomeBuying)
      .mockResolvedValueOnce(plan())
      .mockResolvedValueOnce(plan())
      .mockRejectedValueOnce(new Error("boom"));
    renderPage();
    await screen.findByTestId("hero-borrow");
    // Let the seed ask settle first: the typed rate is the one that refuses.
    await vi.waitFor(() => expect(api.fetchHomeBuying).toHaveBeenCalledTimes(2));
    await userEvent.clear(screen.getByTestId("rate-input"));
    await userEvent.type(screen.getByTestId("rate-input"), "8");
    await vi.waitFor(() => expect(screen.queryByTestId("recalc-error")).not.toBeNull());
    // The hero still shows the last figures, not a blank.
    expect(screen.getByTestId("hero-borrow").textContent).toBe("$1,600,000");
    expect(screen.getByTestId("recalc-error").textContent).toBe(
      "Couldn’t recalculate. Showing the last figures.",
    );
  });

  it("opens the empty planner when there is no shared income", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(
      plan({
        status: "empty",
        hero: null,
        lender: null,
        nextPayDate: null,
        inputs: {
          ...plan().inputs,
          takeHomeMonthlyCents: null,
          takeHomeFortnightlyCents: null,
          usualSpendingMonthlyCents: null,
          depositCents: null,
          depositSource: null,
          tags: {
            takeHome: null,
            usualSpending: null,
            deposit: null,
            rate: "fromPangolin",
          },
        },
        calculator: {
          amountCents: 0,
          annualRatePercent: "6.5",
          repaymentMonthlyCents: 0,
          repaymentFortnightlyCents: 0,
        },
      }),
    );
    renderPage();
    await screen.findByTestId("empty-prompt");
    // Blank fields with a prompt, not $0 echoes: the figure simply is not there to show.
    expect((screen.getByTestId("take-home-input") as HTMLInputElement).value).toBe("");
    expect((screen.getByTestId("usual-spending-input") as HTMLInputElement).value).toBe("");
    expect((screen.getByTestId("deposit-input") as HTMLInputElement).value).toBe("");
    expect((screen.getByTestId("usual-spending-input") as HTMLInputElement).placeholder).toBe(
      "Your usual spending",
    );
    expect(screen.getByTestId("derivation-caption").textContent).toContain(
      "Deposit: type what you have saved.",
    );
    expect(screen.queryByTestId("hero-borrow")).toBeNull();
  });

  it("keeps the applied rate on the slider when it is off the two-decimal grid", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(
      plan({
        inputs: { ...plan().inputs, annualRatePercent: "6.175" },
        calculator: { ...plan().calculator, annualRatePercent: "6.175" },
      }),
    );
    renderPage();
    await screen.findByTestId("hero-borrow");
    // The paired field shows the exact string; the slider carries the applied rate, never the
    // "6.09" fallback — a browser clamps it to its own step.
    expect((screen.getByTestId("rate-input") as HTMLInputElement).value).toBe("6.175");
    const slider = screen.getByTestId("rate-slider") as HTMLInputElement;
    expect(slider.value).not.toBe("6.09");
    expect(Math.abs(Number(slider.value) - 6.175)).toBeLessThanOrEqual(0.05);
  });

  it("posts a typed rate the server accepts even above the slider's range", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan());
    renderPage();
    await screen.findByTestId("hero-borrow");
    await userEvent.clear(screen.getByTestId("rate-input"));
    await userEvent.type(screen.getByTestId("rate-input"), "12.5");
    await vi.waitFor(() =>
      expect(lastBody()).toEqual(
        seedBody({ annualRatePercent: "12.5", scenarios: [card(TODAY, "12.5")] }),
      ),
    );
  });

  it("warns plainly instead of showing a hero number with no headroom", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(
      plan({
        status: "noHeadroom",
        hero: null,
        // The lender view still works its subtraction — living and commitments eat the whole
        // take-home, so the walk never starts: borrow 0, ratio "0.0".
        lender: {
          ...plan().lender!,
          headroomMonthlyCents: -88_000,
          serviceableBorrowCents: 0,
          borrowCents: 0,
          dtiCapped: false,
          dtiRatioText: "0.0",
        },
      }),
    );
    renderPage();
    await screen.findByTestId("no-headroom-warning");
    expect(screen.queryByTestId("hero-borrow")).toBeNull();
    // A plain $0 with the deposit line: nothing to borrow, so the place is the deposit.
    expect(screen.getByTestId("no-headroom-borrow").textContent).toBe("You could borrow about $0.");
    expect(screen.getByTestId("deposit-line").textContent).toBe(
      "That’s a place up to about $5,000 with your $5,000 deposit.",
    );
    // The calculator keeps answering from the server's figures, hero or no hero.
    expect(screen.getByTestId("calc-monthly").textContent).toContain("$10,100");
  });

  // ————— Lender-style estimate card (story 15.3) —————

  it("shows the five assumption chips at the server's echo and the three tiles side by side", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan());
    renderPage();
    await screen.findByTestId("lender-card");
    expect(screen.getByTestId("lender-card").textContent).toContain(
      "What a bank is likely to say, using rules lenders use.",
    );
    // Mockup `.achip` anatomy: label and value with a pencil; no dots, no resets at defaults.
    expect(
      screen.getByRole("button", { name: "Assessment buffer: +3% (tests at 9.5%). Edit" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Living expenses: higher of yours ($5,000) or HEM ($4,833). Edit",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rent counted at: 80%. Edit" })).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Card limits: 3.8% a month ($10,000 → $380). Edit",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Debt-to-income cap: 6×. Edit" })).toBeTruthy();
    expect(screen.queryByRole("img", { name: "changed" })).toBeNull();
    expect(screen.queryByTestId("lender-reset-all")).toBeNull();
    // The tiles: the simple figure keeps its own row, the lender figure is the hero's.
    expect(screen.getByTestId("simple-tile").textContent).toContain("$1,625,616");
    expect(screen.getByTestId("simple-tile").textContent).toContain(
      "Income, spending and rate only",
    );
    expect(screen.getByTestId("lender-tile").textContent).toContain("$1,600,000");
    expect(screen.getByTestId("lender-tile").textContent).toContain("Used for the number above");
    expect(screen.getByTestId("dti-tile").textContent).toContain("5.6×");
    expect(screen.getByTestId("dti-tile").textContent).toContain("Under the 6× cap");
  });

  it("hides the lender card from the empty planner", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(
      plan({ status: "empty", hero: null, lender: null, nextPayDate: null }),
    );
    renderPage();
    await screen.findByTestId("empty-prompt");
    expect(screen.queryByTestId("lender-card")).toBeNull();
  });

  it("cancels an untouched chip edit: no override, no dot, no Reset all", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan());
    renderPage();
    await screen.findByTestId("lender-card");
    await vi.waitFor(() => expect(lastBody()).toEqual(seedBody()));
    // Open the living chip and click away without touching the pre-filled dollars.
    await userEvent.click(
      screen.getByRole("button", {
        name: "Living expenses: higher of yours ($5,000) or HEM ($4,833). Edit",
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Rent counted at: 80%. Edit" }));
    await userEvent.keyboard("{Escape}");
    // Nothing was edited: no override went out beyond the seed, and the chip stays unmarked.
    expect(vi.mocked(api.fetchHomeBuying).mock.calls.at(-1)?.[0]).toEqual(seedBody());
    expect(screen.queryByRole("img", { name: "changed" })).toBeNull();
    expect(screen.queryByTestId("lender-reset-all")).toBeNull();
  });

  it("keeps Reset all on screen while a chip editor is open", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan());
    renderPage();
    await screen.findByTestId("lender-card");
    await userEvent.click(
      screen.getByRole("button", { name: "Assessment buffer: +3% (tests at 9.5%). Edit" }),
    );
    await userEvent.clear(screen.getByTestId("chip-input-assessment-buffer"));
    await userEvent.type(screen.getByTestId("chip-input-assessment-buffer"), "0");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(screen.getByTestId("lender-reset-all")).toBeTruthy());
    // Reopen the changed chip's own editor: Reset all stays on screen while its per-chip
    // reset hides behind the editor.
    await userEvent.click(
      screen.getByRole("button", { name: "Assessment buffer: +3% (tests at 9.5%). Edit" }),
    );
    expect(screen.getByTestId("lender-reset-all")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reset assessment buffer" })).toBeNull();
  });

  it("sends a chip override on Enter, marks the chip and rides it home on reset", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan());
    renderPage();
    await screen.findByTestId("lender-card");
    await userEvent.click(
      screen.getByRole("button", { name: "Assessment buffer: +3% (tests at 9.5%). Edit" }),
    );
    const input = screen.getByTestId("chip-input-assessment-buffer") as HTMLInputElement;
    expect(input.value).toBe("3");
    await userEvent.clear(input);
    await userEvent.type(input, "0");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(vi.mocked(api.fetchHomeBuying).mock.calls.at(-1)?.[0]).toEqual(
        seedBody({ bufferPercentagePoints: "0" }),
      ),
    );
    // The changed dot and the per-chip reset appear; "Reset all" joins them.
    await screen.findByRole("img", { name: "changed" });
    expect(screen.getByTestId("lender-reset-all")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Reset assessment buffer" }));
    await vi.waitFor(() =>
      expect(vi.mocked(api.fetchHomeBuying).mock.calls.at(-1)?.[0]).toEqual(seedBody()),
    );
    expect(screen.queryByRole("img", { name: "changed" })).toBeNull();
  });

  it("keeps the editor open on text out of bounds and cancels on Escape", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan());
    renderPage();
    await screen.findByTestId("lender-card");
    await vi.waitFor(() => expect(lastBody()).toEqual(seedBody()));
    await userEvent.click(screen.getByRole("button", { name: "Debt-to-income cap: 6×. Edit" }));
    const input = screen.getByTestId("chip-input-debt-to-income-cap") as HTMLInputElement;
    await userEvent.clear(input);
    await userEvent.type(input, "16");
    await userEvent.keyboard("{Enter}");
    // Out of bounds: nothing posted, the editor stays open and marked.
    expect(input.isConnected).toBe(true);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(vi.mocked(api.fetchHomeBuying).mock.calls.at(-1)?.[0]).toEqual(seedBody());
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByTestId("chip-input-debt-to-income-cap")).toBeNull();
    // And a valid decimal commits verbatim — the server adds, no float shimmer here.
    await userEvent.click(screen.getByRole("button", { name: "Debt-to-income cap: 6×. Edit" }));
    await userEvent.clear(screen.getByTestId("chip-input-debt-to-income-cap"));
    await userEvent.type(screen.getByTestId("chip-input-debt-to-income-cap"), "5.5");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(vi.mocked(api.fetchHomeBuying).mock.calls.at(-1)?.[0]).toEqual(
        seedBody({ dtiMultiple: "5.5" }),
      ),
    );
  });

  it("sends several chip overrides together and clears them with Reset all", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan());
    renderPage();
    await screen.findByTestId("lender-card");
    await userEvent.click(screen.getByRole("button", { name: "Rent counted at: 80%. Edit" }));
    await userEvent.clear(screen.getByTestId("chip-input-rent-counted-at"));
    await userEvent.type(screen.getByTestId("chip-input-rent-counted-at"), "50");
    await userEvent.keyboard("{Enter}");
    await userEvent.click(
      screen.getByRole("button", {
        name: "Living expenses: higher of yours ($5,000) or HEM ($4,833). Edit",
      }),
    );
    await userEvent.clear(screen.getByTestId("chip-input-living-expenses"));
    await userEvent.type(screen.getByTestId("chip-input-living-expenses"), "1,400");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(vi.mocked(api.fetchHomeBuying).mock.calls.at(-1)?.[0]).toEqual(
        seedBody({
          rentIncludedPercent: "50",
          livingExpensesMonthlyCents: 140_000,
        }),
      ),
    );
    await userEvent.click(screen.getByTestId("lender-reset-all"));
    await vi.waitFor(() =>
      expect(vi.mocked(api.fetchHomeBuying).mock.calls.at(-1)?.[0]).toEqual(seedBody()),
    );
  });

  it("shows the yours-only living wording without a HEM and reads the DTI tile at the cap", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(
      plan({
        lender: {
          ...plan().lender!,
          hemMonthlyCents: null,
          livingCostSource: "yours",
          dtiCapped: true,
          dtiRatioText: "6.0",
        },
      }),
    );
    renderPage();
    await screen.findByTestId("lender-card");
    // Without this FY's HEM the chip drops the comparison (matrix: "HEM unset").
    expect(
      screen.getByRole("button", { name: "Living expenses: your spending ($5,000). Edit" }),
    ).toBeTruthy();
    // And with the cap bound, the tile reads it (matrix: "DTI cap binds").
    expect(screen.getByTestId("dti-tile").textContent).toContain("6.0×");
    expect(screen.getByTestId("dti-tile").textContent).toContain("At the 6× cap");
  });

  it("keeps chip overrides through a rate slide, merging into one body", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan());
    renderPage();
    await screen.findByTestId("lender-card");
    await userEvent.click(
      screen.getByRole("button", { name: "Card limits: 3.8% a month ($10,000 → $380). Edit" }),
    );
    await userEvent.clear(screen.getByTestId("chip-input-card-limits"));
    await userEvent.type(screen.getByTestId("chip-input-card-limits"), "0");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(vi.mocked(api.fetchHomeBuying).mock.calls.at(-1)?.[0]).toEqual(
        seedBody({ cardRatePercentPerMonth: "0" }),
      ),
    );
    await userEvent.type(screen.getByTestId("rate-input"), "7");
    await vi.waitFor(() =>
      expect(vi.mocked(api.fetchHomeBuying).mock.calls.at(-1)?.[0]).toEqual(
        seedBody({
          annualRatePercent: "6.57",
          cardRatePercentPerMonth: "0",
          scenarios: [card(TODAY, "6.57")],
        }),
      ),
    );
  });

  // ————— Scenarios A, B, C (story HB-8 entry 4) —————

  it("seeds one card named for today from the first plan's applied rate and term", async () => {
    mockServer();
    renderPage();
    await screen.findByTestId("scenarios-card");
    expect(screen.getAllByTestId(/^scenario-card-/)).toHaveLength(1);
    // Rows land with the scenarios ask; wait for the echo before reading the card.
    await vi.waitFor(() =>
      expect(screen.getByTestId("scenario-card-0").textContent).toContain("6.5%"),
    );
    const card0 = screen.getByTestId("scenario-card-0");
    expect(card0.textContent).toContain("Today\u2019s rate");
    expect(card0.textContent).toContain("$6,500 / mo");
    expect(card0.textContent).toContain("$650 / fn");
    expect(card0.textContent).toContain("30 years");
    expect(card0.textContent).toContain("Drives the number above");
    expect(screen.getByTestId("scenario-select-0").getAttribute("aria-pressed")).toBe("true");
    // One card: nothing to remove; the add tile is alive and no "Three at most" yet.
    expect(screen.queryByTestId("scenario-remove-0")).toBeNull();
    expect((screen.getByTestId("scenario-add") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId("scenarios-card").textContent).not.toContain("Three at most");
    // The seed sent the card up top-level, once — rows land and the hero is untouched.
    await vi.waitFor(() => expect(lastBody()).toEqual(seedBody()));
  });

  it("adds duplicates named by position up to three, then locks the tile", async () => {
    mockServer();
    renderPage();
    await screen.findByTestId("scenarios-card");
    await userEvent.click(screen.getByTestId("scenario-add"));
    await vi.waitFor(() =>
      expect(screen.getByTestId("scenario-card-1").textContent).toContain("6.5%"),
    );
    // B duplicates the selected card's inputs — the same applied rate on its row — and takes
    // the selection, so the hero does not flinch.
    const card1 = screen.getByTestId("scenario-card-1");
    expect(card1.textContent).toContain("B");
    expect(screen.getByTestId("scenario-select-1").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("hero-borrow").textContent).toBe("$650,000");
    await userEvent.click(screen.getByTestId("scenario-add"));
    await vi.waitFor(() => expect(screen.getAllByTestId(/^scenario-card-/)).toHaveLength(3));
    expect(screen.getByTestId("scenario-card-2").textContent).toContain("C");
    // Three at most: the tile is dashed-disabled and captions itself; a fourth is impossible.
    const add = screen.getByTestId("scenario-add") as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    expect(screen.getByTestId("scenarios-card").textContent).toContain("Three at most");
    await userEvent.click(add);
    expect(screen.getAllByTestId(/^scenario-card-/)).toHaveLength(3);
    await vi.waitFor(() =>
      expect(lastBody()).toEqual(
        seedBody({ scenarios: [card(TODAY, "6.5"), card("B", "6.5"), card("C", "6.5")] }),
      ),
    );
  });

  it("moves the hero, the rate field and the term input with the selected card", async () => {
    mockServer();
    renderPage();
    await screen.findByTestId("scenarios-card");
    await userEvent.click(screen.getByTestId("scenario-add"));
    await vi.waitFor(() => expect(screen.getAllByTestId(/^scenario-card-/)).toHaveLength(2));
    // Push the selected B to 8 % and 25 years — its row follows the applied figures.
    await userEvent.clear(screen.getByTestId("rate-input"));
    await userEvent.type(screen.getByTestId("rate-input"), "8");
    await vi.waitFor(() => expect(screen.getByTestId("hero-borrow").textContent).toBe("$800,000"));
    await userEvent.clear(screen.getByTestId("term-years-input"));
    await userEvent.type(screen.getByTestId("term-years-input"), "25");
    await vi.waitFor(() =>
      expect(screen.getByTestId("scenario-caption-1").textContent).toContain("25 years"),
    );
    expect(screen.getByTestId("scenario-card-1").textContent).toContain("8%");
    // The quick rates follow the selection too: 8 % matches no pill, and the slider sits at 8.
    for (const pill of screen.getAllByTestId(/^rate-pill-/)) {
      expect(pill.getAttribute("aria-pressed")).toBe("false");
    }
    expect((screen.getByTestId("rate-slider") as HTMLInputElement).value).toBe("8");
    // Back to A: the hero, the rate field, the term input and the driver line all follow it.
    await userEvent.click(screen.getByTestId("scenario-select-0"));
    await vi.waitFor(() => expect(screen.getByTestId("hero-borrow").textContent).toBe("$650,000"));
    expect((screen.getByTestId("rate-input") as HTMLInputElement).value).toBe("6.5");
    expect((screen.getByTestId("term-years-input") as HTMLInputElement).value).toBe("30");
    // A's 6.5 % lights its pill again and parks the slider back on today's rate.
    await vi.waitFor(() =>
      expect(screen.getByTestId("rate-pill-6.5").getAttribute("aria-pressed")).toBe("true"),
    );
    expect((screen.getByTestId("rate-slider") as HTMLInputElement).value).toBe("6.5");
    expect(screen.getByTestId("scenario-card-0").textContent).toContain("Drives the number above");
    expect(screen.getByTestId("scenario-card-1").textContent).not.toContain(
      "Drives the number above",
    );
    // B kept its own figures across the detour.
    expect(screen.getByTestId("scenario-card-1").textContent).toContain("8%");
    expect(screen.getByTestId("scenario-caption-1").textContent).toContain("25 years");
  });

  it("offers quick-rate pills around today's shared rate", async () => {
    mockServer();
    renderPage();
    await screen.findByTestId("quick-rates");
    const pills = screen.getAllByTestId(/^rate-pill-/);
    expect(pills.map((p) => p.textContent)).toEqual(["6%", "6.5%today", "7%", "7.5%"]);
    // The pill equal to today carries the tag; the applied rate's pill sits "on".
    expect(screen.getByTestId("rate-pill-6.5").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("rate-pill-7.5").getAttribute("aria-pressed")).toBe("false");
    // Clicking a pill sets the selected card's rate — the hero, the field and the pill follow,
    // while the pills keep centring on today (the tag never moves off 6.5).
    await userEvent.click(screen.getByTestId("rate-pill-7.5"));
    await vi.waitFor(() =>
      expect(lastBody()).toEqual(
        seedBody({ annualRatePercent: "7.5", scenarios: [card(TODAY, "7.5")] }),
      ),
    );
    await vi.waitFor(() =>
      expect(screen.getByTestId("rate-pill-7.5").getAttribute("aria-pressed")).toBe("true"),
    );
    expect((screen.getByTestId("rate-input") as HTMLInputElement).value).toBe("7.5");
    expect(screen.getByTestId("hero-borrow").textContent).toBe("$750,000");
    expect(screen.getByTestId("rate-pill-6.5").textContent).toContain("today");
  });

  it("types a ± swing into the caption — carried, shown and inert", async () => {
    mockServer();
    renderPage();
    await screen.findByTestId("scenarios-card");
    expect(screen.getByTestId("scenario-caption-0").textContent).not.toContain("rate swing");
    await userEvent.click(screen.getByTestId("scenario-swing-0"));
    const input = screen.getByTestId("chip-input-rate-variability") as HTMLInputElement;
    await userEvent.type(input, "1");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(screen.getByTestId("scenario-caption-0").textContent).toContain("±1% rate swing"),
    );
    await vi.waitFor(() =>
      expect(lastBody()).toEqual(
        seedBody({ scenarios: [card(TODAY, "6.5", 30, { rateVariabilityPercent: "1" })] }),
      ),
    );
    // Inert: the mock's hero answers the rate alone, and the rate did not move. Wait for the
    // swing ask's own response to land before reading the figures off it.
    await vi.waitFor(() => {
      expect(screen.getByTestId("hero-borrow").textContent).toBe("$650,000");
      expect(screen.getByTestId("scenario-card-0").textContent).toContain("$6,500 / mo");
    });
  });

  it("renames a card inline — Escape cancels, Enter commits", async () => {
    mockServer();
    renderPage();
    await screen.findByTestId("scenarios-card");
    await vi.waitFor(() => expect(lastBody()).toEqual(seedBody()));
    await userEvent.click(screen.getByTestId("scenario-rename-0"));
    const input = screen.getByTestId("chip-input-scenario-name") as HTMLInputElement;
    expect(input.value).toBe("Today\u2019s rate");
    // Escape is not an edit: the name stays and no fresh shape goes out.
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByTestId("chip-input-scenario-name")).toBeNull();
    expect(lastBody()).toEqual(seedBody());
    // A real rename commits on Enter — on the wire and on the card.
    await userEvent.click(screen.getByTestId("scenario-rename-0"));
    await userEvent.clear(screen.getByTestId("chip-input-scenario-name"));
    await userEvent.type(screen.getByTestId("chip-input-scenario-name"), "Our street");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(lastBody()).toEqual(seedBody({ scenarios: [card("Our street", "6.5")] })),
    );
    expect(screen.getByTestId("scenario-card-0").textContent).toContain("Our street");
  });

  it("removes a card with an Undo that restores its index and the selection", async () => {
    mockServer();
    renderPage();
    await screen.findByTestId("scenarios-card");
    await userEvent.click(screen.getByTestId("scenario-add"));
    await vi.waitFor(() => expect(screen.getAllByTestId(/^scenario-card-/)).toHaveLength(2));
    // B is selected; removing it hands the number to its neighbour A.
    await userEvent.click(screen.getByTestId("scenario-remove-1"));
    await screen.findByTestId("undo-toast");
    expect(screen.getAllByTestId(/^scenario-card-/)).toHaveLength(1);
    expect(screen.getByTestId("scenario-select-0").getAttribute("aria-pressed")).toBe("true");
    await vi.waitFor(() => expect(lastBody()).toEqual(seedBody()));
    // One card left: its remove hides, per the plan's minimum of one.
    expect(screen.queryByTestId("scenario-remove-0")).toBeNull();
    // Undo returns B at its original index with the selection restored.
    await userEvent.click(screen.getByTestId("undo-removal"));
    await vi.waitFor(() => expect(screen.getAllByTestId(/^scenario-card-/)).toHaveLength(2));
    expect(screen.queryByTestId("undo-toast")).toBeNull();
    expect(screen.getByTestId("scenario-card-1").textContent).toContain("B");
    expect(screen.getByTestId("scenario-select-1").getAttribute("aria-pressed")).toBe("true");
    await vi.waitFor(() =>
      expect(lastBody()).toEqual(seedBody({ scenarios: [card(TODAY, "6.5"), card("B", "6.5")] })),
    );
  });

  it("keeps the selection when a card that is not selected is removed", async () => {
    mockServer();
    renderPage();
    await screen.findByTestId("scenarios-card");
    await userEvent.click(screen.getByTestId("scenario-add"));
    await vi.waitFor(() => expect(screen.getAllByTestId(/^scenario-card-/)).toHaveLength(2));
    await userEvent.click(screen.getByTestId("scenario-add"));
    await vi.waitFor(() => expect(screen.getAllByTestId(/^scenario-card-/)).toHaveLength(3));
    // C is selected and pushed to 8 %; A and B stay on today's 6.5.
    await userEvent.clear(screen.getByTestId("rate-input"));
    await userEvent.type(screen.getByTestId("rate-input"), "8");
    await vi.waitFor(() => expect(screen.getByTestId("hero-borrow").textContent).toBe("$800,000"));
    // Remove A — not selected: the hero, the field and the selection must not budge to B's rate.
    await userEvent.click(screen.getByTestId("scenario-remove-0"));
    await vi.waitFor(() => expect(screen.getAllByTestId(/^scenario-card-/)).toHaveLength(2));
    expect(screen.getByTestId("scenario-select-1").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("scenario-card-1").textContent).toContain("C");
    expect(screen.getByTestId("hero-borrow").textContent).toBe("$800,000");
    expect((screen.getByTestId("rate-input") as HTMLInputElement).value).toBe("8");
    await vi.waitFor(() =>
      expect(lastBody()).toEqual(
        seedBody({ annualRatePercent: "8", scenarios: [card("B", "6.5"), card("C", "8")] }),
      ),
    );
  });

  it("dismisses the Undo without moving the selection when there is no room", async () => {
    mockServer();
    renderPage();
    await screen.findByTestId("scenarios-card");
    await userEvent.click(screen.getByTestId("scenario-add"));
    await vi.waitFor(() => expect(screen.getAllByTestId(/^scenario-card-/)).toHaveLength(2));
    await userEvent.click(screen.getByTestId("scenario-add"));
    await vi.waitFor(() => expect(screen.getAllByTestId(/^scenario-card-/)).toHaveLength(3));
    // Remove the selected C (its neighbour B takes over), then fresh-add a card back to three.
    await userEvent.click(screen.getByTestId("scenario-remove-2"));
    await screen.findByTestId("undo-toast");
    await userEvent.click(screen.getByTestId("scenario-add"));
    await vi.waitFor(() => expect(screen.getAllByTestId(/^scenario-card-/)).toHaveLength(3));
    // Undo finds no room: the toast dismisses, no card appears, and the selection stays on the
    // new one — no disc dangling over a card that was never restored, so the editors live on.
    await userEvent.click(screen.getByTestId("undo-removal"));
    expect(screen.queryByTestId("undo-toast")).toBeNull();
    expect(screen.getAllByTestId(/^scenario-card-/)).toHaveLength(3);
    expect(screen.getByTestId("scenario-select-2").getAttribute("aria-pressed")).toBe("true");
    // The rate field still drives the selected card.
    await userEvent.clear(screen.getByTestId("rate-input"));
    await userEvent.type(screen.getByTestId("rate-input"), "7.5");
    await vi.waitFor(() => expect(screen.getByTestId("hero-borrow").textContent).toBe("$750,000"));
    await vi.waitFor(() =>
      expect(lastBody()).toEqual(
        seedBody({
          annualRatePercent: "7.5",
          scenarios: [card(TODAY, "6.5"), card("B", "6.5"), card("C", "7.5")],
        }),
      ),
    );
  });

  it("takes any parseable zero as clearing the swing", async () => {
    mockServer();
    renderPage();
    await screen.findByTestId("scenarios-card");
    // A swing first, so there is something to clear.
    await userEvent.click(screen.getByTestId("scenario-swing-0"));
    await userEvent.type(screen.getByTestId("chip-input-rate-variability"), "1");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(screen.getByTestId("scenario-caption-0").textContent).toContain("±1% rate swing"),
    );
    // "0.0" is a zero like any other: it clears the swing, it is not refused as junk.
    await userEvent.click(screen.getByTestId("scenario-swing-0"));
    await userEvent.clear(screen.getByTestId("chip-input-rate-variability"));
    await userEvent.type(screen.getByTestId("chip-input-rate-variability"), "0.0");
    await userEvent.keyboard("{Enter}");
    expect(screen.queryByTestId("chip-input-rate-variability")).toBeNull();
    await vi.waitFor(() =>
      expect(screen.getByTestId("scenario-caption-0").textContent).not.toContain("rate swing"),
    );
    await vi.waitFor(() => expect(lastBody()).toEqual(seedBody()));
  });

  // ———— Rate-stress card (story HB-6 entry 5) ————

  /**
   * A mock server whose stress view follows the request: bars leave 2 000 000 minus
   * rate × $1,000 a month, the hatched row sits at the plan rate plus the buffer chip and
   * the check subtracts the body's spending (or the fixture's 5 000) — so typing $30,000.00
   * of spending visibly flips the chip into the warning.
   */
  function mockStressServer(): void {
    vi.mocked(api.fetchHomeBuying).mockImplementation(async (overrides) => {
      const rate = overrides.annualRatePercent ?? "6.5";
      const buffer = overrides.bufferPercentagePoints ?? "3";
      const stressRate = String(Number(rate) + Number(buffer));
      const leftAt = (r: string): number => 2_000_000 - Math.round(Number(r) * 100_000);
      const rows = overrides.scenarios?.map((s) => ({
        name: s.name,
        annualRatePercent: s.annualRatePercent,
        termYears: s.termYears,
        rateVariabilityPercent: s.rateVariabilityPercent ?? null,
        repaymentMonthlyCents: Math.round(Number(s.annualRatePercent) * 100_000),
        leftForActualLifeFortnightlyCents: Math.round(Number(s.annualRatePercent) * 10_000),
      }));
      if (rows === undefined) return plan();
      const after = leftAt(stressRate) - (overrides.usualSpendingMonthlyCents ?? 500_000);
      return plan({
        inputs: { ...plan().inputs, annualRatePercent: rate },
        scenarios: rows,
        stress: {
          stressAnnualRatePercent: stressRate,
          bufferPercentagePoints: buffer,
          survivesRateJump: after >= 0,
          leftAfterSpendingMonthlyCents: after,
          rows: [
            ...rows.map((r) => ({
              annualRatePercent: r.annualRatePercent,
              leftMonthlyCents: leftAt(r.annualRatePercent),
              isStress: false,
            })),
            { annualRatePercent: stressRate, leftMonthlyCents: leftAt(stressRate), isStress: true },
          ],
        },
      });
    });
  }

  it("shows a bar per scenario rate plus the hatched stress row at the test rate", async () => {
    mockStressServer();
    renderPage();
    await screen.findByTestId("stress-card");
    // The seeded card A at 6.5 % and the hatched row at 6.5 + 3 = 9.5 %; amounts are the
    // server's rows in whole dollars, only the rate moved between bars.
    const rowA = screen.getByTestId("stress-row-0");
    expect(rowA.textContent).toContain(`${TODAY} \u00b7 6.5%`);
    expect(rowA.textContent).toContain("$13,500");
    expect(rowA.className).toContain("font-semibold"); // the selected row sits bold
    expect(rowA.querySelector("i")?.className).toContain("bg-primary");
    const stressRow = screen.getByTestId("stress-row-1");
    expect(stressRow.textContent).toContain("+3% \u00b7 9.5%");
    expect(stressRow.textContent).toContain("$10,500");
    expect(stressRow.className).not.toContain("font-semibold"); // the row label stays quiet
    expect(stressRow.querySelector("i")?.className).toContain("repeating-linear-gradient");
    // Passing check: 10 500 − the 5 000 spending — the chip carries the buffer and the rate.
    expect(screen.getByTestId("stress-pass").textContent).toContain(
      "Survives a 3% rate jump (9.5%)",
    );
    // The caption names the test rate and the one loan every row keeps.
    expect(screen.getByTestId("stress-caption").textContent).toContain("6.5% plus 3%");
    expect(screen.getByTestId("stress-caption").textContent).toContain(
      "Every row keeps the same loan, $1,600,000 over 30 years.",
    );
  });

  it("flips the chip to a plain warning once spending crosses the stress line", async () => {
    mockStressServer();
    renderPage();
    await screen.findByTestId("stress-pass");
    // $30,000.00 a month is past the 10 500 left at 9.5 %: the chip gives way to the
    // shortfall — 30 000 − 10 500 = 19 500 a month.
    await userEvent.clear(screen.getByTestId("usual-spending-input"));
    await userEvent.type(screen.getByTestId("usual-spending-input"), "30000");
    await vi.waitFor(() => expect(screen.queryByTestId("stress-pass")).toBeNull());
    const warning = await screen.findByTestId("stress-warning");
    expect(warning.textContent).toContain("$19,500");
    expect(warning.textContent).toContain("9.5%");
    expect(warning.className).toContain("text-warning");
  });

  it("invites spending when the plan has no spending figure", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(
      plan({
        inputs: { ...plan().inputs, usualSpendingMonthlyCents: null },
        scenarios: [
          {
            name: TODAY,
            annualRatePercent: "6.5",
            termYears: 30,
            rateVariabilityPercent: null,
            repaymentMonthlyCents: 650_000,
            leftForActualLifeFortnightlyCents: 300_000,
          },
        ],
        stress: {
          stressAnnualRatePercent: "9.5",
          bufferPercentagePoints: "3",
          survivesRateJump: false,
          leftAfterSpendingMonthlyCents: null,
          rows: [
            { annualRatePercent: "6.5", leftMonthlyCents: 1_350_000, isStress: false },
            { annualRatePercent: "9.5", leftMonthlyCents: 1_050_000, isStress: true },
          ],
        },
      }),
    );
    renderPage();
    // The bars still draw — the check just cannot pass without a spending figure.
    await screen.findByTestId("stress-row-1");
    const warning = await screen.findByTestId("stress-warning");
    expect(warning.textContent).toContain("Share or type your usual spending");
    expect(warning.textContent).toContain("9.5%");
    expect(screen.queryByTestId("stress-pass")).toBeNull();
  });

  it("hides the stress card when the plan carries no stress view", async () => {
    mockServer();
    renderPage();
    await screen.findByTestId("hero-card");
    // mockServer predates the stress view: its plans carry scenario rows but never a
    // `stress` key, so the card stays hidden and the 15.1/15.3 page answers as it did.
    expect(screen.queryByTestId("stress-card")).toBeNull();
  });
});

// ———— Owned properties (story HB-7 entry 6) ————
// The "Properties you already own" card and its per-scenario flips. The figures below are
// exactly what a plan carries; the page renders them and relays the flip — it computes none.

const PROP_HAW: HomeBuyingPropertyCard = {
  id: "prop-haw",
  name: "Hawthorne Street",
  kind: "investment",
  valueCents: 78_000_000,
  loanBalanceCents: 42_000_000,
  rentMonthlyCents: 260_000,
  shareBp: 10_000,
  ownerLabel: "Alex",
  equityCents: 20_400_000,
  sellingCostsCents: 1_950_000,
  cgtCents: 2_740_000,
  saleProceedsCents: 31_310_000,
};

const PROP_MUTED = { id: "prop-new", name: "Newtown Flat", muted: true } as const;

const propPlan = (over: Partial<HomeBuyingPlan> = {}): HomeBuyingPlan =>
  plan({ properties: [PROP_HAW, PROP_MUTED], ...over });

describe("owned properties card (story HB-7 entry 6)", () => {
  it("renders the card with the mockup copy — and no Add-a-property button", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(propPlan());
    renderPage();
    const cardBox = await screen.findByTestId("properties-card");
    expect(cardBox.textContent).toContain("Properties you already own");
    expect(cardBox.textContent).toContain(
      "Use the equity or model selling. The big number updates as you flip.",
    );
    // The mockup's dl: whole-property figures, Yours = "{owner} {share}%".
    const entry = screen.getByTestId("property-entry-prop-haw");
    expect(entry.textContent).toContain("Hawthorne Street");
    expect(entry.textContent).toContain("$780,000");
    expect(entry.textContent).toContain("$420,000");
    expect(entry.textContent).toContain("$2,600 / mo");
    expect(entry.textContent).toContain("Alex 100%");
    // The mockup's "Add a property" button is deliberately NOT part of this entry.
    expect(screen.queryByRole("button", { name: /add a property/i })).toBeNull();
    // Nothing picked yet: neither segment option is pressed.
    const group = screen.getByRole("group", { name: "Hawthorne Street in this plan" });
    expect(
      within(group).getByRole("button", { name: "Use equity" }).getAttribute("aria-pressed"),
    ).toBe("false");
    expect(
      within(group).getByRole("button", { name: "Sell it" }).getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("Use equity rides the top level and the selected card, and shows its result line", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(propPlan());
    renderPage();
    await screen.findByTestId("properties-card");
    await userEvent.click(screen.getByTestId("property-choice-prop-haw-equity"));
    await vi.waitFor(() =>
      expect(lastBody()).toEqual(
        seedBody({
          scenarios: [
            card(TODAY, "6.5", 30, { properties: [{ id: "prop-haw", choice: "equity" }] }),
          ],
          properties: [{ id: "prop-haw", choice: "equity" }],
        }),
      ),
    );
    const result = screen.getByTestId("property-result-prop-haw");
    expect(result.textContent).toContain("Usable equity");
    expect(result.textContent).toContain("$204,000");
    expect(result.textContent).toContain("(80% of value, less the loan) goes to the deposit");
    expect(result.textContent).toContain("Rent counts as income at 80%.");
    expect(screen.getByTestId("property-choice-prop-haw-equity").getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("Sell it quotes proceeds, costs and the CGT estimate; clicking the lit option clears", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(propPlan());
    renderPage();
    await screen.findByTestId("properties-card");
    await userEvent.click(screen.getByTestId("property-choice-prop-haw-sell"));
    await vi.waitFor(() =>
      expect(lastBody()?.properties).toEqual([{ id: "prop-haw", choice: "sell" }]),
    );
    const result = screen.getByTestId("property-result-prop-haw");
    expect(result.textContent).toContain("About $313,100 to the deposit");
    expect(result.textContent).toContain("rent and repayments drop out");
    expect(result.textContent).toContain("2.5% selling costs ($19,500)");
    expect(result.textContent).toContain("CGT estimate ($27,400)");
    expect(result.textContent).toContain("estimate, not tax advice");
    // Clicking the lit option again takes the property back out of the plan.
    await userEvent.click(screen.getByTestId("property-choice-prop-haw-sell"));
    await vi.waitFor(() => expect(lastBody()?.properties).toEqual([]));
    expect(screen.queryByTestId("property-result-prop-haw")).toBeNull();
  });

  it("the muted card shows a name, a lock and dead controls — never figures", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(propPlan());
    renderPage();
    const mutedCard = await screen.findByTestId("property-muted-prop-new");
    expect(mutedCard.textContent).toContain("Newtown Flat");
    expect(mutedCard.textContent).toContain("Not in shared plans");
    expect(mutedCard.textContent).not.toContain("$");
    for (const value of ["equity", "sell"]) {
      expect(
        (screen.getByTestId(`property-choice-prop-new-${value}`) as HTMLButtonElement).disabled,
      ).toBe(true);
    }
  });

  it("choices are per scenario: B's pick leaves A dark and only B's caption names it", async () => {
    vi.mocked(api.fetchHomeBuying).mockImplementation(async (overrides) => {
      const rows = overrides.scenarios?.map((s) => ({
        name: s.name,
        annualRatePercent: s.annualRatePercent,
        termYears: s.termYears,
        rateVariabilityPercent: s.rateVariabilityPercent ?? null,
        repaymentMonthlyCents: 1_027_500,
        leftForActualLifeFortnightlyCents: 230_769,
      }));
      return propPlan(rows === undefined ? {} : { scenarios: rows });
    });
    renderPage();
    await screen.findByTestId("properties-card");
    await userEvent.click(screen.getByTestId("scenario-add"));
    await vi.waitFor(() => expect(screen.getAllByTestId(/^scenario-card-/)).toHaveLength(2));
    // B is selected now, so its flip rides the top level; A's row stays choiceless.
    await userEvent.click(screen.getByTestId("property-choice-prop-haw-equity"));
    await vi.waitFor(() =>
      expect(lastBody()).toEqual(
        seedBody({
          scenarios: [
            card(TODAY, "6.5"),
            card("B", "6.5", 30, { properties: [{ id: "prop-haw", choice: "equity" }] }),
          ],
          properties: [{ id: "prop-haw", choice: "equity" }],
        }),
      ),
    );
    await vi.waitFor(() =>
      expect(screen.getByTestId("scenario-caption-1").textContent).toContain(
        "\u00b7 Hawthorne Street: use equity",
      ),
    );
    expect(screen.getByTestId("scenario-caption-0").textContent).not.toContain("Hawthorne");
    // Switch back to A: the card follows A's (empty) picks and so does the top level.
    await userEvent.click(screen.getByTestId("scenario-select-0"));
    await vi.waitFor(() =>
      expect(lastBody()).toEqual(
        seedBody({
          scenarios: [
            card(TODAY, "6.5"),
            card("B", "6.5", 30, { properties: [{ id: "prop-haw", choice: "equity" }] }),
          ],
          properties: [],
        }),
      ),
    );
    expect(screen.getByTestId("property-choice-prop-haw-equity").getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("stays hidden while the plan carries no properties view", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan());
    renderPage();
    await screen.findByTestId("hero-card");
    expect(screen.queryByTestId("properties-card")).toBeNull();
  });
});

// ———— Saved plans (story HB-9 entry 7) ————

describe("Saved plans", () => {
  it("shows the pinned copy and gates Save on a name and a hero", async () => {
    vi.mocked(api.fetchHomePlans).mockResolvedValue([]);
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan());
    renderPage();
    await screen.findByTestId("hero-card");
    expect(screen.getByTestId("saved-plans-card").textContent).toContain(
      "Shared: either of you can reopen a plan and see it beside today\u2019s numbers.",
    );
    expect(screen.getByTestId("saved-plans-empty").textContent).toBe(
      "No saved plans yet. Save this one to compare next time.",
    );
    expect(screen.getByTestId("plan-name-input").getAttribute("placeholder")).toBe(
      "First look, Oct 2026",
    );
    // A hero alone is not enough — the name gates the button…
    expect((screen.getByTestId("save-plan") as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByTestId("plan-name-input"), "Autumn look");
    expect((screen.getByTestId("save-plan") as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId("plan-name-input") as HTMLInputElement).value).toBe("Autumn look");
    // …and without a hero (the empty planner) the plan cannot be saved at all.
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan({ hero: null, status: "empty" }));
    // The displayed plan only changes when the page asks again — nudge the rate to re-ask.
    await userEvent.type(screen.getByTestId("rate-input"), "6");
    await vi.waitFor(() =>
      expect((screen.getByTestId("save-plan") as HTMLButtonElement).disabled).toBe(true),
    );
    expect(screen.getByTestId("save-plan").textContent).toBe("Save plan");
  });

  it("saves the live body and lists the new row newest-first", async () => {
    vi.mocked(api.fetchHomePlans).mockResolvedValueOnce([]).mockResolvedValueOnce([savedView()]);
    mockServer();
    renderPage();
    await screen.findByTestId("hero-borrow");
    // Let the seed settle so the save body carries the "Today\u2019s rate" card.
    await vi.waitFor(() => expect(lastBody()).toEqual(seedBody()));
    await userEvent.type(screen.getByTestId("plan-name-input"), "First look, Oct 2026");
    await userEvent.click(screen.getByTestId("save-plan"));
    // The body mirrors the live request: typed money absent (all derived), the selected
    // card's rate/term top-level, its choices top-level too, and the card's name for reopen.
    await vi.waitFor(() =>
      expect(api.saveHomePlan).toHaveBeenCalledWith({
        name: "First look, Oct 2026",
        inputs: { annualRatePercent: "6.5", termYears: 30, selectedScenarioName: TODAY },
        scenarios: [card(TODAY, "6.5")],
        properties: [],
      }),
    );
    // The list refetch lands the new row: name, saved date, headline borrow and stored rate.
    await vi.waitFor(() => expect(screen.queryByTestId("saved-plans-empty")).toBeNull());
    const row = screen.getByTestId("saved-plan-plan-1");
    expect(row.textContent).toContain("First look, Oct 2026");
    expect(row.textContent).toContain("borrow ~$1,540,000 at 6.5%");
    expect(screen.getByTestId("open-plan-plan-1")).toBeTruthy();
    // The draft clears after a save that landed.
    expect((screen.getByTestId("plan-name-input") as HTMLInputElement).value).toBe("");
    // No delete or rename affordance exists anywhere on the row.
    expect(row.querySelector("button:not([data-testid^='open-plan-'])")).toBeNull();
  });

  it("reports a failed save and keeps the list untouched", async () => {
    vi.mocked(api.fetchHomePlans).mockResolvedValue([]);
    vi.mocked(api.saveHomePlan).mockRejectedValue(new Error("nope"));
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan());
    renderPage();
    await screen.findByTestId("hero-card");
    await userEvent.type(screen.getByTestId("plan-name-input"), "Doomed plan");
    await userEvent.click(screen.getByTestId("save-plan"));
    await vi.waitFor(() => expect(screen.getByTestId("save-error")).toBeTruthy());
    expect(screen.queryByTestId("saved-plans-empty")).toBeTruthy();
  });

  it("reopens with exact cents, merges the stored top-level choices, and compares", async () => {
    const view = savedView({
      name: "Autumn plan",
      annualRatePercent: "7",
      inputs: {
        // 705 050: whole-dollar echo would round this away and replay a different plan.
        takeHomeFortnightlyCents: 705_050,
        termYears: 30,
        annualRatePercent: "7",
        selectedScenarioName: "Higher",
        properties: [{ id: "prop-haw", choice: "equity" }],
      },
      scenarios: [
        card(TODAY, "6.5"),
        card("Higher", "7", 30, { properties: [{ id: "prop-haw", choice: "equity" }] }),
      ],
    });
    vi.mocked(api.fetchHomePlans).mockResolvedValue([view]);
    mockServer();
    renderPage();
    await screen.findByTestId("hero-borrow");
    await userEvent.click(screen.getByTestId("open-plan-plan-1"));
    // The replayed ask: exact cents, the stored cards, the named card's rate/term and its
    // merged top-level choices.
    await vi.waitFor(() =>
      expect(lastBody()).toEqual({
        takeHomeFortnightlyCents: 705_050,
        annualRatePercent: "7",
        termYears: 30,
        scenarios: [
          card(TODAY, "6.5"),
          card("Higher", "7", 30, { properties: [{ id: "prop-haw", choice: "equity" }] }),
        ],
        properties: [{ id: "prop-haw", choice: "equity" }],
      }),
    );
    // The field echoes the exact cent value, not a whole-dollar rounding.
    expect((screen.getByTestId("take-home-input") as HTMLInputElement).value).toBe("7050.5");
    // Selection restores by stored name — the "Higher" card drives the hero.
    expect(screen.getByTestId("scenario-select-1").getAttribute("aria-pressed")).toBe("true");
    // The saved headline sits beside today's recalculation (rate 7 → mock hero $700,000).
    // The ask having gone out is not the figure having landed: under load the tiles can still
    // show the default-rate response, so wait for the recomputed figure before reading it.
    const compare = await vi.waitFor(() => {
      const text = screen.getByTestId("compare-borrow").textContent ?? "";
      expect(text).toContain("$700,000");
      return text;
    });
    expect(compare).toContain("Saved");
    expect(compare).toContain("$1,540,000");
    expect(compare).toContain("Today");
    expect(screen.getByTestId("compare-repayment")).toBeTruthy();
    expect(screen.getByTestId("compare-left")).toBeTruthy();
    // Close comparison drops the tiles but keeps the page state.
    await userEvent.click(screen.getByTestId("close-comparison"));
    expect(screen.queryByTestId("compare-borrow")).toBeNull();
    expect((screen.getByTestId("take-home-input") as HTMLInputElement).value).toBe("7050.5");
  });

  it("warns when a saved choice is no longer shared — top-level only included", async () => {
    const view = savedView({
      // The choice lives only at the top level: a row saved straight through the API.
      inputs: {
        annualRatePercent: "6.5",
        termYears: 30,
        properties: [{ id: "prop-haw", choice: "equity" }],
      },
      scenarios: [card(TODAY, "6.5")],
    });
    vi.mocked(api.fetchHomePlans).mockResolvedValue([view]);
    // The response's world no longer shares Hawthorne: no properties view carries the id.
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan());
    renderPage();
    await screen.findByTestId("hero-card");
    expect(screen.queryByTestId("dropped-inputs-warning")).toBeNull();
    await userEvent.click(screen.getByTestId("open-plan-plan-1"));
    await vi.waitFor(() => expect(screen.getByTestId("compare-borrow")).toBeTruthy());
    expect(screen.getByTestId("dropped-inputs-warning").textContent).toBe(
      "Some inputs are no longer shared",
    );
  });

  it("stays quiet while every saved choice is still shared", async () => {
    const view = savedView({
      inputs: {
        annualRatePercent: "6.5",
        termYears: 30,
        properties: [{ id: "prop-haw", choice: "equity" }],
      },
    });
    vi.mocked(api.fetchHomePlans).mockResolvedValue([view]);
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan({ properties: [PROP_HAW] }));
    renderPage();
    await screen.findByTestId("hero-card");
    await userEvent.click(screen.getByTestId("open-plan-plan-1"));
    await vi.waitFor(() => expect(screen.getByTestId("compare-borrow")).toBeTruthy());
    expect(screen.queryByTestId("dropped-inputs-warning")).toBeNull();
  });
});
