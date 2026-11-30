// One narrative over the loans and property entries of epic 14 (ticket 12): Alex adds a hand
// loan with a past start, enters one past statement period on it, runs the extras what-if on
// it, opens the seeded property from the Properties card, and reads its tiles against the
// property view — then the journey's loan, back on Accounts, carries the API's own "% repaid"
// caption. Nothing here hard-codes the seed: every figure is read from the API and compared
// with what the page renders; only amounts the journey itself types are pinned. The loan is
// left in the world (there is no delete API), as `accounts.spec.ts` sets its precedent.
import { loadAccount, signInWithPassword } from "./helpers/account.ts";
import { expect, test } from "./helpers/csp.ts";

interface ApiInterestEntry {
  periodStart: string;
  periodEnd: string;
  interestCents: number;
  principalCents: number;
}

interface ApiLoanSchedule {
  schedule: {
    stillOwedCents: number;
    payoffDate: string;
    currentRate: string;
    repaidPercent: number;
    terms: { startOn: string; borrowedCents: number };
    interestEntries?: ApiInterestEntry[];
  } | null;
}

interface ApiWhatIf {
  baseline: { payoffDate: string };
  extras: { payoffDate: string; capCents: number | null } | null;
}

interface ApiPropertyCard {
  property: { name: string; valueAccountId: string };
}

interface ApiPropertyView {
  linked: boolean;
  figures: {
    equityCents: number | null;
    lvrPermille: number | null;
    gearing: { label: "negative" | "positive" | "neutral"; netCashCents: number } | null;
    fys: { fy: string; netCashCents: number | null }[];
  };
}

const MONEY = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pad = (n: number) => String(n).padStart(2, "0");

/** Today in the browser's zone, which is this machine's. */
function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** `day` plus calendar `months`, the day clamped to the month's length — Temporal's
 * `PlainDate.add({ months })` behaviour, which is what the amortisation walk uses. */
function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${pad(month)}-${pad(Math.min(d, lastDay))}`;
}

/** The first day of the calendar month after `day`'s own month. */
const monthAfter = (day: string) => `${addMonths(day, 1).slice(0, 7)}-01`;

/** The last day of `day`'s calendar month. */
function lastDayOfMonth(day: string): string {
  const [y, m] = day.split("-").map(Number) as [number, number];
  return `${y}-${pad(m)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
}

/** `2047-04-15` -> `Apr 2047`, the label the payoff markers and tiles carry. */
const monthYear = (day: string) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;

/** The bars card's axis slot for a period end: the quarter's ending month, `Jun 26`. */
function quarterLabel(day: string): string {
  const quarter = Number(day.slice(0, 4)) * 4 + Math.floor((Number(day.slice(5, 7)) - 1) / 3);
  const year = Math.floor(quarter / 4);
  const month = (quarter % 4) * 3 + 2;
  return `${MONTHS[month]} ${String(year).slice(-2)}`;
}

/** The financial year (July–June) a day falls in: `2026-11-30` -> `FY2027`, as the page names it. */
const fyLabel = (day: string) =>
  Number(day.slice(5, 7)) >= 7 ? `FY${Number(day.slice(0, 4)) + 1}` : `FY${day.slice(0, 4)}`;

/** `FY2027` -> `FY2026`. */
const previousFyLabel = (fy: string) => `FY${Number(fy.slice(2)) - 1}`;

const GEARING_LABEL = {
  negative: "Negatively geared",
  positive: "Positively geared",
  neutral: "Breaks even",
} as const;

