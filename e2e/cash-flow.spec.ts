import type { Page } from "@playwright/test";
import { alexSession } from "./helpers/account.ts";
import { expect, test } from "./helpers/csp.ts";

const ORIGIN = new URL(process.env.E2E_BASE_URL ?? "http://localhost:3000").origin;

/** The page's own whole-dollar house style (as in the home-buying spec). */
const WHOLE = new Intl.NumberFormat("en-AU", {
  style: "currency",
  currency: "AUD",
  maximumFractionDigits: 0,
});

interface GlimpseAnswer {
  status: string;
  hero: { borrowCents: number } | null;
  inputs: { annualRatePercent: string; todayAnnualRatePercent: string };
}

/** A direct ask of the pinned compute — the same route the glimpse rides. */
async function computePlan(page: Page, body: Record<string, unknown>): Promise<GlimpseAnswer> {
  const res = await page.request.post("/api/planning/home-buying", {
    data: body,
    headers: { Origin: ORIGIN },
  });
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as GlimpseAnswer;
}

/** The glimpse's compute body per the frozen rule: latest saved plan's inputs with the stored
 *  rate and card name stripped (properties kept), or `{}` when nothing is saved. */
async function glimpseBody(page: Page): Promise<Record<string, unknown>> {
  const res = await page.request.get("/api/planning/home-plans", {
    headers: { Origin: ORIGIN },
  });
  expect(res.ok()).toBeTruthy();
  const { plans } = (await res.json()) as { plans: { inputs: Record<string, unknown> }[] };
  const latest = plans[0]?.inputs;
  if (latest === undefined) return {};
  const { annualRatePercent: _r, selectedScenarioName: _n, ...stored } = latest;
  return stored;
}

