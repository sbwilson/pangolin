// Every seed module, in any order (the runner sorts by dependencies). Later epics append theirs.
import type { SeedModule } from "../module.ts";
import { balanceSnapshots } from "./balance-snapshots.ts";
import { budgetsAndBills } from "./budgets-and-bills.ts";
import { classification } from "./classification.ts";
import { fyConfig } from "./fy-config.ts";
import { goalsAndSavings } from "./goals.ts";
import { homeBuyingAssets } from "./home-buying-assets.ts";
import { homeLoan } from "./home-loan.ts";
import { institutionsAndAccounts } from "./institutions-and-accounts.ts";
import { investmentProperty } from "./investment-property.ts";
import { ledgerTransactions } from "./ledger-transactions.ts";
import { peopleAndHousehold } from "./people-and-household.ts";
import { transfersAndPrivacy } from "./transfers-and-privacy.ts";

export const defaultModules: readonly SeedModule[] = [
  peopleAndHousehold,
  fyConfig,
  institutionsAndAccounts,
  classification,
  ledgerTransactions,
  transfersAndPrivacy,
  balanceSnapshots,
  budgetsAndBills,
  goalsAndSavings,
  homeLoan,
  investmentProperty,
  homeBuyingAssets,
];