/** A literal to match on, for labels and amounts that contain `$` and `(0)`. */
const literal = (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

/** The write guard (story 1.5) demands our Origin on POSTs; browsers send it, the API context does not. */
const ORIGIN = new URL(process.env.E2E_BASE_URL ?? "http://localhost:3000").origin;

test("one journey: add a loan, enter its statement interest, try the extras, read the property", async ({
  page,
}) => {
  await signInWithPassword(page, loadAccount());

  // — the hand-added loan, started half a year ago so its narrative has interest on it
  // (an interest period cannot begin before `terms.startOn`, loan-interest-entry.ts:88).
  await page.getByRole("link", { name: "Accounts", exact: true }).click();
  await page.getByRole("button", { name: "Add loan by hand" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Name").fill("Journey home loan");
  await sheet.getByLabel("Lender").fill("Journey Bank");
  await sheet.getByLabel("Rate (%)").fill("6");
  await sheet.getByLabel("Term (months)").fill("240");
  const startOn = addMonths(localToday(), -6);
  await sheet.getByLabel("Start", { exact: true }).fill(startOn);
  await sheet.getByLabel("Balance at start").fill("400000");
  await sheet.getByLabel("Repayment").fill("2865.75");
  const added = page.waitForResponse(
    (res) => res.url().endsWith("/api/loans") && res.request().method() === "POST",
  );
  await sheet.getByRole("button", { name: "Add loan" }).click();
  expect((await added).status()).toBe(201);

  // One save, then the detail opens itself.
  await expect(page).toHaveURL((url) => /^\/accounts\/[^/]+$/.test(url.pathname));
  const loanId = new URL(page.url()).pathname.split("/").pop() as string;
  const scheduleUrl = `/api/accounts/${loanId}/loan-schedule`;
  const facts = async (): Promise<ApiLoanSchedule> => {
    const res = await page.request.get(scheduleUrl);
    expect(res.status()).toBe(200);
    return (await res.json()) as ApiLoanSchedule;
  };

  // The walk answers the terms as typed, and the detail's tiles show its figures.
  const before = await facts();
  expect(before.schedule, "the hand-entered terms walk").not.toBeNull();
  expect(before.schedule?.currentRate).toBe("6");
  expect(before.schedule?.terms.startOn).toBe(startOn);
  await expect(page.getByRole("heading", { name: "Journey home loan" })).toBeVisible();
  const stillOwedTile = page.getByText("Still owed", { exact: true }).locator("xpath=..");
  await expect(
    stillOwedTile.getByText(MONEY.format((before.schedule?.stillOwedCents ?? 0) / 100), {
      exact: true,
    }),
  ).toBeVisible();
  const paidOffTile = page.getByText("Paid off", { exact: true }).locator("xpath=..");
  await expect(
    paidOffTile.getByText(monthYear(before.schedule?.payoffDate ?? ""), { exact: true }),
  ).toBeVisible();

  // — one past statement period on the loan the journey just added: the whole calendar
  // month after its start, so the period cannot start before `startOn` and ends well
  // before today (14.11 keeps at most one period straddling today).
  const periodStart = monthAfter(startOn);
  const periodEnd = lastDayOfMonth(periodStart);
  await page.getByText("+ Add from a statement").click();
  await page.getByLabel("Period start").fill(periodStart);
  await page.getByLabel("Period end").fill(periodEnd);
  await page.getByLabel("Interest from the statement").fill("1850");
  const entered = page.waitForResponse(
    (res) =>
      res.url().endsWith(`/api/accounts/${loanId}/loan-interest`) &&
      res.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Add" }).click();
  expect((await entered).status()).toBe(201);

  // The bars card gains its canvas, naming the quarter and the split the server worked out.
  const bars = page.getByTestId("loan-repayment-bars-chart");
  await expect(bars).toBeVisible();
  const withInterest = await facts();
  const entries = withInterest.schedule?.interestEntries ?? [];
  expect(entries).toHaveLength(1);
  const entry = entries[0] as ApiInterestEntry;
  expect(entry.periodStart).toBe(periodStart);
  expect(entry.periodEnd).toBe(periodEnd);
  expect(entry.interestCents).toBe(185_000);
  await expect(bars).toHaveAttribute(
    "aria-label",
    literal(
      `1 quarter with an entered figure (${quarterLabel(periodEnd)}), ` +
        `${MONEY.format(entry.principalCents / 100)} principal and ` +
        `${MONEY.format(entry.interestCents / 100)} interest.`,
    ),
  );

  // — the extras what-if on the same loan: the card must answer what the route answers,
  // and hand-entered terms carry no cap, so the contract line stays away.
  const whatIfUrl = `/api/accounts/${loanId}/loan-what-if`;
  const ask = async (body: Record<string, unknown>) => {
    const res = await page.request.post(whatIfUrl, { data: body, headers: { Origin: ORIGIN } });
    expect(res.ok(), `the route answers, got ${res.status()}`).toBe(true);
    return (await res.json()) as ApiWhatIf;
  };
  const whatIfCard = page.getByTestId("loan-what-if-card");
  await whatIfCard.getByLabel("Extra every month").fill("500");
  const extrasAnswer = await ask({ extraPerPeriodCents: 50_000 });
  expect(extrasAnswer.extras, "$500 a month has an answer").not.toBeNull();
  expect(extrasAnswer.extras?.capCents, "hand terms carry no extras cap").toBeNull();
  const extrasPayoff = monthYear(extrasAnswer.extras?.payoffDate ?? "");
  await expect(whatIfCard.getByText(extrasPayoff, { exact: true })).toBeVisible();
  await expect(whatIfCard.getByText(/sooner than /)).toBeVisible();
  await expect(whatIfCard.getByText("over the life of the loan")).toBeVisible();
  await expect(page.getByTestId("loan-what-if-cap")).toHaveCount(0);

  // — the seeded property, opened through the Properties card and compared to its view.
  await page.getByRole("link", { name: "Accounts", exact: true }).click();
  const propsRes = await page.request.get("/api/properties");
  expect(propsRes.status()).toBe(200);
  const cards = ((await propsRes.json()) as { cards: ApiPropertyCard[] }).cards;
  expect(cards.length, "the seeded household has a property").toBeGreaterThan(0);
  const property = cards[0] as ApiPropertyCard;
  await page.getByRole("link", { name: property.property.name }).first().click();
  await expect(page).toHaveURL(
    (url) => url.pathname === `/accounts/${property.property.valueAccountId}`,
  );
  const detail = page.getByTestId("property-detail");
  await expect(detail).toBeVisible();

  const viewRes = await page.request.get(
    `/api/accounts/${property.property.valueAccountId}/property`,
  );
  expect(viewRes.status()).toBe(200);
  const view = (await viewRes.json()) as ApiPropertyView;
  expect(view.linked).toBe(true);
  const { figures } = view;

  // The gearing card names the API's verdict and the last-FY figure behind it.
  if (figures.gearing !== null) {
    const gearingCard = page.getByTestId("gearing-card");
    await expect(gearingCard.getByText(GEARING_LABEL[figures.gearing.label])).toBeVisible();
    await expect(
      gearingCard.getByText(
        literal(
          `Last FY ${figures.gearing.netCashCents < 0 ? "short by" : "ahead by"} ${MONEY.format(Math.abs(figures.gearing.netCashCents) / 100)}`,
        ),
      ),
    ).toBeVisible();
  } else {
    await expect(page.getByTestId("gearing-card")).toHaveCount(0);
  }

  // The Net cash tiles answer their FYs — "—" while an FY's figure is null, exactly as
  // the view has it. The FY names follow the browser clock, recomputed the way the page does.
  const thisFy = fyLabel(localToday());
  const lastFy = previousFyLabel(thisFy);
  const tileValue = (title: string) =>
    detail.getByText(title, { exact: true }).locator("xpath=following-sibling::div[1]");
  const netCashOf = (fyName: string) => {
    const row = figures.fys.find((f) => f.fy === fyName);
    return row === undefined || row.netCashCents === null
      ? "—"
      : MONEY.format(row.netCashCents / 100);
  };
  await expect(tileValue(`Net cash ${thisFy} to date`)).toHaveText(netCashOf(thisFy));
  await expect(tileValue(`Net cash ${lastFy}`)).toHaveText(netCashOf(lastFy));

  // The Equity note speaks the API's LVR, rounded to whole percent.
  if (figures.equityCents !== null) {
    const equityNote = detail
      .getByText("Equity", { exact: true })
      .locator("xpath=following-sibling::div[2]");
    await expect(equityNote).toContainText(
      `${figures.lvrPermille === null ? "—" : Math.round(figures.lvrPermille / 10)}% of value`,
    );
  }

  // — home: the journey loan's Accounts row carries the "% repaid" caption the API gives,
  // over the $400,000.00 the journey typed.
  await page.getByRole("link", { name: "Accounts", exact: true }).click();
  const now = await facts();
  expect(now.schedule, "the loan still walks").not.toBeNull();
  const caption = `${now.schedule?.repaidPercent}% repaid of ${MONEY.format((now.schedule?.terms.borrowedCents ?? 0) / 100)}`;
  const row = page.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Journey home loan", exact: true }),
  });
  await expect(row).toHaveCount(1);
  await expect(row.getByText(caption)).toBeVisible();
});
