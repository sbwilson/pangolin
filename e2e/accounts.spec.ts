// The Accounts page and the account detail page, on the ledger ledger.spec.ts seeds: the
// playwright config runs this file after the rest of the suite (the seed loads once, into an
// empty ledger). Nothing here hard-codes the seed's contents: what each account should show is
// read from the accounts API and compared with what the page renders.
import { loadAccount, signInWithPassword } from "./helpers/account.ts";
import { expect, test } from "./helpers/csp.ts";

interface ApiAccount {
  id: string;
  name: string;
  type: string;
  lastImport: { through: string; source: string; importedAt: string } | null;
}

interface ApiTransactions {
  transactions: { postedOn: string }[];
  page: { total: number };
  summary: { count: number };
}

/** The Accounts page's groups, by the account types each holds (property has its own card). */
const GROUPS: Record<string, string[]> = {
  Cash: ["transaction", "offset"],
  Savings: ["savings"],
  Cards: ["credit_card"],
  Loans: ["home_loan"],
  Investments: ["brokerage", "super"],
  Other: ["vehicle", "other"],
};
const CASH_TYPES = ["transaction", "savings", "offset", "credit_card", "home_loan"];
const STALE_AFTER_DAYS = 45;

const MONEY = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pad = (n: number) => String(n).padStart(2, "0");

/** Today in the browser's zone, which is this machine's. */
function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const utcMs = (day: string) => Date.parse(`${day}T00:00:00Z`);

function isStale(newest: string | null): boolean {
  return newest !== null && (utcMs(localToday()) - utcMs(newest)) / 86_400_000 > STALE_AFTER_DAYS;
}

const freshness = (last: ApiAccount["lastImport"]) =>
  last === null
    ? "No imports yet"
    : `imported up to ${Number(last.through.slice(8))} ${MONTHS[Number(last.through.slice(5, 7)) - 1]} from ${last.source}`;

const shiftDay = (day: string, days: number) =>
  new Date(utcMs(day) + days * 86_400_000).toISOString().slice(0, 10);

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

