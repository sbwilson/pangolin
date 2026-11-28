// The rate-change proposal journey end to end against the stack's replay mock-llm (`llm`
// compose profile): a hand-added home loan gets one unreadable statement line, the `row_interpret`
// purpose replays a fixture that reads it as a rate change, and the person confirms it from
// `/review`. The confirm records a rate on the loan — no transaction, no money moved — and the
// Loan detail says a rate change waits in Needs review until it happens (story 14.6).
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { loadAccount, signInWithPassword } from "./helpers/account.ts";
import { expect, test } from "./helpers/csp.ts";

// The mock-llm container mounts this directory read-only and re-reads the fixture per request,
// so a file written here between the tests' setup and the interpret click is the one it replays.
const fixtureDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "tools",
  "mock-llm",
  "fixtures",
  "openai",
);
// The server (not this host) calls the mock: in CI it is a compose DNS name.
const llmBase = process.env.E2E_LLM_BASE_URL ?? "http://127.0.0.1:4111";

// One fixture per run, named after the model the provider row carries (same idiom as
// categorise.spec.ts).
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const model = `mock-live-${runId}`;
const fixturePath = join(fixtureDir, `${model}.json`);

/** The provider row this run creates, kept for the teardown; undefined until setup gets there. */
let createdProviderId: string | undefined;

/**
 * Write the replay fixture: one OpenAI chat completion reading the batch's only row (index 0)
 * as a rate change to 5.99% from 1 Nov 2026 at 0.92. The row's id is unknown before the
 * import, so the answer matches by index — the use case's own fallback.
 */
function writeFixture(): void {
  const content = JSON.stringify({
    proposals: [
      {
        index: 0,
        kind: "rate_change",
        ratePercent: "5.99",
        effectiveFrom: "2026-11-01",
        confidence: 0.92,
        explanation: "The line announces a new variable rate.",
      },
    ],
  });
  const completion = {
    id: `chatcmpl-${model}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content, refusal: null },
        logprobs: null,
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 400, completion_tokens: 40, total_tokens: 440 },
  };
  const fixture = {
    status: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(completion),
  };
  writeFileSync(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`);
}

/** The hand-added home loan (story 14.5's route): $400,000.00 @ 6%, 20 years, monthly. */
async function createLoan(page: Page, name: string): Promise<string> {
  const res = await page.evaluate(async (loanName) => {
    const me = (await (await fetch("/api/identity/me")).json()) as { personId: string };
    const r = await fetch("/api/loans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: loanName,
        lender: "Mock Bank",
        loanType: "principal_and_interest",
        rate: "6",
        termMonths: 240,
        startOn: "2026-01-15",
        borrowedCents: 40_000_000,
        repaymentCents: 286_575,
        repaymentCadence: "monthly",
        owners: [{ personId: me.personId, shareBp: 10000 }],
      }),
    });
    return { status: r.status, id: ((await r.json()) as { account: { id: string } }).account.id };
  }, name);
  expect(res.status).toBe(201);
  return res.id;
}

async function setupProvider(page: Page): Promise<void> {
  const created = await page.evaluate(
    async ([baseUrl, m]) => {
      const res = await fetch("/api/llm/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: `Mock row interpret ${m}`,
          kind: "openai",
          baseUrl,
          model: m,
          apiKey: "mock-key",
          // CI reaches mock-llm as `http://mock-llm:4111`, which is not a LAN host, so the
          // row_interpret gate (set-aside.ts AD-6) needs the cloud_rows opt-in just as
          // pdf-import.spec passes cloud_pdf. The host flow (127.0.0.1) ignores it.
          cloudRows: true,
        }),
      });
      return { status: res.status, id: ((await res.json()) as { id: string }).id };
    },
    [llmBase, model],
  );
  expect(created.status).toBe(201);
  // Capture the id as soon as the row exists: if the assign below fails, the teardown still
  // gets its chance to delete the row.
  createdProviderId = created.id;
  const assigned = await page.evaluate(
    async ([providerId]) =>
      (
        await fetch("/api/llm/purposes/row_interpret", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ providerId }),
        })
      ).status,
    [created.id],
  );
  expect(assigned).toBe(200);
}