test.describe("Cash Flow & Sankey", () => {
  test("desktop renders Sankey and P&L table with matching totals and zero CSP violations", async ({
    browser,
  }) => {
    const context = await browser.newContext({ storageState: await alexSession(browser) });
    const page = await context.newPage();
    await page.goto("/cash-flow?from=2026-04-01&to=2026-06-30");
    await expect(page.getByRole("heading", { level: 2, name: "Cash flow" })).toBeVisible();

    // Verify KPI tiles
    const tiles = page.getByTestId("cash-flow-tiles");
    await expect(tiles).toBeVisible();

    // Verify desktop Sankey card
    const sankeyCard = page.getByTestId("sankey-card");
    await expect(sankeyCard).toBeVisible();

    // Test detail level segmented controls (Groups -> Categories -> Both)
    const categoriesButton = page.getByRole("button", { name: "Categories" });
    await expect(categoriesButton).toBeVisible();
    await categoriesButton.click();
    await expect(categoriesButton).toHaveAttribute("aria-pressed", "true");

    const bothButton = page.getByRole("button", { name: "Both" });
    await expect(bothButton).toBeVisible();
    await bothButton.click();
    await expect(bothButton).toHaveAttribute("aria-pressed", "true");

    const groupsButton = page.getByRole("button", { name: "Groups" });
    await expect(groupsButton).toBeVisible();
    await groupsButton.click();
    await expect(groupsButton).toHaveAttribute("aria-pressed", "true");

    // Switch to Profit & loss table view
    const pnlButton = page.getByRole("button", { name: "Profit & loss" });
    await expect(pnlButton).toBeVisible();
    await pnlButton.click();

    // Verify P&L table renders
    const pnlTable = page.getByTestId("pnl-table");
    await expect(pnlTable).toBeVisible();

    // Switch back to Sankey to verify chart re-mounts without blank canvas
    const flowButton = page.getByRole("button", { name: "Sankey" });
    await expect(flowButton).toBeVisible();
    await flowButton.click();
    await expect(page.getByTestId("sankey-chart")).toBeVisible();

    // Switch back to Profit & loss table for table extraction
    await pnlButton.click();
    await expect(pnlTable).toBeVisible();

    // Extract Money in / Income and Money out / Expenses and verify equality
    const moneyInText = await tiles.locator("dd").nth(0).innerText();
    const moneyOutText = await tiles.locator("dd").nth(1).innerText();
    const keptText = await tiles.locator("dd").nth(2).innerText();

    const pnlIncomeText = await pnlTable
      .locator("tbody tr")
      .filter({ hasText: "Income" })
      .first()
      .locator("td")
      .nth(1)
      .innerText();
    const pnlExpenseText = await pnlTable
      .locator("tbody tr")
      .filter({ hasText: "Expenses" })
      .first()
      .locator("td")
      .nth(1)
      .innerText();
    const pnlKeptText = await pnlTable
      .locator("tbody tr")
      .filter({ hasText: "Kept" })
      .first()
      .locator("td")
      .nth(1)
      .innerText();

    expect(pnlIncomeText).toBe(moneyInText);
    expect(pnlExpenseText).toBe(moneyOutText);
    expect(pnlKeptText).toBe(keptText);

    // Test drill-down link from P&L table to /transactions
    const firstRowLink = pnlTable.locator("tbody tr a").first();
    if (await firstRowLink.isVisible()) {
      const href = await firstRowLink.getAttribute("href");
      expect(href).toContain("/transactions");
      await firstRowLink.click();
      await expect(page).toHaveURL(/\/transactions/);
    }
  });

  test("phone view (< md, 375 px) renders P&L table directly with no chart canvas", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      storageState: await alexSession(browser),
      viewport: { width: 375, height: 667 },
    });
    const page = await context.newPage();
    await page.goto("/cash-flow?from=2026-04-01&to=2026-06-30");
    await expect(page.getByRole("heading", { level: 2, name: "Cash flow" })).toBeVisible();

    // On phone, P&L table is rendered directly under phone container
    const phoneContainer = page.getByTestId("sankey-card-phone");
    await expect(phoneContainer).toBeVisible();
    await expect(phoneContainer.getByTestId("pnl-table")).toBeVisible();

    // No chart canvas is rendered on phone
    await expect(page.getByTestId("sankey-chart")).toHaveCount(0);
  });

  // Home buying glimpse (story HB-13 entry 8): the planner's answer beside the latest
  // transactions. Nothing pins cents — the page and the API are compared to each other, and
  // the body rule (latest saved inputs minus the stored rate, or `{}`) is reproduced from the
  // list route so the composition itself is under test.
  test.describe("Home buying glimpse", () => {
    test("pill click re-asks in place and Open planner carries the rate", async ({ browser }) => {
      const context = await browser.newContext({ storageState: await alexSession(browser) });
      const page = await context.newPage();
      await page.goto("/cash-flow?from=2026-04-01&to=2026-06-30");

      const glimpse = page.getByTestId("home-buying-glimpse");
      await expect(glimpse).toBeVisible();

      // The opening figures answer the composed body (latest saved plan at today's rate, or
      // the live default) — and the today pill is the pressed one.
      const body = await glimpseBody(page);
      const opening = await computePlan(page, body);
      expect(opening.status).toBe("ok");
      expect(opening.hero).not.toBeNull();
      const borrow = page.getByTestId("glimpse-borrow");
      await expect(borrow).toHaveText(WHOLE.format(opening.hero!.borrowCents / 100));
      const todayPill = page.getByTestId(`rate-pill-${opening.inputs.todayAnnualRatePercent}`);
      await expect(todayPill).toHaveAttribute("aria-pressed", "true");

      // Pick today + 0.5 (the third pill): figures swap in place, no navigation, and the
      // pressed pill moves. The rate comes off the pill's own testid — nothing is computed.
      const pill = page.locator("[data-testid^='rate-pill-']").nth(2);
      const pillRate = (await pill.getAttribute("data-testid"))!.slice("rate-pill-".length);
      await pill.click();
      const atRate = await computePlan(page, { ...body, annualRatePercent: pillRate });
      expect(atRate.status).toBe("ok");
      expect(atRate.hero).not.toBeNull();
      await expect(borrow).toHaveText(WHOLE.format(atRate.hero!.borrowCents / 100));
      await expect(pill).toHaveAttribute("aria-pressed", "true");
      expect(page.url()).toContain("/cash-flow");

      // Open planner: the rate rides as a search param and the planner hero answers it.
      await page.getByTestId("open-planner").click();
      await expect(page).toHaveURL(
        new RegExp(`/planning/home-buying\\?rate=${pillRate.replace(".", "\\.")}$`),
      );
      const plannerHero = await computePlan(page, { annualRatePercent: pillRate });
      expect(plannerHero.status).toBe("ok");
      await expect(page.getByTestId("hero-borrow")).toHaveText(
        WHOLE.format(plannerHero.hero!.borrowCents / 100),
      );
      await context.close();
    });

    test("phone layout hides the glimpse tiles with no horizontal scroll", async ({ browser }) => {
      const context = await browser.newContext({
        storageState: await alexSession(browser),
        viewport: { width: 390, height: 844 },
      });
      const page = await context.newPage();
      await page.goto("/cash-flow?from=2026-04-01&to=2026-06-30");

      await expect(page.getByTestId("home-buying-glimpse")).toBeVisible();
      // The phone mock has no tiles: they stand up with the second column on `lg`.
      await expect(page.getByTestId("glimpse-repayments-tile")).toBeHidden();
      await expect(page.getByTestId("glimpse-left-for-actual-life-tile")).toBeHidden();
      // No sideways page.
      const scroll = await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      );
      expect(scroll).toBe(true);
      await context.close();
    });
  });
});
