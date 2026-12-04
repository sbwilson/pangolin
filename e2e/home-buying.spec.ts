// Story 15.1 end to end: the home-buying hero settles from the seeded shared data, a typed
// fortnightly income recomputes it, and both partners' plan response bodies are byte-identical.
// Nothing hard-codes the seed: every figure is read from POST /api/planning/home-buying and
// compared with what the page renders; only the income the test itself types is pinned.
import type { Page } from "@playwright/test";
import { loadAccount, signInWithPassword } from "./helpers/account.ts";
import { expect, test } from "./helpers/csp.ts";

const ORIGIN = new URL(process.env.E2E_BASE_URL ?? "http://localhost:3000").origin;

/** The page's own whole-dollar house style (DESIGN: hero figures round to dollars). */
const WHOLE = new Intl.NumberFormat("en-AU", {
  style: "currency",
  currency: "AUD",
  maximumFractionDigits: 0,
});

interface HomeBuyingBody {
  status: string;
  hero: { borrowCents: number; placeUpToCents: number } | null;
}

async function plan(page: Page, body: Record<string, unknown> = {}): Promise<HomeBuyingBody> {
  const res = await page.request.post("/api/planning/home-buying", {
    data: body,
    headers: { Origin: ORIGIN },
  });
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as HomeBuyingBody;
}

const heroBorrow = (page: Page) => page.getByTestId("hero-borrow");

test("the hero settles from the seeded shared data", async ({ page }) => {
  await signInWithPassword(page, loadAccount());
  await page.goto("/planning/home-buying");
  // The settle: the hero figure arrives; while loading the card shows only a dash.
  await expect(heroBorrow(page)).toBeVisible();
  const body = await plan(page);
  expect(body.status).toBe("ok");
  expect(body.hero).not.toBeNull();
  await expect(heroBorrow(page)).toHaveText(WHOLE.format(body.hero!.borrowCents / 100));
  await expect(page.getByTestId("deposit-line")).toContainText(
    WHOLE.format(body.hero!.placeUpToCents / 100),
  );
});

test("typing a fortnightly income recomputes the hero", async ({ page }) => {
  await signInWithPassword(page, loadAccount());
  await page.goto("/planning/home-buying");
  await expect(heroBorrow(page)).toBeVisible();
  const before = await heroBorrow(page).textContent();

  // $4,000 a fortnight still leaves headroom over the derived household spending; the debounced
  // call must move the hero to the answer the API gives for the same typed figure.
  await page.getByTestId("take-home-input").fill("4000");
  await expect(page.getByTestId("take-home-input")).toHaveValue("4000");
  const typed = await plan(page, { takeHomeFortnightlyCents: 400_000 });
  expect(typed.status).toBe("ok");
  expect(typed.hero).not.toBeNull();
  await expect(heroBorrow(page)).toHaveText(WHOLE.format(typed.hero!.borrowCents / 100));
  expect(await heroBorrow(page).textContent()).not.toBe(before);
});

test("both partners receive byte-identical plans", async ({ page, browser }) => {
  await signInWithPassword(page, loadAccount());
  const asAlex = await page.request.post("/api/planning/home-buying", {
    data: {},
    headers: { Origin: ORIGIN },
  });
  expect(asAlex.ok()).toBeTruthy();
  const alexBody = await asAlex.text();
  expect(alexBody).toContain('"status":"ok"');

  // Sam signs in through their own context; the raw response bodies must match byte for byte.
  const samContext = await browser.newContext();
  try {
    const samPage = await samContext.newPage();
    await signInWithPassword(samPage, loadAccount("partner"));
    const asSam = await samPage.request.post("/api/planning/home-buying", {
      data: {},
      headers: { Origin: ORIGIN },
    });
    expect(asSam.ok()).toBeTruthy();
    expect(await asSam.text()).toBe(alexBody);
  } finally {
    await samContext.close();
  }
});
