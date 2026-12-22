import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import type { Browser, Page } from "@playwright/test";
import {
  firstSessionFile,
  loadAccount,
  alexSession as sharedAlexSession,
  signInWithPassword,
} from "./helpers/account.ts";
import { expect, test, watchCsp } from "./helpers/csp.ts";

const statementFixtures = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "packages",
  "importers",
  "fixtures",
);
// Same mock the pdf-import and categorise specs use; the provider row is created here only if
// the household has none (running this spec alone), and pointing at a dead mock is fine: the
// card audits a stored row, it never calls it.
const llmBase = process.env.E2E_LLM_BASE_URL ?? "http://127.0.0.1:4111";

let signedIn: Promise<string | undefined> | undefined;

/**
 * The signed-in storage state for the audits, or `undefined` when the server answers the
 * auth-gated API to an anonymous request — demo mode, where a bare context is the right
 * state. Once a session is needed, the shared `alexSession` handles it: it validates the
 * stored session before trusting it and re-signs in when the probe fails.
 */
function alexSession(browser: Browser): Promise<string | undefined> {
  signedIn ??= (async () => {
    if (!existsSync(firstSessionFile)) {
      try {
        const context = await browser.newContext();
        try {
          const page = await context.newPage();
          const res = await page.request.get("/api/accounts");
          if (res.status() === 200) {
            return undefined;
          }
        } finally {
          await context.close();
        }
      } catch {
        // continue to the shared sign-in
      }
    }
    return sharedAlexSession(browser);
  })();
  return signedIn;
}

const MODES = ["light", "dark"] as const;
type ColorMode = (typeof MODES)[number];

let providerArranged: Promise<string> | undefined;

/**
 * The settings card audit needs at least one provider row. Arrange it through the API with a
 * fresh sign-in (provider writes sit behind requireRecentAuth, and the shared session file may
 * predate its window). Creates only when the household has none, and returns the name of the
 * row to assert — normally the pdf-import spec's mock, which runs earlier in the suite.
 */
function ensureLlmProvider(browser: Browser): Promise<string> {
  providerArranged ??= (async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await signInWithPassword(page, loadAccount());
      const existing = await page.evaluate(async () => {
        const res = await fetch("/api/llm/settings");
        return (await res.json()) as { providers: { name: string }[] };
      });
      const first = existing.providers[0];
      if (first !== undefined) {
        return first.name;
      }
      const created = await page.evaluate(async (baseUrl) => {
        const res = await fetch("/api/llm/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "Axe mock",
            kind: "openai",
            baseUrl,
            model: "mock-ok",
            apiKey: "axe-key",
          }),
        });
        return { status: res.status, name: ((await res.json()) as { name: string }).name };
      }, llmBase);
      expect(created.status).toBe(201);
      return created.name;
    } finally {
      await context.close();
    }
  })();
  return providerArranged;
}

const THEMES = [
  "clay-linen",
  "harbour-morning",
  "fern-gully",
  "galah-party",
  "gelato-bar",
  "black-opal",
] as const;

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] as const;

async function setMode(page: Page, mode: ColorMode, theme?: string): Promise<void> {
  await page.emulateMedia({ colorScheme: mode });
  await page.evaluate(
    ({ m, t }) => {
      try {
        localStorage.setItem("pangolin_mode", m);
        if (t) localStorage.setItem("pangolin_theme", t);
      } catch {}
      if (t) document.documentElement.setAttribute("data-theme", t);
      document.documentElement.setAttribute("data-mode", m);
      document.documentElement.setAttribute("data-resolved-mode", m);
    },
    { m: mode, t: theme },
  );
  await page.waitForTimeout(50);
}

async function auditPage(page: Page) {
  const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  return results.violations;
}

