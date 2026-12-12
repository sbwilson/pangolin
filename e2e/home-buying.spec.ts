// Stories 15.1 + 15.3 (+ HB-8 scenarios, + HB-6 stress card, + HB-7 owned properties) end to
// end: the lender-style
// hero settles from the seeded shared data, a typed fortnightly income recomputes it, an
// assumption chip moves it, the scenario cards sit side by side answering the API's rows, the
// rate-stress bars answer the API's stress view, and both partners' plan response bodies are
// byte-identical. Nothing hard-codes the seed: every figure is read from
// POST /api/planning/home-buying and compared with what the page renders; only the income,
// chip value and scenario rate the test itself types are pinned.
import type { Page } from "@playwright/test";
import { loadAccount, partnerSessionFile, signInWithPassword } from "./helpers/account.ts";
import { expect, test, watchCsp } from "./helpers/csp.ts";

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
  lender: {
    borrowCents: number;
    simpleBorrowCents: number;
    assessmentRatePercent: string;
  } | null;
  inputs: { annualRatePercent: string; termYears: number };
  scenarios?: {
    name: string;
    annualRatePercent: string;
    repaymentMonthlyCents: number;
    leftForActualLifeFortnightlyCents: number;
  }[];
  stress?: {
    stressAnnualRatePercent: string;
    bufferPercentagePoints: string;
    survivesRateJump: boolean;
    leftAfterSpendingMonthlyCents: number | null;
    rows: { annualRatePercent: string; leftMonthlyCents: number; isStress: boolean }[];
  };
  properties?: { id: string; name: string; muted?: boolean; equityCents?: number }[];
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
  // The lender-style card (story 15.3): its primary tile is the hero's figure, while the
  // simple calculator keeps its own, higher number beside it.
  await expect(page.getByTestId("lender-card")).toBeVisible();
  await expect(page.getByTestId("lender-tile")).toContainText(
    WHOLE.format(body.hero!.borrowCents / 100),
  );
  expect(body.lender).not.toBeNull();
  await expect(page.getByTestId("simple-tile")).toContainText(
    WHOLE.format(body.lender!.simpleBorrowCents / 100),
  );
});

test("an assumption chip recomputes the hero and resets back", async ({ page }) => {
  await signInWithPassword(page, loadAccount());
  await page.goto("/planning/home-buying");
  await expect(heroBorrow(page)).toBeVisible();
  const before = await heroBorrow(page).textContent();

  // Buffer → 0: the loan is tested at the plain scenario rate, so the walk reaches further
  // and the debounced hero lands on the answer the API gives for the same override.
  await page.getByTestId("lender-chip-buffer").getByRole("button").click();
  await page.getByTestId("chip-input-assessment-buffer").fill("0");
  await page.keyboard.press("Enter");
  const unbuffered = await plan(page, { bufferPercentagePoints: "0" });
  expect(unbuffered.status).toBe("ok");
  await expect(heroBorrow(page)).toHaveText(WHOLE.format(unbuffered.hero!.borrowCents / 100));
  expect(await heroBorrow(page).textContent()).not.toBe(before);
  // The changed dot and "Reset all" mark the override; resetting settles back to the start.
  await expect(
    page.getByTestId("lender-chip-buffer").getByRole("img", { name: "changed" }),
  ).toBeVisible();
  await page.getByTestId("lender-reset-all").click();
  const back = await plan(page);
  await expect(heroBorrow(page)).toHaveText(WHOLE.format(back.hero!.borrowCents / 100));
});

test("typing a fortnightly income recomputes the hero", async ({ page }) => {
  await signInWithPassword(page, loadAccount());
  await page.goto("/planning/home-buying");
  await expect(heroBorrow(page)).toBeVisible();
  const before = await heroBorrow(page).textContent();

  // $7,000 a fortnight annualises to 1 820 000 cents a month — still above the assessed living
  // costs plus the card commitment, so the lender rule keeps headroom; the debounced call must
  // move the hero to the answer the API gives for the same typed figure.
  await page.getByTestId("take-home-input").fill("7000");
  await expect(page.getByTestId("take-home-input")).toHaveValue("7000");
  const typed = await plan(page, { takeHomeFortnightlyCents: 700_000 });
  expect(typed.status).toBe("ok");
  expect(typed.hero).not.toBeNull();
  await expect(heroBorrow(page)).toHaveText(WHOLE.format(typed.hero!.borrowCents / 100));
  expect(await heroBorrow(page).textContent()).not.toBe(before);
});

