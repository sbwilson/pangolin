// One narrative over the home-buying planner (epic 15, ticket 11): Alex opens the planner,
// tunes the assessment-buffer chip to 0, builds three scenario cards with a typed 7.25 % on C,
// leans on a shared property's equity, saves the plan under a unique name, reopens it beside
// today's figures — then reads on /cash-flow the glimpse the save itself produced and follows
// "Open planner" back at today's rate. Like `loans-property-journey.spec.ts` nothing pins the
// seed: every figure is read from `POST /api/planning/home-buying` or
// `GET /api/planning/home-plans` and compared with what the page renders; the only literals
// are what the journey types — `0`, `7.25` and the plan name. Each beat asks the API the body
// the page *should* be sending (`scenarioBody` shape, chip override riding top level), so a
// page-composition bug surfaces even though no cents are pinned. The plan is left in the
// world (there is no delete API), so every assertion is count-relative and the name carries
// `Date.now().toString(36)`.
import type { APIResponse, Page, Response } from "@playwright/test";
import { loadAccount, signInWithPassword } from "./helpers/account.ts";
import { expect, test } from "./helpers/csp.ts";

/** The write guard (story 1.5) demands our Origin on POSTs; browsers send it, the API context does not. */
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
  inputs: { annualRatePercent: string; termYears: number };
  scenarios?: {
    name: string;
    annualRatePercent: string;
    repaymentMonthlyCents: number;
    leftForActualLifeFortnightlyCents: number;
  }[];
  properties?: { id: string; name: string; muted?: boolean; equityCents?: number }[];
}

/**
 * The compute POST with the Origin the CSRF guard expects, its ok checked — the same one
 * POST shape for every beat of the journey.
 */
async function planResponse(page: Page, body: Record<string, unknown> = {}): Promise<APIResponse> {
  const res = await page.request.post("/api/planning/home-buying", {
    data: body,
    headers: { Origin: ORIGIN },
  });
  expect(res.ok()).toBeTruthy();
  return res;
}

async function plan(page: Page, body: Record<string, unknown> = {}): Promise<HomeBuyingBody> {
  return (await (await planResponse(page, body)).json()) as HomeBuyingBody;
}

const heroBorrow = (page: Page) => page.getByTestId("hero-borrow");

interface ScenarioRowBody {
  readonly name: string;
  readonly annualRatePercent?: string;
  readonly termYears?: number;
  readonly properties?: readonly { readonly id: string; readonly choice: "equity" | "sell" }[];
}

/**
 * The body the page sends once its scenario cards have landed: the opening plan's rate and
 * term carry the top level and every named card defaults to the same opening figures —
 * only what the journey changes rides on the row — and `top` merges last, so the journey can
 * replace the top level (the rate typed into the selected card, the `properties` list, the
 * chip override).
 */
function scenarioBody(
  opening: HomeBuyingBody,
  rows: readonly ScenarioRowBody[],
  top: Record<string, unknown> = {},
): Record<string, unknown> {
  const annualRatePercent = opening.inputs.annualRatePercent;
  const termYears = opening.inputs.termYears;
  return {
    annualRatePercent,
    termYears,
    scenarios: rows.map((row) => ({ annualRatePercent, termYears, ...row })),
    ...top,
  };
}

interface PlanRow {
  id: string;
  name: string;
  createdAt: string;
  annualRatePercent: string | null;
  inputs: Record<string, unknown>;
  scenarios: { name: string; annualRatePercent: string; termYears: number }[];
  headline: {
    borrowCents: number;
    repaymentMonthlyCents: number;
    leftForActualLifeMonthlyCents: number;
  };
}

async function savedPlans(page: Page): Promise<PlanRow[]> {
  const res = await page.request.get("/api/planning/home-plans", {
    headers: { Origin: ORIGIN },
  });
  expect(res.ok()).toBeTruthy();
  return ((await res.json()) as { plans: PlanRow[] }).plans;
}

/**
 * Name it, click "Save plan", and wait for the POST's own response — the listener rides from
 * before the click so it cannot miss it — which puts every later list read after the commit.
 */
async function savePlanThroughUi(page: Page, name: string): Promise<Response> {
  const saved = page.waitForResponse(
    (r) => r.url().includes("/api/planning/home-plans") && r.request().method() === "POST",
  );
  await page.getByTestId("plan-name-input").fill(name);
  await page.getByTestId("save-plan").click();
  return await saved;
}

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

/** The estimate caption as the h1 disclaimer and the glimpse tail both carry it. */
const ESTIMATES = "Estimates, not a lender\u2019s offer (sadly).";