test.describe("WCAG 2.2 AA accessibility audit", () => {
  for (const mode of MODES) {
    test(`/sign-in in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const context = await browser.newContext({ colorScheme: mode });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        await page.route("**/api/identity/me", (route) =>
          route.fulfill({
            status: 401,
            contentType: "application/json",
            body: JSON.stringify({ message: "Unauthorized" }),
          }),
        );
        await page.goto("/sign-in");
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();

        await setMode(page, mode);

        const initialViolations = await auditPage(page);
        expect(
          initialViolations,
          `Violations on /sign-in passkey view (${mode}): ${JSON.stringify(initialViolations, null, 2)}`,
        ).toEqual([]);

        // Audit password view with email/password/submit inputs
        await page.getByRole("button", { name: "Use password instead" }).click();
        await expect(
          page.getByRole("heading", { name: "Sign in with your password" }),
        ).toBeVisible();

        const passwordViolations = await auditPage(page);
        expect(
          passwordViolations,
          `Violations on /sign-in password view (${mode}): ${JSON.stringify(passwordViolations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });

    test(`/transactions in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        await page.goto("/transactions");
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByRole("heading", { name: "Transactions" })).toBeVisible();

        await setMode(page, mode);

        const violations = await auditPage(page);
        expect(
          violations,
          `Violations on /transactions (${mode}): ${JSON.stringify(violations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });

    test(`/cash-flow in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        await page.goto("/cash-flow?from=2026-04-01&to=2026-06-30");
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByRole("heading", { level: 2, name: "Cash flow" })).toBeVisible();
        await expect(page.getByText("Money in")).toBeVisible();
        await expect(page.getByText("Savings rate")).toBeVisible();
        // The home buying glimpse (ticket 11): its figures ride the latest saved plan, and
        // the "Estimates" tail stands up with the second column — the default 1280 px
        // viewport is on `lg`. Wait both in before the audit reads the page.
        await expect(page.getByTestId("glimpse-borrow")).toBeVisible();
        await expect(
          page
            .getByTestId("glimpse-subline")
            .getByText("Estimates, not a lender\u2019s offer (sadly).", { exact: true }),
        ).toBeVisible();
        // Audit the range control with Custom's From and To open too.
        await page.getByRole("button", { name: "Custom" }).click();
        await expect(page.getByLabel("From")).toBeVisible();

        await setMode(page, mode);

        const violations = await auditPage(page);
        expect(
          violations,
          `Violations on /cash-flow (${mode}): ${JSON.stringify(violations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });

    test(`/planning/home-buying in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        await page.goto("/planning/home-buying");
        await page.waitForLoadState("domcontentloaded");
        await expect(
          page.getByRole("heading", { name: "How much can we borrow?", exact: true }),
        ).toBeVisible();
        // The five settle waits of the 320 px row below: the hero fetches on mount, the
        // scenario/stress/properties cards ride the second debounced ask, and the saved-plans
        // list fetches on mount — audit what the shopper actually reads.
        await expect(page.getByTestId("hero-borrow")).toBeVisible();
        await expect(page.getByTestId("scenarios-card")).toBeVisible();
        await expect(page.getByTestId("stress-card")).toBeVisible();
        await expect(page.getByTestId("properties-card")).toBeVisible();
        await expect(page.getByTestId("saved-plans-card")).toBeVisible();
        // The h1 disclaimer — exact-match unique beside the lender card's longer caption.
        await expect(
          page.getByText("Estimates, not a lender\u2019s offer (sadly).", { exact: true }),
        ).toBeVisible();

        await setMode(page, mode);

        const violations = await auditPage(page);
        expect(
          violations,
          `Violations on /planning/home-buying (${mode}): ${JSON.stringify(violations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });

    test(`/spending in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        await page.goto("/spending?from=2026-04-01&to=2026-06-30");
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByRole("heading", { level: 2, name: "Spending" })).toBeVisible();
        await expect(page.getByTestId("share-line")).toBeVisible();
        await expect(page.getByTestId("bar-lists-card")).toBeVisible();
        await expect(page.getByTestId("spending-category-bars-card")).toBeVisible();
        await expect(page.getByTestId("biggest-little-leaks-card")).toBeVisible();

        await setMode(page, mode);

        const initialViolations = await auditPage(page);
        expect(
          initialViolations,
          `Violations on /spending (${mode}): ${JSON.stringify(initialViolations, null, 2)}`,
        ).toEqual([]);

        // Audit the range control with Custom's From and To open too.
        await page.getByRole("button", { name: "Custom" }).click();
        await expect(page.getByLabel("From")).toBeVisible();

        const customViolations = await auditPage(page);
        expect(
          customViolations,
          `Violations on /spending with Custom range open (${mode}): ${JSON.stringify(customViolations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });

    test(`/net-worth in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        await page.goto("/net-worth");
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByRole("heading", { name: "Net worth", exact: true })).toBeVisible();
        await expect(page.getByTestId("net-worth-kpis")).toBeVisible();
        await expect(page.getByTestId("trend-card")).toBeVisible();
        await expect(page.getByTestId("assets-card")).toBeVisible();
        await expect(page.getByTestId("liabilities-card")).toBeVisible();

        await setMode(page, mode);

        // Audit default trend chart view
        const chartViolations = await auditPage(page);
        expect(
          chartViolations,
          `Violations on /net-worth chart view (${mode}): ${JSON.stringify(chartViolations, null, 2)}`,
        ).toEqual([]);

        // Audit table view via "View as table" toggle
        await page.getByRole("button", { name: "View as table" }).click();
        await expect(page.getByTestId("net-worth-table")).toBeVisible();

        const tableViolations = await auditPage(page);
        expect(
          tableViolations,
          `Violations on /net-worth table view (${mode}): ${JSON.stringify(tableViolations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });

    test(`/planning/forecast in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        await page.goto("/planning/forecast");
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByRole("heading", { name: "Forecast", exact: true })).toBeVisible();
        // Seeded state: at least one low-balance warning row (the forecast journey restores the
        // world before this spec runs) and the projection chart.
        await expect(page.getByTestId("forecast-warning").first()).toBeVisible();
        await expect(page.getByTestId("forecast-chart")).toBeVisible();

        await setMode(page, mode);

        const chartViolations = await auditPage(page);
        expect(
          chartViolations,
          `Violations on /planning/forecast chart view (${mode}): ${JSON.stringify(chartViolations, null, 2)}`,
        ).toEqual([]);

        // Audit table view via the "View as table" toggle
        await page.getByRole("button", { name: "View as table" }).click();
        await expect(page.getByTestId("forecast-cashflow-table")).toBeVisible();

        const tableViolations = await auditPage(page);
        expect(
          tableViolations,
          `Violations on /planning/forecast table view (${mode}): ${JSON.stringify(tableViolations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });

    test(`/planning/forecast?mode=networth in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        await page.goto("/planning/forecast?mode=networth");
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByRole("heading", { name: "Forecast", exact: true })).toBeVisible();
        await expect(page.getByTestId("forecast-networth-headline")).toBeVisible();
        await expect(page.getByTestId("assumption-chips")).toBeVisible();

        await setMode(page, mode);

        const chartViolations = await auditPage(page);
        expect(
          chartViolations,
          `Violations on /planning/forecast?mode=networth chart view (${mode}): ${JSON.stringify(chartViolations, null, 2)}`,
        ).toEqual([]);

        // Audit table view via the "View as table" toggle
        await page.getByRole("button", { name: "View as table" }).click();
        await expect(page.getByTestId("forecast-networth-table")).toBeVisible();

        const tableViolations = await auditPage(page);
        expect(
          tableViolations,
          `Violations on /planning/forecast?mode=networth table view (${mode}): ${JSON.stringify(tableViolations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });

    test(`/review in ${mode} mode passes WCAG 2.2 AA audit`, async ({ browser, cspViolations }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        await page.goto("/review");
        await page.waitForLoadState("domcontentloaded");
        await expect(
          page.getByRole("heading", { level: 2, name: /Needs review|needs? you/ }),
        ).toBeVisible();

        await setMode(page, mode);

        const violations = await auditPage(page);
        expect(
          violations,
          `Violations on /review (${mode}): ${JSON.stringify(violations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });

    test(`/planning/budgets in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        await page.goto("/planning/budgets");
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByRole("heading", { level: 1, name: "Budgets" })).toBeVisible();

        await setMode(page, mode);

        const violations = await auditPage(page);
        expect(
          violations,
          `Violations on /planning/budgets (${mode}): ${JSON.stringify(violations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });

    test(`/planning/goals in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        await page.goto("/planning/goals");
        await page.waitForLoadState("domcontentloaded");
        await expect(
          page.getByRole("heading", { level: 1, name: "Goals & Savings" }),
        ).toBeVisible();

        await setMode(page, mode);

        const violations = await auditPage(page);
        expect(
          violations,
          `Violations on /planning/goals (${mode}): ${JSON.stringify(violations, null, 2)}`,
        ).toEqual([]);

        // Audit the Cover an expense modal sheet when open
        const coverButton = page.getByRole("button", { name: "Cover an expense" }).first();
        if (await coverButton.isVisible()) {
          await coverButton.click();
          await expect(page.getByRole("dialog")).toBeVisible();
          const modalViolations = await auditPage(page);
          expect(
            modalViolations,
            `Violations on Cover an expense modal (${mode}): ${JSON.stringify(modalViolations, null, 2)}`,
          ).toEqual([]);
          await page.getByRole("button", { name: "Close", exact: true }).click();
        }
      } finally {
        await context.close();
      }
    });

    test(`the open Import popover in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        await page.goto("/transactions");
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByRole("heading", { name: "Transactions" })).toBeVisible();

        await setMode(page, mode);
        await page.getByRole("button", { name: "Import" }).first().click();
        const dialog = page.getByRole("dialog", { name: "Import a bank file" });
        await expect(dialog).toBeVisible();

        const violations = await auditPage(page);
        expect(
          violations,
          `Violations on the Import popover (${mode}): ${JSON.stringify(violations, null, 2)}`,
        ).toEqual([]);

        // With a PDF statement chosen: the card now shows the file name and the account
        // select, which the empty-popover audit above never shows together. (The component
        // clears the input's value after reading it, so the name in the card is the signal.)
        await dialog
          .getByTestId("import-file")
          .setInputFiles(join(statementFixtures, "statement-ok.pdf"));
        await expect(dialog.getByText("statement-ok.pdf")).toBeVisible();

        const filledViolations = await auditPage(page);
        expect(
          filledViolations,
          `Violations on the Import popover with a PDF chosen (${mode}): ${JSON.stringify(filledViolations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });

    test(`/settings#llm-providers in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      // The settings card must show a provider row, so the store has at least one: arrange
      // that through the API first (idempotent — an existing provider is left alone).
      const providerName = await ensureLlmProvider(browser);
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        await page.goto("/settings#llm-providers");
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();

        await setMode(page, mode);

        const card = page.locator("#llm-providers");
        await expect(card).toBeVisible();
        // A provider row renders with its kind, model and purpose selects.
        await expect(card.getByText(providerName, { exact: true }).first()).toBeVisible();

        const rowViolations = await auditPage(page);
        expect(
          rowViolations,
          `Violations on /settings#llm-providers (${mode}): ${JSON.stringify(rowViolations, null, 2)}`,
        ).toEqual([]);

        // The add-provider form, open: every field labelled and the submit reachable.
        await card.getByRole("button", { name: "Add provider" }).click();
        await expect(page.getByLabel("Base URL")).toBeVisible();

        const formViolations = await auditPage(page);
        expect(
          formViolations,
          `Violations on /settings#llm-providers add form (${mode}): ${JSON.stringify(formViolations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });

    test(`/accounts in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        await page.goto("/accounts");
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByRole("heading", { name: "Accounts" })).toBeVisible();

        await setMode(page, mode);

        const violations = await auditPage(page);
        expect(
          violations,
          `Violations on /accounts (${mode}): ${JSON.stringify(violations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });

    test(`/accounts/:id in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        const res = await page.request.get("/api/accounts");
        expect(res.status()).toBe(200);
        const data = (await res.json()) as { accounts: { id: string }[] };
        const account = data.accounts[0];
        if (!account) throw new Error("Expected at least one account");
        const accountId = account.id;

        await page.goto(`/accounts/${accountId}`);
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByRole("heading", { name: "Transactions" })).toBeVisible();

        await setMode(page, mode);

        const violations = await auditPage(page);
        expect(
          violations,
          `Violations on /accounts/:id (${mode}): ${JSON.stringify(violations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });

    // Ticket 12: Loan detail joins the audit. The loan is the first `home_loan` whose schedule
    // the projection can walk (the pick accounts.spec.ts uses), never a hardcoded name.
    test(`/accounts/:id (loan) in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        const res = await page.request.get("/api/accounts");
        expect(res.status()).toBe(200);
        const accounts = ((await res.json()) as { accounts: { id: string; type: string }[] })
          .accounts;
        let loanId: string | undefined;
        for (const candidate of accounts.filter((a) => a.type === "home_loan")) {
          const schedule = await page.request.get(`/api/accounts/${candidate.id}/loan-schedule`);
          if (((await schedule.json()) as { schedule: unknown }).schedule !== null) {
            loanId = candidate.id;
            break;
          }
        }
        if (loanId === undefined) throw new Error("Expected a loan with terms and a schedule");

        await page.goto(`/accounts/${loanId}`);
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByTestId("loan-balance-card")).toBeVisible();

        await setMode(page, mode);

        const violations = await auditPage(page);
        expect(
          violations,
          `Violations on Loan detail (${mode}): ${JSON.stringify(violations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });

    // Story 14.9: Property detail, opened through the property list rather than data.accounts.
    test(`/accounts/:id (property) in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        const res = await page.request.get("/api/properties");
        expect(res.status()).toBe(200);
        const cards = (
          (await res.json()) as {
            cards: { property: { valueAccountId: string } }[];
          }
        ).cards;
        expect(cards.length).toBeGreaterThan(0);

        await page.goto(`/accounts/${cards[0]!.property.valueAccountId}`);
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByTestId("property-detail")).toBeVisible();

        await setMode(page, mode);

        const violations = await auditPage(page);
        expect(
          violations,
          `Violations on Property detail (${mode}): ${JSON.stringify(violations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });

    test(`/settings in ${mode} mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: mode,
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m }: { m: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
            } catch {}
          },
          { m: mode },
        );
        const page = await context.newPage();
        await page.goto("/settings");
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();

        await setMode(page, mode);

        const violations = await auditPage(page);
        expect(
          violations,
          `Violations on /settings (${mode}): ${JSON.stringify(violations, null, 2)}`,
        ).toEqual([]);

        // Audit open "Leave household" confirmation dialog
        const accountsCard = page.locator("#accounts");
        const leaveBtn = accountsCard.getByRole("button", { name: "Leave household" });
        await leaveBtn.scrollIntoViewIfNeeded();
        if (await leaveBtn.isEnabled()) {
          await leaveBtn.click();
          const dialog = page.getByRole("dialog", { name: "Leave household" });
          await expect(dialog).toBeVisible();

          const modalViolations = await auditPage(page);
          expect(
            modalViolations,
            `Violations on /settings Leave household modal (${mode}): ${JSON.stringify(modalViolations, null, 2)}`,
          ).toEqual([]);

          await dialog.getByRole("button", { name: "Cancel" }).click();
          await expect(dialog).toBeHidden();
        }
      } finally {
        await context.close();
      }
    });
  }
});

test.describe("WCAG 2.2 AA dark mode theme contrast audit", () => {
  for (const theme of THEMES) {
    test(`theme ${theme} in dark mode passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        colorScheme: "dark",
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        await context.addInitScript(
          ({ m, t }: { m: string; t: string }) => {
            try {
              localStorage.setItem("pangolin_mode", m);
              localStorage.setItem("pangolin_theme", t);
            } catch {}
            document.documentElement.setAttribute("data-theme", t);
            document.documentElement.setAttribute("data-mode", m);
            document.documentElement.setAttribute("data-resolved-mode", m);
          },
          { m: "dark", t: theme },
        );
        const page = await context.newPage();
        await page.route("**/api/identity/preferences", (route) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ theme, mode: "dark" }),
          }),
        );
        await page.goto("/settings");
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();

        await setMode(page, "dark", theme);

        const violations = await auditPage(page);
        expect(
          violations,
          `Violations on /settings in dark mode with theme ${theme}: ${JSON.stringify(violations, null, 2)}`,
        ).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
});

test.describe("WCAG 1.4.10 320 px reflow audit", () => {
  const routes = [
    {
      path: "/cash-flow?from=2026-04-01&to=2026-06-30",
      name: "Cash flow",
      testId: "cash-flow-tiles",
    },
    { path: "/spending?from=2026-04-01&to=2026-06-30", name: "Spending", testId: "bar-lists-card" },
    { path: "/net-worth", name: "Net worth", testId: "net-worth-kpis" },
    { path: "/planning/budgets", name: "Budgets", testId: "budget-summary-line" },
    { path: "/planning/goals", name: "Goals & Savings", testId: "goals-scope-filters" },
    {
      path: "/planning/home-buying",
      name: "How much can we borrow?",
      testId: "hero-card",
    },
    { path: "/planning/forecast", name: "Forecast", testId: "forecast-warning" },
    { path: "/planning/forecast?mode=networth", name: "Forecast", testId: "assumption-chips" },
  ] as const;

  for (const { path, name, testId } of routes) {
    test(`${path} at 320 px width reflows with zero horizontal scroll and passes WCAG 2.2 AA audit`, async ({
      browser,
      cspViolations,
    }) => {
      const storageState = await alexSession(browser);
      const context = await browser.newContext({
        viewport: { width: 320, height: 800 },
        ...(storageState ? { storageState } : {}),
      });
      try {
        await watchCsp(context, cspViolations);
        const page = await context.newPage();
        await page.goto(path);
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
        // first() only for forecast-warning: /planning/forecast renders several warning rows;
        // the other routes keep the strict one-match check.
        const row = page.getByTestId(testId);
        await expect(testId === "forecast-warning" ? row.first() : row).toBeVisible();
        // The home-buying hero fetches on mount, so `hero-card` is up before its figures are:
        // wait for the settled borrow number, then audit what the shopper actually reads.
        if (path === "/planning/home-buying") {
          await expect(page.getByTestId("hero-borrow")).toBeVisible();
          // The scenario cards arrive later than the hero: they seed off the first plan and
          // render with the second debounced ask. Wait them in so the overflow read below and
          // the axe audit both see them.
          await expect(page.getByTestId("scenarios-card")).toBeVisible();
          // The stress card ships with the scenario rows (story HB-6): same second ask,
          // waited in for the same reason.
          await expect(page.getByTestId("stress-card")).toBeVisible();
          // And the owned-properties card (story HB-7) answers the same ask: wait its
          // segments and dl rows into the overflow read and the axe audit below.
          await expect(page.getByTestId("properties-card")).toBeVisible();
          // And the saved-plans card (story HB-9) fetches its list on mount: wait it in so
          // the 320 px reflow read and the axe audit see the name field, the button and the
          // rows or the empty copy the household actually has.
          await expect(page.getByTestId("saved-plans-card")).toBeVisible();
        }

        const overflow = await page.evaluate(() => ({
          scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
          clientWidth: document.documentElement.clientWidth,
        }));
        expect(
          overflow.scrollWidth,
          `Horizontal scroll overflow on ${path} at 320 px (scrollWidth: ${overflow.scrollWidth}, clientWidth: ${overflow.clientWidth})`,
        ).toBeLessThanOrEqual(overflow.clientWidth);

        const violations = await auditPage(page);
        expect(
          violations,
          `Violations on ${path} at 320 px reflow: ${JSON.stringify(violations, null, 2)}`,
        ).toEqual([]);

        if (path === "/net-worth") {
          await page.getByRole("button", { name: "View as table" }).click();
          await expect(page.getByTestId("net-worth-table")).toBeVisible();

          const tableOverflow = await page.evaluate(() => ({
            scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
            clientWidth: document.documentElement.clientWidth,
          }));
          expect(
            tableOverflow.scrollWidth,
            `Horizontal scroll overflow on /net-worth table view at 320 px (scrollWidth: ${tableOverflow.scrollWidth}, clientWidth: ${tableOverflow.clientWidth})`,
          ).toBeLessThanOrEqual(tableOverflow.clientWidth);

          const tableViolations = await auditPage(page);
          expect(
            tableViolations,
            `Violations on /net-worth table view at 320 px reflow: ${JSON.stringify(tableViolations, null, 2)}`,
          ).toEqual([]);
        }
      } finally {
        await context.close();
      }
    });
  }

  // Story 14.9: Property detail is dynamic, so its id comes from the API, not the table.
  test(`/accounts/:id (property) at 320 px width reflows with zero horizontal scroll and passes WCAG 2.2 AA audit`, async ({
    browser,
    cspViolations,
  }) => {
    const storageState = await alexSession(browser);
    const context = await browser.newContext({
      viewport: { width: 320, height: 800 },
      ...(storageState ? { storageState } : {}),
    });
    try {
      await watchCsp(context, cspViolations);
      const page = await context.newPage();
      const res = await page.request.get("/api/properties");
      expect(res.status()).toBe(200);
      const cards = (
        (await res.json()) as {
          cards: { property: { valueAccountId: string } }[];
        }
      ).cards;
      expect(cards.length).toBeGreaterThan(0);
      await page.goto(`/accounts/${cards[0]!.property.valueAccountId}`);
      await page.waitForLoadState("domcontentloaded");
      await expect(page.getByTestId("property-detail")).toBeVisible();

      const overflow = await page.evaluate(() => ({
        scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(
        overflow.scrollWidth,
        `Horizontal scroll overflow on Property detail at 320 px (scrollWidth: ${overflow.scrollWidth}, clientWidth: ${overflow.clientWidth})`,
      ).toBeLessThanOrEqual(overflow.clientWidth);

      const violations = await auditPage(page);
      expect(
        violations,
        `Violations on Property detail at 320 px reflow: ${JSON.stringify(violations, null, 2)}`,
      ).toEqual([]);
    } finally {
      await context.close();
    }
  });

  // Ticket 12: Loan detail is dynamic too — its id comes from the API, the same first
  // `home_loan` with a walkable schedule the AA audit picks.
  test(`/accounts/:id (loan) at 320 px width reflows with zero horizontal scroll and passes WCAG 2.2 AA audit`, async ({
    browser,
    cspViolations,
  }) => {
    const storageState = await alexSession(browser);
    const context = await browser.newContext({
      viewport: { width: 320, height: 800 },
      ...(storageState ? { storageState } : {}),
    });
    try {
      await watchCsp(context, cspViolations);
      const page = await context.newPage();
      const res = await page.request.get("/api/accounts");
      expect(res.status()).toBe(200);
      const accounts = ((await res.json()) as { accounts: { id: string; type: string }[] })
        .accounts;
      let loanId: string | undefined;
      for (const candidate of accounts.filter((a) => a.type === "home_loan")) {
        const schedule = await page.request.get(`/api/accounts/${candidate.id}/loan-schedule`);
        if (((await schedule.json()) as { schedule: unknown }).schedule !== null) {
          loanId = candidate.id;
          break;
        }
      }
      if (loanId === undefined) throw new Error("Expected a loan with terms and a schedule");

      await page.goto(`/accounts/${loanId}`);
      await page.waitForLoadState("domcontentloaded");
      await expect(page.getByTestId("loan-balance-card")).toBeVisible();

      const overflow = await page.evaluate(() => ({
        scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(
        overflow.scrollWidth,
        `Horizontal scroll overflow on Loan detail at 320 px (scrollWidth: ${overflow.scrollWidth}, clientWidth: ${overflow.clientWidth})`,
      ).toBeLessThanOrEqual(overflow.clientWidth);

      const violations = await auditPage(page);
      expect(
        violations,
        `Violations on Loan detail at 320 px reflow: ${JSON.stringify(violations, null, 2)}`,
      ).toEqual([]);
    } finally {
      await context.close();
    }
  });
});

test.describe("375 px phone responsive audit", () => {
  test("/cash-flow at 375 px adapts to phone layout with P&L table and zero horizontal scroll", async ({
    browser,
    cspViolations,
  }) => {
    const storageState = await alexSession(browser);
    const context = await browser.newContext({
      viewport: { width: 375, height: 667 },
      ...(storageState ? { storageState } : {}),
    });
    try {
      await watchCsp(context, cspViolations);
      const page = await context.newPage();
      await page.goto("/cash-flow?from=2026-04-01&to=2026-06-30");
      await page.waitForLoadState("domcontentloaded");
      await expect(page.getByRole("heading", { level: 2, name: "Cash flow" })).toBeVisible();

      // Mobile layout adaptation: Sankey canvas is replaced by P&L table
      await expect(page.getByTestId("sankey-card-phone")).toBeVisible();
      await expect(page.getByTestId("pnl-table")).toBeVisible();
      await expect(page.getByTestId("sankey-chart")).toBeHidden();

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(
        overflow.scrollWidth,
        `Horizontal scroll overflow on /cash-flow at 375 px (scrollWidth: ${overflow.scrollWidth}, clientWidth: ${overflow.clientWidth})`,
      ).toBeLessThanOrEqual(overflow.clientWidth);

      const violations = await auditPage(page);
      expect(
        violations,
        `Violations on /cash-flow at 375 px: ${JSON.stringify(violations, null, 2)}`,
      ).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("/spending at 375 px stacks cards vertically with zero horizontal scroll", async ({
    browser,
    cspViolations,
  }) => {
    const storageState = await alexSession(browser);
    const context = await browser.newContext({
      viewport: { width: 375, height: 667 },
      ...(storageState ? { storageState } : {}),
    });
    try {
      await watchCsp(context, cspViolations);
      const page = await context.newPage();
      await page.goto("/spending?from=2026-04-01&to=2026-06-30");
      await page.waitForLoadState("domcontentloaded");
      await expect(page.getByRole("heading", { level: 2, name: "Spending" })).toBeVisible();

      await expect(page.getByTestId("share-line")).toBeVisible();
      await expect(page.getByTestId("bar-lists-card")).toBeVisible();
      await expect(page.getByTestId("spending-category-bars-card")).toBeVisible();
      await expect(page.getByTestId("biggest-little-leaks-card")).toBeVisible();

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(
        overflow.scrollWidth,
        `Horizontal scroll overflow on /spending at 375 px (scrollWidth: ${overflow.scrollWidth}, clientWidth: ${overflow.clientWidth})`,
      ).toBeLessThanOrEqual(overflow.clientWidth);

      const violations = await auditPage(page);
      expect(
        violations,
        `Violations on /spending at 375 px: ${JSON.stringify(violations, null, 2)}`,
      ).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("/net-worth at 375 px stacks account cards and KPIs with zero horizontal scroll", async ({
    browser,
    cspViolations,
  }) => {
    const storageState = await alexSession(browser);
    const context = await browser.newContext({
      viewport: { width: 375, height: 667 },
      ...(storageState ? { storageState } : {}),
    });
    try {
      await watchCsp(context, cspViolations);
      const page = await context.newPage();
      await page.goto("/net-worth");
      await page.waitForLoadState("domcontentloaded");
      await expect(page.getByRole("heading", { name: "Net worth", exact: true })).toBeVisible();

      await expect(page.getByTestId("net-worth-kpis")).toBeVisible();
      await expect(page.getByTestId("trend-card")).toBeVisible();
      await expect(page.getByTestId("assets-card")).toBeVisible();
      await expect(page.getByTestId("liabilities-card")).toBeVisible();

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(
        overflow.scrollWidth,
        `Horizontal scroll overflow on /net-worth at 375 px (scrollWidth: ${overflow.scrollWidth}, clientWidth: ${overflow.clientWidth})`,
      ).toBeLessThanOrEqual(overflow.clientWidth);

      const violations = await auditPage(page);
      expect(
        violations,
        `Violations on /net-worth at 375 px: ${JSON.stringify(violations, null, 2)}`,
      ).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