test("both partners receive byte-identical plans", async ({ page, browser, cspViolations }) => {
  await signInWithPassword(page, loadAccount());
  const asAlex = await page.request.post("/api/planning/home-buying", {
    data: {},
    headers: { Origin: ORIGIN },
  });
  expect(asAlex.ok()).toBeTruthy();
  const alexBody = await asAlex.text();
  expect(alexBody).toContain('"status":"ok"');

  // Sam acts with the session saved at registration (the ledger.spec idiom): the auth spec's
  // lockout test locks Sam's email for 15 minutes of wall clock, so signing in by password
  // again within that window is refused (429) — see the note in auth.spec. The raw response
  // bodies must still match byte for byte.
  const samContext = await browser.newContext({ storageState: partnerSessionFile });
  await watchCsp(samContext, cspViolations);
  try {
    const samPage = await samContext.newPage();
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

test("scenario cards sit side by side and answer the API rows", async ({ page }) => {
  await signInWithPassword(page, loadAccount());
  await page.goto("/planning/home-buying");
  await expect(heroBorrow(page)).toBeVisible();

  // The seed: one card named for today, holding the rate the opening plan applied — nothing
  // hard-coded, the figure is read back from the API like every other one in this spec.
  const opening = await plan(page);
  expect(opening.inputs.annualRatePercent).toBeTruthy();
  const seedRate = opening.inputs.annualRatePercent;
  const term = opening.inputs.termYears;
  await expect(page.getByTestId("scenarios-card")).toBeVisible();
  await expect(page.getByTestId("scenario-card-0")).toContainText("Today\u2019s rate");
  await expect(page.getByTestId("scenario-card-0")).toContainText(`${seedRate}%`);

  // Add twice: duplicates named by position, selected as they land; three at most locks it.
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

  // The selected card (C) takes a typed 7.25 % — the test's own figure, the only pin. The
  // server's rows for the exact body the page sends must equal what the cards render, and
  // the selected row must equal the hero, cent for cent (the Design Notes' duplication).
  await page.getByTestId("rate-input").fill("7.25");
  const body = await plan(page, {
    annualRatePercent: "7.25",
    termYears: term,
    scenarios: [
      { name: "Today\u2019s rate", annualRatePercent: seedRate, termYears: term },
      { name: "B", annualRatePercent: seedRate, termYears: term },
      { name: "C", annualRatePercent: "7.25", termYears: term },
    ],
  });
  expect(body.status).toBe("ok");
  expect(body.scenarios).toBeDefined();
  expect(body.scenarios!.length).toBe(3);
  for (const [i, row] of body.scenarios!.entries()) {
    const card = page.getByTestId(`scenario-card-${String(i)}`);
    await expect(card).toContainText(`${row.annualRatePercent}%`);
    await expect(card).toContainText(`${WHOLE.format(row.repaymentMonthlyCents / 100)} / mo`);
    await expect(card).toContainText(
      `${WHOLE.format(row.leftForActualLifeFortnightlyCents / 100)} / fn`,
    );
  }
  // A and B still sit at today's rate; C drives the hero at 7.25 %.
  expect(body.scenarios![0]!.repaymentMonthlyCents).toBe(body.scenarios![1]!.repaymentMonthlyCents);
  expect(body.scenarios![2]!.repaymentMonthlyCents).not.toBe(
    body.scenarios![0]!.repaymentMonthlyCents,
  );
  await expect(heroBorrow(page)).toHaveText(WHOLE.format(body.hero!.borrowCents / 100));
});

test("the stress card answers the API rows and hatches the test-rate bar", async ({ page }) => {
  await signInWithPassword(page, loadAccount());
  await page.goto("/planning/home-buying");
  await expect(page.getByTestId("stress-card")).toBeVisible();

  // The body the page sends once its one seeded card lands — today's rate, nothing pinned.
  const opening = await plan(page);
  const seedRate = opening.inputs.annualRatePercent;
  const term = opening.inputs.termYears;
  const body = await plan(page, {
    annualRatePercent: seedRate,
    termYears: term,
    scenarios: [{ name: "Today\u2019s rate", annualRatePercent: seedRate, termYears: term }],
  });
  expect(body.stress).toBeDefined();
  const stress = body.stress!;
  // The hatched row is the plan rate plus the buffer chip — the lender card's "tests at"
  // figure, checked where both come from: the API's own strings.
  expect(stress.stressAnnualRatePercent).toBe(body.lender!.assessmentRatePercent);
  // One scenario bar plus the stress row; the selected row is bold, the stress row hatched.
  expect(stress.rows.length).toBe(2);
  await expect(page.getByTestId("stress-row-0")).toHaveClass(/font-semibold/);
  await expect(page.getByTestId("stress-row-1").locator("i")).toHaveClass(
    /repeating-linear-gradient/,
  );
  for (const [i, row] of stress.rows.entries()) {
    const bar = page.getByTestId(`stress-row-${String(i)}`);
    await expect(bar).toContainText(`\u00b7 ${row.annualRatePercent}%`);
    await expect(bar).toContainText(WHOLE.format(row.leftMonthlyCents / 100));
  }
  await expect(page.getByTestId("stress-row-1")).toContainText(
    `+${stress.bufferPercentagePoints}% \u00b7 ${stress.stressAnnualRatePercent}%`,
  );
  // The check follows the API's verdict: the pass chip names the buffer and the test rate,
  // a plain warning stands where the plan does not survive.
  if (stress.survivesRateJump) {
    await expect(page.getByTestId("stress-pass")).toContainText(
      `Survives a ${stress.bufferPercentagePoints}% rate jump (${stress.stressAnnualRatePercent}%)`,
    );
  } else {
    await expect(page.getByTestId("stress-warning")).toBeVisible();
  }
});

test("owned properties: Use equity moves the hero and the place line", async ({ page }) => {
  await signInWithPassword(page, loadAccount());
  await page.goto("/planning/home-buying");
  await expect(heroBorrow(page)).toBeVisible();

  // The card arrives with the settled scenario ask (the properties key rides it), listing
  // the shared properties oldest-first: Kestrel Lane precedes the HB-7 demos.
  const body = await plan(page, { properties: [] });
  expect(body.properties).toBeDefined();
  const names = body.properties!.filter((p) => !("muted" in p)).map((p) => p.name);
  expect(names).toEqual(["Kestrel Lane", "Hawthorne Street", "Kiama Beach Unit"]);
  await expect(page.getByTestId("properties-card")).toBeVisible();
  for (const name of names) {
    await expect(page.getByTestId("properties-card")).toContainText(name);
  }

  // Flip Hawthorne Street to Use equity: the walk's figures and the deposit line must match
  // a direct API ask carrying exactly that choice. Nothing here pins cents — the page and
  // the API are compared to each other, as every other figure in this spec is.
  const hawthorne = body.properties!.find((p) => p.name === "Hawthorne Street")!;
  expect("muted" in hawthorne).toBe(false);
  await page
    .getByTestId(`property-entry-${hawthorne.id}`)
    .getByRole("button", { name: "Use equity" })
    .click();
  const picked = await plan(page, {
    annualRatePercent: body.inputs.annualRatePercent,
    termYears: body.inputs.termYears,
    scenarios: [
      {
        name: "Today\u2019s rate",
        annualRatePercent: body.inputs.annualRatePercent,
        termYears: body.inputs.termYears,
        properties: [{ id: hawthorne.id, choice: "equity" as const }],
      },
    ],
    properties: [{ id: hawthorne.id, choice: "equity" as const }],
  });
  expect(picked.status).toBe("ok");
  await expect(heroBorrow(page)).toHaveText(WHOLE.format(picked.hero!.borrowCents / 100));
  await expect(page.getByTestId("deposit-line")).toContainText(
    WHOLE.format(picked.hero!.placeUpToCents / 100),
  );
  // The equity pick's own result line quotes the API's usable equity beside its segment.
  await expect(page.getByTestId(`property-result-${hawthorne.id}`)).toContainText("Usable equity");
  const shared = body.properties!.find((p) => p.id === hawthorne.id)!;
  await expect(page.getByTestId(`property-result-${hawthorne.id}`)).toContainText(
    WHOLE.format((shared as { equityCents?: number }).equityCents! / 100),
  );
});

// ———— Saved plans (story HB-9 entry 7) ————
// Save puts the live plan on the shared list with the headline the API computed at save time;
// reopen replays it and shows the saved triple beside today's recalculation. Plans cannot be
// deleted by design, so every assertion is count-relative and names are unique per run. The
// baseline count is taken only once the page's first list response has landed, so a slow
// first fetch cannot read as a missing row.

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
async function savePlanThroughUi(page: Page, name: string): Promise<void> {
  const saved = page.waitForResponse(
    (r) => r.url().includes("/api/planning/home-plans") && r.request().method() === "POST",
  );
  await page.getByTestId("plan-name-input").fill(name);
  await page.getByTestId("save-plan").click();
  await saved;
}

test("saving the live plan appends a row carrying the API's headline figures", async ({ page }) => {
  await signInWithPassword(page, loadAccount());
  await page.goto("/planning/home-buying");
  await expect(heroBorrow(page)).toBeVisible();
  // The card's list fetch resolves into one of two renderings, so this UI read cannot race
  // the response event (finding 3): either the empty copy or a row means the fetch completed.
  await expect(
    page.getByTestId("saved-plans-empty").or(page.locator("[data-testid^='saved-plan-']")).first(),
  ).toBeVisible();
  // The count itself comes from the API, which always reads the committed rows.
  const before = (await savedPlans(page)).length;

  // What the page saves is what the page asks: the seeded card drives the top level, so the
  // saved headline must equal this exact ask. Nothing here pins cents.
  const opening = await plan(page);
  const live = await plan(page, {
    annualRatePercent: opening.inputs.annualRatePercent,
    termYears: opening.inputs.termYears,
    scenarios: [
      {
        name: "Today\u2019s rate",
        annualRatePercent: opening.inputs.annualRatePercent,
        termYears: opening.inputs.termYears,
      },
    ],
    properties: [],
  });

  const name = `E2E save ${Date.now().toString(36)}`;
  await savePlanThroughUi(page, name);

  const rows = await savedPlans(page);
  expect(rows.length).toBe(before + 1);
  const mine = rows.find((r) => r.name === name);
  expect(mine).toBeDefined();
  expect(rows[0]!.id).toBe(mine!.id); // newest first
  expect(mine!.headline.borrowCents).toBe(live.hero!.borrowCents);
  expect(mine!.annualRatePercent).toBe(opening.inputs.annualRatePercent);

  const row = page.getByTestId(`saved-plan-${mine!.id}`);
  await expect(row).toBeVisible();
  await expect(row).toContainText(name);
  await expect(row).toContainText(
    `borrow ~${WHOLE.format(mine!.headline.borrowCents / 100)} at ${mine!.annualRatePercent}%`,
  );
});

test("reopening a saved plan shows its headline beside today's recalculation", async ({ page }) => {
  await signInWithPassword(page, loadAccount());
  await page.goto("/planning/home-buying");
  await expect(heroBorrow(page)).toBeVisible();

  const name = `E2E reopen ${Date.now().toString(36)}`;
  await savePlanThroughUi(page, name);
  const rows = await savedPlans(page);
  const mine = rows.find((r) => r.name === name);
  expect(mine).toBeDefined();

  // Reopen: the stored body rides the compute again — data unchanged, so today's hero equals
  // the saved headline, cent for cent, and the side-by-side tiles quote both.
  await page.getByTestId(`open-plan-${mine!.id}`).click();
  const compare = page.getByTestId("compare-borrow");
  await expect(compare).toContainText("Saved");
  await expect(compare).toContainText(WHOLE.format(mine!.headline.borrowCents / 100));
  await expect(compare).toContainText("Today");
  await expect(heroBorrow(page)).toHaveText(WHOLE.format(mine!.headline.borrowCents / 100));
  await expect(page.getByTestId("compare-repayment")).toBeVisible();
  await expect(page.getByTestId("compare-left")).toBeVisible();
  // Everything the plan stored is still shared — no drop message.
  await expect(page.getByTestId("dropped-inputs-warning")).toHaveCount(0);

  await page.getByTestId("close-comparison").click();
  await expect(page.getByTestId("compare-borrow")).toHaveCount(0);
});