test("one journey: tune the buffer, build three scenarios, use equity, save, reopen, read the glimpse", async ({
  page,
}) => {
  await signInWithPassword(page, loadAccount());
  await page.goto("/planning/home-buying");

  // The five settle waits of the 320 px home-buying row (axe.spec.ts:1023-1038): the hero's
  // figures land first, then the cards the scenario-carrying second ask answers, then the
  // saved-plans list the household has.
  await expect(heroBorrow(page)).toBeVisible();
  await expect(page.getByTestId("scenarios-card")).toBeVisible();
  await expect(page.getByTestId("stress-card")).toBeVisible();
  await expect(page.getByTestId("properties-card")).toBeVisible();
  await expect(page.getByTestId("saved-plans-card")).toBeVisible();

  // The estimate captions: the h1 disclaimer is exact-match unique beside the lender card's
  // longer caption that repeats the phrase inside its own sentence.
  await expect(page.getByText(ESTIMATES, { exact: true })).toBeVisible();
  await expect(page.getByTestId("lender-card")).toContainText(
    `What a bank is likely to say, using rules lenders use. ${ESTIMATES} Click any assumption to change it.`,
  );

  // — the opening plan: today's rate and term, nothing pinned.
  const opening = await plan(page);
  expect(opening.status).toBe("ok");
  expect(opening.hero).not.toBeNull();

  // — the chip tune. Buffer → 0 tests the loan at the plain scenario rate, so the walk
  // reaches further: the hero must land on the answer the API gives for the same override,
  // composed onto the body the page rides by now (the seeded card mirrors the defaults; the
  // chip rides top level).
  const before = await heroBorrow(page).textContent();
  await page.getByTestId("lender-chip-buffer").getByRole("button").click();
  await page.getByTestId("chip-input-assessment-buffer").fill("0");
  await page.keyboard.press("Enter");
  const unbuffered = await plan(
    page,
    scenarioBody(opening, [{ name: "Today\u2019s rate" }], {
      properties: [],
      bufferPercentagePoints: "0",
    }),
  );
  expect(unbuffered.status).toBe("ok");
  expect(unbuffered.hero).not.toBeNull();
  await expect(heroBorrow(page)).toHaveText(WHOLE.format(unbuffered.hero!.borrowCents / 100));
  expect(await heroBorrow(page).textContent()).not.toBe(before);
  await expect(
    page.getByTestId("lender-chip-buffer").getByRole("img", { name: "changed" }),
  ).toBeVisible();

  // — three scenarios: add twice (duplicates named by position, selected as they land), and
  // the last one, C, takes the typed 7.25 % — the journey's own figure, one of its pins.
  await page.getByTestId("scenario-add").click();
  await expect(page.getByTestId("scenario-card-1")).toBeVisible();
  await page.getByTestId("scenario-add").click();
  await expect(page.getByTestId("scenario-card-2")).toBeVisible();
  await expect(page.getByTestId("scenario-add")).toBeDisabled();
  await expect(page.getByTestId("scenarios-card")).toContainText("Three at most");

  // Side by side: one row, three cards, increasing x.
  const boxes = [];
  for (const id of ["scenario-card-0", "scenario-card-1", "scenario-card-2"]) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box).not.toBeNull();
    boxes.push(box!);
  }
  expect(Math.abs(boxes[1]!.y - boxes[0]!.y)).toBeLessThan(2);
  expect(Math.abs(boxes[2]!.y - boxes[0]!.y)).toBeLessThan(2);
  expect(boxes[1]!.x).toBeGreaterThan(boxes[0]!.x);
  expect(boxes[2]!.x).toBeGreaterThan(boxes[1]!.x);

  await page.getByTestId("rate-input").fill("7.25");
  const cRows: ScenarioRowBody[] = [
    { name: "Today\u2019s rate" },
    { name: "B" },
    { name: "C", annualRatePercent: "7.25" },
  ];
  const composed = await plan(
    page,
    scenarioBody(opening, cRows, {
      annualRatePercent: "7.25",
      properties: [],
      bufferPercentagePoints: "0",
    }),
  );
  expect(composed.status).toBe("ok");
  expect(composed.scenarios).toBeDefined();
  expect(composed.scenarios!.length).toBe(3);
  for (const [i, row] of composed.scenarios!.entries()) {
    const card = page.getByTestId(`scenario-card-${String(i)}`);
    await expect(card).toContainText(`${row.annualRatePercent}%`);
    await expect(card).toContainText(`${WHOLE.format(row.repaymentMonthlyCents / 100)} / mo`);
    await expect(card).toContainText(
      `${WHOLE.format(row.leftForActualLifeFortnightlyCents / 100)} / fn`,
    );
  }
  // The selected card drives the hero at 7.25 %, buffer-free.
  expect(composed.hero).not.toBeNull();
  await expect(heroBorrow(page)).toHaveText(WHOLE.format(composed.hero!.borrowCents / 100));

  // — equity on the first non-muted property the API lists (Kestrel Lane on the seed, but
  // nothing here names it): the pick belongs to the selected card C, so its row and the top
  // level both carry it, exactly as the page's request will.
  expect(composed.properties).toBeDefined();
  const firstOwn = composed.properties!.find((p) => !("muted" in p));
  expect(firstOwn, "the seeded household has a shared property").toBeDefined();
  await page
    .getByTestId(`property-entry-${firstOwn!.id}`)
    .getByRole("button", { name: "Use equity" })
    .click();
  const equityPick = [{ id: firstOwn!.id, choice: "equity" as const }];
  const picked = await plan(
    page,
    scenarioBody(opening, [cRows[0]!, cRows[1]!, { ...cRows[2]!, properties: equityPick }], {
      annualRatePercent: "7.25",
      properties: equityPick,
      bufferPercentagePoints: "0",
    }),
  );
  expect(picked.status).toBe("ok");
  expect(picked.hero).not.toBeNull();
  await expect(heroBorrow(page)).toHaveText(WHOLE.format(picked.hero!.borrowCents / 100));
  await expect(page.getByTestId("deposit-line")).toContainText(
    WHOLE.format(picked.hero!.placeUpToCents / 100),
  );
  // The pick's own result line quotes the API's usable equity beside the segment.
  await expect(page.getByTestId(`property-result-${firstOwn!.id}`)).toContainText("Usable equity");
  await expect(page.getByTestId(`property-result-${firstOwn!.id}`)).toContainText(
    WHOLE.format((firstOwn as { equityCents?: number }).equityCents! / 100),
  );

  // — save: the page posts the live body, the list route returns what it stored, and the row
  // renders the headline the server computed at save time. Unique name, left in the world.
  const name = `E2E journey ${Date.now().toString(36)}`;
  const saved = await savePlanThroughUi(page, name);
  expect(saved.status()).toBe(201);

  const rows = await savedPlans(page);
  const mine = rows.find((r) => r.name === name);
  expect(mine).toBeDefined();
  expect(rows[0]!.id).toBe(mine!.id); // newest first
  // The stored headline is the composed ask's hero — the save recomputed the same body.
  expect(mine!.headline.borrowCents).toBe(picked.hero!.borrowCents);
  expect(mine!.annualRatePercent).toBe("7.25"); // the rate the journey typed onto C

  const row = page.getByTestId(`saved-plan-${mine!.id}`);
  await expect(row).toBeVisible();
  await expect(row).toContainText(name);
  await expect(row).toContainText(
    `borrow ~${WHOLE.format(mine!.headline.borrowCents / 100)} at ${mine!.annualRatePercent}%`,
  );

  // — reopen (HB-9): the stored body rides the compute again — data unchanged, so the tile's
  // Saved and Today lines both quote the saved borrow and the hero answers it cent for cent.
  await page.getByTestId(`open-plan-${mine!.id}`).click();
  const savedBorrow = WHOLE.format(mine!.headline.borrowCents / 100);
  await expect(heroBorrow(page)).toHaveText(savedBorrow);
  const compare = page.getByTestId("compare-borrow");
  await expect(compare).toContainText("Saved");
  await expect(compare).toContainText("Today");
  const tileText = (await compare.textContent()) ?? "";
  expect(tileText.split(savedBorrow).length - 1).toBe(2);
  await expect(page.getByTestId("compare-repayment")).toBeVisible();
  await expect(page.getByTestId("compare-left")).toBeVisible();
  // Everything the plan stored is still shared — no drop message.
  await expect(page.getByTestId("dropped-inputs-warning")).toHaveCount(0);

  await page.getByTestId("close-comparison").click();
  await expect(page.getByTestId("compare-borrow")).toHaveCount(0);

  // — the glimpse on /cash-flow (HB-13's latest-plan rule, off the plan this journey just
  // saved): latest saved inputs with the stored rate dropped, answering at today's rate.
  await page.goto("/cash-flow?from=2026-04-01&to=2026-06-30");
  await expect(page.getByTestId("home-buying-glimpse")).toBeVisible();
  const body = await glimpseBody(page);
  const answer = await computePlan(page, body);
  expect(answer.status).toBe("ok");
  expect(answer.hero).not.toBeNull();
  await expect(page.getByTestId("glimpse-borrow")).toHaveText(
    WHOLE.format(answer.hero!.borrowCents / 100),
  );
  // The "Estimates" tail shows with the second column — the default 1280 px viewport is on
  // `lg`, where the tail lives.
  await expect(
    page.getByTestId("glimpse-subline").getByText(ESTIMATES, { exact: true }),
  ).toBeVisible();

  // Open planner: today's rate rides the search param and the hero answers the API at it.
  const today = answer.inputs.todayAnnualRatePercent;
  await page.getByTestId("open-planner").click();
  await expect(page).toHaveURL(
    new RegExp(`/planning/home-buying\\?rate=${today.replace(".", "\\.")}$`),
  );
  const atToday = await computePlan(page, { annualRatePercent: today });
  expect(atToday.status).toBe("ok");
  expect(atToday.hero).not.toBeNull();
  await expect(heroBorrow(page)).toHaveText(WHOLE.format(atToday.hero!.borrowCents / 100));
});