async function reviewCount(page: Page): Promise<number> {
  return await page.evaluate(async () => {
    const c = (await (await fetch("/api/review/count")).json()) as { open: number };
    return c.open;
  });
}

/** Import one unreadable line through the popover, exactly as a person would. */
async function importRateLine(page: Page, accountName: string): Promise<void> {
  const csv = [
    "Date,Amount,Description,Balance",
    // An impossible calendar day: the parser sets the row aside for interpretation.
    "31/09/2026,-36.00,VARIABLE RATE CHANGE 5.99% EFF 01/11,964.00",
    "",
  ].join("\n");
  await page.goto("/transactions");
  await page.getByRole("button", { name: "Import" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Import a bank file" });
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("import-file").setInputFiles({
    name: `rate-change-${runId}.csv`,
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await dialog.getByLabel("Which account is this for?").selectOption({ label: accountName });
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog.getByTestId("import-status")).toContainText("1 set aside");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

test.afterAll(async ({ browser }) => {
  // The fixture lives in the repository tree only for the duration of the run.
  rmSync(fixturePath, { force: true });
  if (createdProviderId === undefined) return;
  const providerId = createdProviderId;
  // The run leaves no provider row and no `row_interpret` assignment behind: sign in fresh
  // (the test's context is long closed), unassign through the documented path, delete the row.
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await signInWithPassword(page, loadAccount());
    const unassigned = await page.evaluate(
      async () =>
        (
          await fetch("/api/llm/purposes/row_interpret", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ providerId: null }),
          })
        ).status,
    );
    const deleted = await page.evaluate(
      async ([id]) => (await fetch(`/api/llm/providers/${id}`, { method: "DELETE" })).status,
      [providerId],
    );
    // Assert only after both writes ran: a failed unassign must not skip the delete, whose
    // cascade would still have cleared the assignment.
    expect(unassigned).toBe(200);
    expect(deleted).toBe(200);
  } finally {
    await context.close();
  }
});

test("confirms an AI rate-change proposal from Needs review without moving money", async ({
  page,
}) => {
  await signInWithPassword(page, loadAccount());
  const openBefore = await reviewCount(page);

  const name = `Rate e2e ${runId}`;
  const accountId = await createLoan(page, name);
  writeFixture();
  await setupProvider(page);
  await importRateLine(page, name);
  expect(await reviewCount(page)).toBe(openBefore + 1);

  // The proposal: the replayed answer reads the line as a rate change, and the Loan detail
  // says so waits in Needs review.
  const card = page.locator('[data-kind="import.set_aside"]').filter({ hasText: name }).first();
  await page.goto("/review");
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Ask Pangolin to read these" }).click();
  await expect(card.getByText("AI proposal:")).toBeVisible();
  await expect(card.getByText(/rate change to 5\.99% from 1 Nov 2026/)).toBeVisible();
  // The Edit prefill is transaction-only: a rate change offers Confirm, nothing else.
  await expect(card.getByRole("button", { name: "Edit" })).toHaveCount(0);

  await page.goto(`/accounts/${accountId}`);
  await expect(page.getByText("A rate change from AI waits in Needs review.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open in Needs review" })).toBeVisible();

  // Confirming records the rate and resolves the item.
  await page.goto("/review");
  await card.getByRole("button", { name: "Confirm" }).click();
  await expect(
    page.locator('[data-kind="import.set_aside"]').filter({ hasText: name }),
  ).toHaveCount(0);
  expect(await reviewCount(page)).toBe(openBefore);

  // The ledger saw nothing: the confirm moved no money (its own audit row, no transaction).
  const ledgerRows = await page.evaluate(
    async (id: string) =>
      (
        (await (
          await fetch(`/api/ledger/transactions?account=${encodeURIComponent(id)}`)
        ).json()) as { transactions: unknown[] }
      ).transactions,
    accountId,
  );
  expect(ledgerRows).toHaveLength(0);

  // The Loan detail now answers the new rate, and the pending line is gone.
  await page.goto(`/accounts/${accountId}`);
  await expect(page.getByText("5.99% nominal")).toBeVisible();
  await expect(page.getByText(/waits in Needs review\./)).toHaveCount(0);
});