test("the Accounts page groups each account, shows the Properties card and stale captions", async ({
  page,
}) => {
  await signInWithPassword(page, loadAccount());
  const res = await page.request.get("/api/accounts");
  expect(res.status()).toBe(200);
  const accounts = ((await res.json()) as { accounts: ApiAccount[] }).accounts;
  expect(accounts.length).toBeGreaterThan(0);

  await page.getByRole("link", { name: "Accounts" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/accounts");
  // Story 14.9: the placeholder is gone — the card lists the properties the API returns.
  const propsRes = await page.request.get("/api/properties");
  expect(propsRes.status()).toBe(200);
  const cards = (
    (await propsRes.json()) as {
      cards: { property: { name: string; valueAccountId: string } }[];
    }
  ).cards;
  if (cards.length === 0) {
    await expect(page.getByTestId("properties-empty")).toBeVisible();
  } else {
    await expect(page.getByRole("heading", { name: `Properties · ${cards.length}` })).toBeVisible();
    for (const card of cards) {
      await expect(page.getByRole("link", { name: card.property.name }).first()).toBeVisible();
    }
  }

  for (const [label, types] of Object.entries(GROUPS)) {
    const inGroup = accounts.filter((a) => types.includes(a.type));
    if (inGroup.length === 0) {
      await expect(page.getByRole("heading", { name: new RegExp(`^${label} ·`) })).toHaveCount(0);
      continue;
    }
    const group = page
      .getByRole("heading", { name: `${label} · ${inGroup.length}` })
      .locator("xpath=ancestor::section[1]");
    await expect(group).toBeVisible();
    for (const account of inGroup) {
      const row = group.getByRole("listitem").filter({
        has: page.getByRole("link", { name: account.name, exact: true }),
      });
      await expect(row).toHaveCount(1);
      const caption = row.getByText(new RegExp(`^${freshness(account.lastImport)}`));
      await expect(caption).toBeVisible();
      if (isStale(account.lastImport?.through ?? null)) {
        await expect(caption).toContainText("(stale)");
        // The warning colour is #8A5600 in the light theme.
        await expect(caption).toHaveClass(/text-warning/);
        await expect(caption).toHaveCSS("color", "rgb(138, 86, 0)");
      } else {
        await expect(caption).not.toContainText("stale");
      }
      // Only the cash types have a balance, and it is the server's figure.
      if (CASH_TYPES.includes(account.type)) {
        const balance = await page.request.get(`/api/accounts/${account.id}/balance`);
        const { balanceCents } = (await balance.json()) as { balanceCents: number };
        await expect(
          row.getByText(MONEY.format(balanceCents / 100), { exact: true }),
        ).toBeVisible();
      } else {
        await expect(row.getByText(/\$\d/)).toHaveCount(0);
      }
    }
  }
});

test("an account's page shows its balance, freshness and only its transactions in range", async ({
  page,
}) => {
  await signInWithPassword(page, loadAccount());
  const list = await page.request.get("/api/accounts");
  const accounts = ((await list.json()) as { accounts: ApiAccount[] }).accounts;
  // Freshness now follows imports, so the range comes from the account's own newest line.
  let account: ApiAccount | undefined;
  let newest = "";
  for (const candidate of accounts.filter((a) => a.type === "transaction")) {
    const listed = await page.request.get(`/api/ledger/transactions?account=${candidate.id}`);
    const days = ((await listed.json()) as ApiTransactions).transactions.map((t) => t.postedOn);
    if (days.length === 0) continue;
    account = candidate;
    newest = days.reduce((a, b) => (a > b ? a : b));
    break;
  }
  expect(account, "a transaction account with transactions").toBeDefined();
  if (account === undefined) return;
  const from = shiftDay(newest, -60);
  const range = `account=${account.id}&from=${from}&to=${newest}`;
  const inRange = await page.request.get(`/api/ledger/transactions?${range}`);
  const expected = (await inRange.json()) as ApiTransactions;
  expect(expected.summary.count).toBeGreaterThan(0);
  // The range really narrows the list: the account has older lines too.
  const all = await page.request.get(`/api/ledger/transactions?account=${account.id}`);
  expect(((await all.json()) as ApiTransactions).page.total).toBeGreaterThan(expected.page.total);

  await page.goto(`/accounts/${account.id}?from=${from}&to=${newest}`);
  await expect(page.getByRole("heading", { name: account.name, level: 2 })).toBeVisible();
  const balance = await page.request.get(`/api/accounts/${account.id}/balance`);
  const { balanceCents } = (await balance.json()) as { balanceCents: number };
  await expect(page.getByText(MONEY.format(balanceCents / 100), { exact: true })).toBeVisible();
  await expect(page.getByText(new RegExp(`^${freshness(account.lastImport)}`))).toBeVisible();

  const noun = expected.summary.count === 1 ? "transaction" : "transactions";
  await expect(page.getByText(new RegExp(`^${expected.summary.count} ${noun} ·`))).toBeVisible();
  const table = page.getByRole("table", { name: "Transactions" });
  await expect(table.locator("tbody").getByRole("checkbox")).toHaveCount(
    Math.min(50, expected.page.total),
  );
  // The page is already about one account: no Account filter, and the URL keeps the range only.
  await expect(page.getByRole("combobox", { name: "Account" })).toHaveCount(0);
  await page.getByRole("combobox", { name: "Type" }).selectOption("out");
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === `/accounts/${account.id}` &&
      url.searchParams.get("type") === "out" &&
      url.searchParams.get("from") === from &&
      !url.searchParams.has("account"),
  );
});

test("an unknown account shows not found", async ({ page }) => {
  await signInWithPassword(page, loadAccount());
  await page.goto("/accounts/no-such-account");
  await expect(page.getByText("Account not found")).toBeVisible();
});

// Story 14.3: the loan detail's Balance-over-time card and the repayment split the entered
// interest earns. Figures come from the API rather than being written out twice.
interface ApiLoanSchedule {
  schedule: {
    stillOwedCents: number;
    payoffDate: string;
    currentRate: string;
    repaidPercent: number;
    monthsToPayoff: number;
    interestEntries?: { periodStart: string; interestCents: number; principalCents: number }[];
    chart: {
      actual: { date: string; balanceCents: number }[];
      payoffDate: string;
      payoffWithExtrasDate: string | null;
    };
  } | null;
}

/** `2047-04-15` -> `Apr 2047`, the label the payoff markers carry. */
const monthYear = (day: string) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;

/** A literal to match on, for labels that contain `$` and `(0)`. */
const literal = (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

/** The write guard (story 1.5) demands our Origin on POSTs; browsers send it, the API context does not. */
const ORIGIN = new URL(process.env.E2E_BASE_URL ?? "http://localhost:3000").origin;

test("the seeded loan charts its balance lines, and an entered quarter draws one bar", async ({
  page,
}) => {
  await signInWithPassword(page, loadAccount());
  const list = await page.request.get("/api/accounts");
  const accounts = ((await list.json()) as { accounts: ApiAccount[] }).accounts;
  // The tracer loan is the one whose schedule the projection can walk; the Joint loan is
  // terms-free on purpose.
  let loan: ApiAccount | undefined;
  for (const candidate of accounts.filter((a) => a.type === "home_loan")) {
    const res = await page.request.get(`/api/accounts/${candidate.id}/loan-schedule`);
    if (((await res.json()) as ApiLoanSchedule).schedule !== null) {
      loan = candidate;
      break;
    }
  }
  expect(loan, "a loan with terms and a starting rate").toBeDefined();
  if (loan === undefined) return;
  const scheduleUrl = `/api/accounts/${loan.id}/loan-schedule`;
  const facts = async (): Promise<ApiLoanSchedule> =>
    (await (await page.request.get(scheduleUrl)).json()) as ApiLoanSchedule;
  const before = await facts();
  expect(before.schedule, "the seeded loan has a schedule").not.toBeNull();
  const chart = before.schedule?.chart as NonNullable<ApiLoanSchedule["schedule"]>["chart"];
  expect(before.schedule?.interestEntries ?? [], "nothing entered yet").toHaveLength(0);

  await page.goto(`/accounts/${loan.id}`);
  const card = page.getByTestId("loan-balance-card");
  await expect(card.getByText("The line you’re trying to get to zero.")).toBeVisible();
  await expect(card.getByText("Actual", { exact: true })).toBeVisible();
  await expect(card.getByText("Projected", { exact: true })).toBeVisible();
  // The seed records a $10,000.00 a year cap, so the assumption line is drawn and captioned.
  await expect(card.getByText("With extras", { exact: true })).toBeVisible();
  await expect(card.getByText(/a year cap/)).toBeVisible();
  const canvas = page.getByTestId("loan-balance-chart");
  await expect(canvas).toHaveAttribute(
    "aria-label",
    literal(`projected paid off ${monthYear(chart.payoffDate)}`),
  );
  if (chart.payoffWithExtrasDate !== null) {
    await expect(canvas).toHaveAttribute(
      "aria-label",
      literal(`with extras, ${monthYear(chart.payoffWithExtrasDate)}`),
    );
  }

  // Table mode carries the same numbers: the ledger's last month-end is what is owed today.
  await page.getByTestId("loan-balance-view-toggle").click();
  const table = page.getByRole("region", { name: "Balance over time by year" });
  await expect(table).toBeVisible();
  const owedToday = chart.actual[chart.actual.length - 1] as { balanceCents: number };
  await expect(table.locator("tbody tr").first()).toContainText(
    MONEY.format(owedToday.balanceCents / 100),
  );
  await expect(table.locator("tbody tr").last()).toContainText(MONEY.format(0));
  await expect(table.getByText(`Paid off ${monthYear(chart.payoffDate)}`)).toBeVisible();
  await page.getByTestId("loan-balance-view-toggle").click();
  await expect(canvas).toBeVisible();

  // Nothing entered yet: the repayment card has nothing to split and says so (story 14.3's AC).
  const barsCard = page.getByTestId("loan-repayment-bars-card");
  await expect(barsCard.getByText("Add interest from a statement to see the split.")).toBeVisible();
  // Enter one quarter off a statement (story 14.2's form): exactly that quarter gets a bar.
  const bars = page.getByTestId("loan-repayment-bars-chart");
  await expect(bars).toHaveCount(0);
  await page.getByText("+ Add from a statement").click();
  await page.getByLabel("Period start").fill("2026-04-01");
  await page.getByLabel("Period end").fill("2026-06-30");
  await page.getByLabel("Interest from the statement").fill("9000");
  await page.getByRole("button", { name: "Add" }).click();
  await expect(bars).toBeVisible();
  await expect(barsCard.getByText("Add interest from a statement to see the split.")).toHaveCount(
    0,
  );
  const after = await facts();
  const entries = after.schedule?.interestEntries ?? [];
  expect(entries).toHaveLength(1);
  const entered = entries[0] as { interestCents: number; principalCents: number };
  expect(entered.interestCents).toBe(900_000);
  // The canvas names the one quarter and the split the server worked out.
  await expect(bars).toHaveAttribute(
    "aria-label",
    literal(
      `1 quarter with an entered figure (Jun 26), ${MONEY.format(entered.principalCents / 100)} ` +
        `principal and ${MONEY.format(entered.interestCents / 100)} interest.`,
    ),
  );
  // AC 2: removing the figure puts the message back and takes the canvas away with it.
  await page.getByRole("button", { name: "Remove" }).click();
  await expect(bars).toHaveCount(0);
  await expect(barsCard.getByText("Add interest from a statement to see the split.")).toBeVisible();
});

// Story 14.4: the compute-only what-if cards. Figures come from the route itself; the page
// must answer what the route answers, live, and persist nothing a reload could find.
interface ApiWhatIf {
  baseline: { payoffDate: string };
  extras: { payoffDate: string } | null;
  offset: { payoffDate: string; monthsSooner: number } | null;
}

test("the what-if cards answer live on the seeded loan and persist nothing", async ({ page }) => {
  await signInWithPassword(page, loadAccount());
  const list = await page.request.get("/api/accounts");
  const accounts = ((await list.json()) as { accounts: ApiAccount[] }).accounts;
  let loan: ApiAccount | undefined;
  for (const candidate of accounts.filter((a) => a.type === "home_loan")) {
    const res = await page.request.get(`/api/accounts/${candidate.id}/loan-schedule`);
    const body = (await res.json()) as ApiLoanSchedule & {
      schedule?: { terms?: { offsetAccountId?: string | null } } | null;
    };
    if (body.schedule !== null && body.schedule?.terms?.offsetAccountId) {
      loan = candidate;
      break;
    }
  }
  expect(loan, "the tracer loan has terms and a linked offset").toBeDefined();
  if (loan === undefined) return;
  const scheduleUrl = `/api/accounts/${loan.id}/loan-schedule`;
  const whatIfUrl = `/api/accounts/${loan.id}/loan-what-if`;
  const facts = async () => (await (await page.request.get(scheduleUrl)).json()) as ApiLoanSchedule;
  const ask = async (body: Record<string, unknown>) => {
    const res = await page.request.post(whatIfUrl, { data: body, headers: { Origin: ORIGIN } });
    expect(res.ok(), `the route answers, got ${res.status()}`).toBe(true);
    return (await res.json()) as ApiWhatIf;
  };
  const before = await facts();
  expect(before.schedule, "the seeded loan has a schedule").not.toBeNull();

  await page.goto(`/accounts/${loan.id}`);
  const card = page.getByTestId("loan-what-if-card");
  await expect(card.getByText("Try it out. Nothing here is saved.")).toBeVisible();
  await expect(card.getByText("Type an amount to see the difference.")).toBeVisible();
  await expect(card.getByLabel("Extra every month")).toHaveValue("");

  // $500.00 a month: the card, the Paid off tile and the chart line all answer the same run.
  await card.getByLabel("Extra every month").fill("500");
  const extrasAnswer = await ask({ extraPerPeriodCents: 50_000 });
  expect(extrasAnswer.extras).not.toBeNull();
  const extrasPayoff = monthYear(extrasAnswer.extras?.payoffDate ?? "");
  await expect(card.getByText(extrasPayoff, { exact: true })).toBeVisible();
  await expect(card.getByText(/sooner than /)).toBeVisible();
  await expect(card.getByText("over the life of the loan")).toBeVisible();
  // The seeded terms carry the $10,000.00 cap, so the contract line is named.
  await expect(card.getByText(/Your contract caps extras at \$10,000 a year\./)).toBeVisible();
  await expect(page.getByText(`· ${extrasPayoff} with your extras`)).toBeVisible();
  const chart = page.getByTestId("loan-balance-chart");
  await expect(chart).toHaveAttribute("aria-label", literal(`with extras, ${extrasPayoff}`));
  // While the scenario drives the line, the cap-assumption caption steps aside.
  await expect(page.getByText(/a year cap/)).toHaveCount(0);

  // A one-off without its date is refused, and says so; the date answers it.
  await card.getByLabel("One-off extra").fill("5000");
  await expect(card.getByText("A one-off extra needs the date it is paid on")).toBeVisible();
  const oneOffDate = shiftDay(localToday(), 10);
  await card.getByLabel("One-off on").fill(oneOffDate);
  await expect(card.getByText("A one-off extra needs the date it is paid on")).toHaveCount(0);
  const both = await ask({ extraPerPeriodCents: 50_000, oneOffCents: 500_000, oneOffDate });
  await expect(
    card.getByText(monthYear(both.extras?.payoffDate ?? ""), { exact: true }),
  ).toBeVisible();

  // The offset slider: dragging it answers inside its own card.
  const offsetCard = page.getByTestId("loan-offset-card");
  await expect(offsetCard.getByText(/Offset .* today/)).toBeVisible();
  const slider = offsetCard.getByTestId("loan-offset-slider");
  await expect(offsetCard.getByTestId("loan-offset-caption")).toBeEmpty();
  await slider.press("End");
  // The slider's own max (4× today's balance, up to the next $10,000) is the figure typed
  // field shows after End; ask the route for the same one rather than restating the seed.
  const maxCents = await slider.evaluate((el) => Number((el as HTMLInputElement).max));
  const maxAnswer = await ask({ offsetCents: maxCents });
  expect(maxAnswer.offset).not.toBeNull();
  expect(maxAnswer.offset?.monthsSooner).toBeGreaterThan(0);
  await expect(offsetCard.getByTestId("loan-offset-caption")).toContainText(
    `paid off ${monthYear(maxAnswer.offset?.payoffDate ?? "")}`,
  );
  await expect(offsetCard.getByTestId("loan-offset-caption")).toContainText("months sooner");

  // Nothing was persisted: a reload finds nothing typed, the plain tile and line back, and
  // the schedule route answers exactly as it did before the asking.
  await page.reload();
  await expect(card.getByLabel("Extra every month")).toHaveValue("");
  await expect(card.getByLabel("One-off extra")).toHaveValue("");
  await expect(page.getByText(/with your extras/)).toHaveCount(0);
  await expect(offsetCard.getByTestId("loan-offset-caption")).toBeEmpty();
  await expect(chart).toHaveAttribute(
    "aria-label",
    literal(`with extras, ${monthYear(before.schedule?.chart.payoffWithExtrasDate ?? "")}`),
  );
  const after = await facts();
  expect(after.schedule?.payoffDate).toBe(before.schedule?.payoffDate);
  expect(after.schedule?.stillOwedCents).toBe(before.schedule?.stillOwedCents);
});

// Story 14.5: "Add loan by hand" from the Accounts page header. The AC 2 loan — $400,000.00
// at 6% over 20 years, $2,865.75 a month starting today — is typed in one sheet; the save
// lands on the loan's detail with the tiles and schedule its terms imply, and back on
// Accounts the Loans row carries the walk-derived "% repaid".
test("adding a loan by hand lands on its detail and the Loans row shows it repaid", async ({
  page,
}) => {
  await signInWithPassword(page, loadAccount());
  await page.getByRole("link", { name: "Accounts", exact: true }).click();
  await page.getByRole("button", { name: "Add loan by hand" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Name").fill("Hand-added home loan");
  await sheet.getByLabel("Lender").fill("Hand Bank");
  await sheet.getByLabel("Rate (%)").fill("6");
  await sheet.getByLabel("Term (months)").fill("240");
  await sheet.getByLabel("Start", { exact: true }).fill(localToday());
  await sheet.getByLabel("Balance at start").fill("400000");
  await sheet.getByLabel("Repayment").fill("2865.75");
  await sheet.getByRole("button", { name: "Add loan" }).click();

  // One save, then the detail opens itself.
  await expect(page).toHaveURL((url) => /^\/accounts\/[^/]+$/.test(url.pathname));
  const id = new URL(page.url()).pathname.split("/").pop() as string;

  // The route behind the detail answers the walk: 6%, and $2,865.75 a month pays this off
  // just inside the 240-month term. The walk books month 1 on its start day (month m falls on
  // start + m−1 months), so today's balance is the hand figure: $400,000.00 less the $865.75
  // of principal in the first repayment ($2,865.75 minus a month's interest, $2,000.00).
  const facts = (await (
    await page.request.get(`/api/accounts/${id}/loan-schedule`)
  ).json()) as ApiLoanSchedule;
  expect(facts.schedule, "the hand-entered terms walk").not.toBeNull();
  expect(facts.schedule?.currentRate).toBe("6");
  expect(facts.schedule?.stillOwedCents).toBe(39_913_425);
  expect(facts.schedule?.repaidPercent).toBe(0);
  // The payoff is pinned, not bounded: $2,865.75 a month amortises $400,000.00 at 6% to a
  // zero balance in month 240, and row m falls on start + (m−1) months.
  const payoff = addMonths(localToday(), 239);
  expect(facts.schedule?.monthsToPayoff).toBe(240);
  expect(facts.schedule?.payoffDate).toBe(payoff);

  // The detail shows the loan by name with its progress line and tiles, the "Paid off"
  // tile answering the month the walk ends on.
  await expect(page.getByRole("heading", { name: "Hand-added home loan" })).toBeVisible();
  await expect(page.getByText("0% repaid", { exact: true })).toBeVisible();
  await expect(page.getByText("$399,134.25", { exact: true }).first()).toBeVisible();
  const paidOffTile = page.getByText("Paid off", { exact: true }).locator("xpath=..");
  await expect(paidOffTile.getByText(monthYear(payoff), { exact: true })).toBeVisible();

  // Back on Accounts, the Loans row carries the "% repaid" caption for the new loan.
  await page.getByRole("link", { name: "Accounts", exact: true }).click();
  const row = page.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Hand-added home loan", exact: true }),
  });
  await expect(row).toHaveCount(1);
  await expect(row.getByText("0% repaid of $400,000.00")).toBeVisible();
});
