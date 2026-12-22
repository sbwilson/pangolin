import { defineConfig, devices } from "@playwright/test";

// Runs against an already running server on a fresh data directory (see compose.yaml); it
// starts no server itself. The auth project registers the household first, from the server's
// setup link; the other specs sign in as the person it saved. With E2E_RESTORED set, only the
// `restored` project runs: against a server restored from a backup of that household (CI).
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";
// Local sandboxes point this at a preinstalled Chromium; CI uses `playwright install`.
const executablePath = process.env.PW_CHROMIUM_PATH;
const restored = (process.env.E2E_RESTORED ?? "") !== "";

const chrome = {
  ...devices["Desktop Chrome"],
  ...(executablePath === undefined ? {} : { launchOptions: { executablePath } }),
};

export default defineConfig({
  testDir: ".",
  forbidOnly: process.env.CI !== undefined,
  // A retry would meet an already-used setup link, so none: the flow runs once per server.
  retries: 0,
  workers: 1,
  reporter: process.env.CI !== undefined ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: restored
    ? [{ name: "restored", testMatch: "restored.spec.ts", use: chrome }]
    : [
        { name: "auth", testMatch: "auth.spec.ts", use: chrome },
        {
          name: "chromium",
          testMatch: "**/*.spec.ts",
          testIgnore: [
            "auth.spec.ts",
            "restored.spec.ts",
            "cash-flow.spec.ts",
            "home-buying.spec.ts",
            "spending.spec.ts",
            "net-worth.spec.ts",
            "spending-insight.spec.ts",
            "budgets-and-bills.spec.ts",
            "goals.spec.ts",
            "accounts.spec.ts",
            "axe.spec.ts",
            "categorise.spec.ts",
            "loan-rate-change-proposal.spec.ts",
            "import.spec.ts",
            "pdf-import.spec.ts",
            "forecast.spec.ts",
            "loans-property-journey.spec.ts",
            "home-buying-journey.spec.ts",
          ],
          dependencies: ["auth"],
          use: chrome,
        },
        // Reports read the ledger that ledger.spec seeds (once, into an empty ledger), so they run
        // after chromium has completed and seeded the ledger, and before import.spec mutates it.
        // home-buying.spec belongs here for the same reason: its hero reads the seeded shared
        // world (shared pay, deposit goal, shared property), so an empty database answers "empty".
        {
          name: "reports",
          testMatch: [
            "cash-flow.spec.ts",
            "spending.spec.ts",
            "net-worth.spec.ts",
            "spending-insight.spec.ts",
            "budgets-and-bills.spec.ts",
            "goals.spec.ts",
            "forecast.spec.ts",
            "home-buying.spec.ts",
          ],
          dependencies: ["chromium"],
          use: chrome,
        },
        // Reads the ledger that ledger.spec seeds (once, into an empty ledger), so it runs after
        // the rest of the suite rather than in file order. import.spec runs here too, after
        // accounts.spec: it creates an account and imports into it, which would make the seed refuse.
        // pdf-import.spec belongs here as well: it needs the stack's `llm` profile (the mock
        // provider), imports into its own account, and resolves its review item before axe runs.
        // categorise.spec runs here for the same reason: it needs the `llm` profile, imports into
        // its own account, and accepts its own suggestions, so the inbox is clean again after it.
        // loan-rate-change-proposal.spec too: it needs the `llm` profile, adds its own loan
        // account with an unreadable line, and confirms its proposal away before axe runs.
        // loans-property-journey.spec runs here as well: it writes its "Journey home loan"
        // and leaves it in the world (no delete API), so it goes after reports, before axe.
        // home-buying-journey.spec.ts likewise: it *saves* a home-buying plan through the UI
        // and leaves it in the world (no delete API), so it too runs after reports, before
        // axe — a saved plan must break nothing later, and the axe planner audit reads the
        // fresh default plan with the journey's row sitting in the saved-plans card.
        {
          name: "accounts",
          testMatch: [
            "accounts.spec.ts",
            "loans-property-journey.spec.ts",
            "home-buying-journey.spec.ts",
            "categorise.spec.ts",
            "loan-rate-change-proposal.spec.ts",
            "import.spec.ts",
            "pdf-import.spec.ts",
          ],
          dependencies: ["reports"],
          use: chrome,
        },
        {
          name: "axe",
          testMatch: "axe.spec.ts",
          dependencies: ["accounts"],
          use: chrome,
        },
      ],
});
