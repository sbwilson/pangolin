// The Property detail page and the loan's "property behind it" card (story 14.9), on the
// seed's investment property: everything the page shows it reads from the property view,
// so the assertions come from the same API.
import { loadAccount, signInWithPassword } from "./helpers/account.ts";
import { expect, test } from "./helpers/csp.ts";

interface PropertyView {
  linked: boolean;
  role: string;
  property: { name: string; place: string | null; weeklyRentCents: number | null };
  figures: {
    valuation: { cents: number; asOfMonth: string } | null;
    loanBalanceCents: number | null;
    equityCents: number | null;
  };
}

const WHOLE = new Intl.NumberFormat("en-AU", {
  style: "currency",
  currency: "AUD",
  maximumFractionDigits: 0,
});
const MONEY = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });

/** Escape a rendered amount so it can only match itself on the page. */
const esc = (text: string) => text.replace(/[$,.]/g, (c) => `\\${c}`);

test("the Properties card opens Property detail with the server's figures", async ({ page }) => {
  await signInWithPassword(page, loadAccount());
  const list = await page.request.get("/api/properties");
  expect(list.status()).toBe(200);
  const cards = (
    (await list.json()) as {
      cards: { property: { name: string; valueAccountId: string } }[];
    }
  ).cards;
  expect(cards.length).toBeGreaterThan(0);
  const card = cards[0]!;

  const res = await page.request.get(`/api/accounts/${card.property.valueAccountId}/property`);
  expect(res.status()).toBe(200);
  const view = (await res.json()) as PropertyView;
  expect(view.linked).toBe(true);

  await page.getByRole("link", { name: "Accounts" }).click();
  await page.getByRole("link", { name: card.property.name }).first().click();
  await expect(page).toHaveURL(
    (url) => url.pathname === `/accounts/${card.property.valueAccountId}`,
  );

  // The header line, the chart card, the gearing, the FY table, value and ownership.
  await expect(page.getByText("Rent in, costs out")).toBeVisible();
  await expect(page.getByText("Value and loan")).toBeVisible();
  await expect(page.getByText("Who owns it")).toBeVisible();
  await expect(page.getByText("Rent and costs by financial year")).toBeVisible();
  if (view.property.weeklyRentCents !== null) {
    await expect(
      page.getByText(`rented at ${MONEY.format(view.property.weeklyRentCents / 100)} a week`),
    ).toBeVisible();
  }
  if (view.figures.valuation !== null) {
    await expect(
      page.getByText(new RegExp(esc(WHOLE.format(view.figures.valuation.cents / 100)))),
    ).toBeVisible();
  }
  if (view.figures.equityCents !== null) {
    await expect(
      page.getByText(new RegExp(esc(WHOLE.format(view.figures.equityCents / 100)))),
    ).toBeVisible();
  }
});

test("Loan detail shows the property behind it and its own ownership editor", async ({ page }) => {
  await signInWithPassword(page, loadAccount());
  const res = await page.request.get("/api/properties");
  const cards = (
    (await res.json()) as {
      cards: { property: { loanAccountId: string | null } }[];
    }
  ).cards;
  const card = cards.find((c) => c.property.loanAccountId !== null);
  expect(card).toBeDefined();

  await page.goto(`/accounts/${card!.property.loanAccountId}`);
  await expect(page.getByText("The property behind it")).toBeVisible();
  await expect(page.getByText("Who owns this loan")).toBeVisible();
  await expect(page.getByRole("link", { name: "View property →" })).toBeVisible();
});
