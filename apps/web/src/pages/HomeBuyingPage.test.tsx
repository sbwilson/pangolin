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
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HomeBuyingPlan } from "../api.ts";
import * as api from "../api.ts";
import { HomeBuyingPage } from "./HomeBuyingPage.tsx";

vi.mock("../api.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.ts")>()),
  fetchHomeBuying: vi.fn(),
}));

afterEach(() => cleanup());
beforeEach(() => {
  vi.resetAllMocks();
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
  calculator: {
    amountCents: 160_000_000,
    annualRatePercent: "6.5",
    repaymentMonthlyCents: 1_010_000,
    repaymentFortnightlyCents: 466_154,
  },
  nextPayDate: "2026-07-15",
  ...over,
});

function renderPage() {
  const root = createRootRoute();
  const page = createRoute({
    getParentRoute: () => root,
    path: "/planning/home-buying",
    component: HomeBuyingPage,
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/planning/home-buying"] }),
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
    await userEvent.type(screen.getByTestId("rate-input"), "7");
    await vi.waitFor(() =>
      expect(api.fetchHomeBuying).toHaveBeenCalledWith({ annualRatePercent: "6.57" }),
    );
    await userEvent.clear(screen.getByTestId("rate-input"));
    await userEvent.type(screen.getByTestId("rate-input"), "7.5");
    await vi.waitFor(() =>
      expect(api.fetchHomeBuying).toHaveBeenCalledWith({ annualRatePercent: "7.5" }),
    );
  });

  it("keeps the last figures when a recalc fails", async () => {
    vi.mocked(api.fetchHomeBuying)
      .mockResolvedValueOnce(plan())
      .mockRejectedValueOnce(new Error("boom"));
    renderPage();
    await screen.findByTestId("hero-borrow");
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
      expect(api.fetchHomeBuying).toHaveBeenCalledWith({ annualRatePercent: "12.5" }),
    );
  });

  it("warns plainly instead of showing a hero number with no headroom", async () => {
    vi.mocked(api.fetchHomeBuying).mockResolvedValue(plan({ status: "noHeadroom", hero: null }));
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
});
