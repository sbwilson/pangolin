// The one synthetic household every epic extends (AD-15). Modules never mutate the world:
// they emit events, and the runner folds those events into the world the next modules see.
import { checkSeedReferences, emptySeedKnown, type SeedKnown } from "@pangolin/shared/seed";
import type { PlainDate } from "@pangolin/shared/temporal";

/** A person in the household. `key` is the stable handle other modules refer to them by. */
export interface WorldPerson {
  readonly key: string;
  readonly displayName: string;
  /** `#RRGGBB`. */
  readonly colour: string;
  /** The person's forecast assumptions; set by a later `forecast-assumption.set`, `undefined` before. */
  readonly forecastAssumptions?: WorldForecastAssumptions;
}

/** One mortgage selection of a person's forecast: the `home_loan`'s key, whether to net its
 * offsets, and the optional editable terms (`mortgageSchedule` shape) it amortises on. */
export interface WorldForecastAssumptionMortgage {
  readonly account: string;
  readonly countOffset: boolean;
  /** Annual rate as a decimal-string percent; absent means no rate term. */
  readonly annualRatePercent?: string | undefined;
  /** Nominal monthly repayment in positive cents; absent means no repayment term. */
  readonly monthlyRepaymentCents?: number | undefined;
}

/** The editable per-person forecast rates (integer basis points) as `forecast-assumption.set` sets them. */
export interface WorldForecastAssumptions {
  readonly savingsRateBps: number;
  readonly returnLowBps: number;
  readonly returnMidBps: number;
  readonly returnHighBps: number;
  readonly superRateBps: number;
  readonly mortgages: readonly WorldForecastAssumptionMortgage[];
}

/** Household-wide settings, as `system.updateHouseholdSettings` takes them. */
export interface WorldHousehold {
  /** IANA time zone. */
  readonly timezone: string;
  /** ISO 4217 code. */
  readonly baseCurrency: string;
  readonly sharedAttribution: "contribution" | "even";
  readonly householdPayAnchorPersonId?: string | null;
}

/** An account owner: a person's key and their share in basis points (5000 = 50%). */
export interface WorldAccountOwner {
  readonly person: string;
  readonly shareBp: number;
}

/** A bank, broker or super fund, as `accounts.createInstitution` takes it. */
export interface WorldInstitution {
  readonly key: string;
  readonly name: string;
  /** One of `app`'s institution kinds, e.g. `bank`. */
  readonly kind: string;
}

/** An account. A private account has one owner and is seen only by them (AD-3). */
export interface WorldAccount {
  readonly key: string;
  readonly name: string;
  /** One of `app`'s account types, e.g. `transaction`. */
  readonly accountType: string;
  /** ISO 4217 code. */
  readonly currency: string;
  readonly isPrivate: boolean;
  readonly owners: readonly WorldAccountOwner[];
  /** The key of the institution it is held at, or `null`. */
  readonly institution: string | null;
  /** Counts toward savings. */
  readonly isSavings: boolean;
  /** The account's low-balance warning threshold in cents; omitted means unset (0). */
  readonly lowBalanceThresholdCents?: number;
  /** A credit limit in cents, stated by the institution; omitted means unset (null). */
  readonly creditLimitCents?: number;
}

/** A default category named by its group and its own name, e.g. `Food` / `Groceries`. */
export interface CategoryRef {
  readonly group: string;
  readonly name: string;
}

/**
 * A tag. With `origin` (the key of a private account) it is owner-only (AD-18); without, shared.
 */
export interface WorldTag {
  readonly key: string;
  readonly name: string;
  readonly origin: string | null;
}

/** A payee, scoped like a tag. `defaultCategory` is what the payee's transactions take later. */
export interface WorldPayee {
  readonly key: string;
  readonly name: string;
  readonly websiteUrl: string | null;
  readonly defaultCategory: CategoryRef | null;
  readonly origin: string | null;
}

/** One split of a seeded transaction. The splits of a transaction sum to its amount. */
export interface SeedSplit {
  readonly amountCents: number;
  readonly category?: CategoryRef;
  /** `shared` or a person key; omitted means the account's default (the owner, or `shared`). */
  readonly beneficiary?: string;
  /** Keys of tags. */
  readonly tags?: readonly string[];
  /** The key of a property this split is linked to (story 14.7); omitted means unlinked. */
  readonly property?: string;
}

/** A posted transaction as the world records it (the `transaction.created` events so far). */
export interface WorldTransaction {
  readonly key: string;
  readonly account: string;
  readonly postedOn: string;
  readonly amountCents: number;
  readonly description: string;
  readonly payee: string | null;
  readonly category?: CategoryRef;
  readonly splits?: readonly SeedSplit[];
}

// Placeholders: epics 3 and 6 give these their fields and the events that fill them.
export interface WorldPayAnchor {
  readonly key: string;
  readonly person: string | null;
  readonly account: string;
  readonly cadence: "fortnightly" | "monthly";
  readonly anchorDate: string | null;
  readonly dayOfMonth: number | null;
  readonly alignment: "calendar" | "deposit";
  readonly expectedNetCents: number | null;
  readonly expectedGrossCents: number | null;
}
export interface WorldBudget {
  readonly key: string;
  readonly person: string | null;
  readonly category: CategoryRef | null;
  readonly categoryGroup: string | null;
  /** Forecast funding account key; `null` charges the pay-cycle scope's deposit account. */
  readonly fundingAccount: string | null;
  readonly cadence: "fortnight" | "month";
  readonly limitCents: number;
  readonly rollover: boolean;
}
export interface WorldRecurringSeries {
  readonly key: string;
  readonly account: string;
  readonly payee: string;
  readonly direction: "bill" | "income";
  readonly cadence: "weekly" | "fortnightly" | "monthly" | "quarterly" | "annual";
  readonly expectedCents: number;
  readonly toleranceBp: number;
  readonly nextDueOn: string;
  readonly status: "candidate" | "confirmed" | "rejected";
}
export interface WorldMerchant {
  readonly key: string;
}
export interface WorldBill {
  readonly key: string;
}
export interface WorldStage {
  readonly key: string;
  readonly person: string | null;
  readonly name: string;
  readonly sort: number;
  readonly exitGoal: string | null;
  readonly fallbackThresholdBp: number;
  readonly completedSharePolicy: "rescale" | "buffer";
}
export interface WorldGoal {
  readonly key: string;
  readonly person: string | null;
  readonly name: string;
  readonly targetCents: number;
  readonly targetDate: string | null;
  readonly priority: number;
  readonly kind: "flexible" | "protected";
  readonly isEmergencyFund: boolean;
}
export interface WorldGoalRule {
  readonly key: string;
  readonly goal: string;
  readonly stage: string;
  readonly shareBp: number;
  readonly effectiveFrom: string;
  readonly effectiveUntil: string | null;
  readonly source: "rule" | "shortfall_override";
}
/** A loan account's terms as the world holds them once `loan.terms.set` was applied. */
export interface WorldLoanTerms {
  readonly account: string;
  readonly lender: string;
  readonly loanType: string;
  readonly borrowedCents: number;
  readonly startOn: string;
  readonly termMonths: number;
  readonly repaymentCents: number;
  readonly repaymentCadence: string;
  readonly comparisonRate: string | null;
  readonly yearlyExtraCapCents: number | null;
  readonly offsetAccount: string | null;
}
/** One rate change of a loan, as the world holds it. */
export interface WorldLoanRateChange {
  readonly account: string;
  readonly effectiveFrom: string;
  readonly rate: string;
}

/**
 * A property (story 14.7): its value lives in the `property`-type account `valueAccount` and
 * its debt, when any, in the `home_loan` account `loanAccount`. Splits link to it by key.
 */
export interface WorldProperty {
  readonly key: string;
  readonly name: string;
  readonly place: string | null;
  /** `investment` or `home`. */
  readonly kind: string;
  /** The key of the `property`-type value account. */
  readonly valueAccount: string;
  /** The key of the `home_loan` account funding it, or null while it carries none. */
  readonly loanAccount: string | null;
  readonly weeklyRentCents: number | null;
  readonly purchasePriceCents: number | null;
  readonly purchasedOn: string | null;
  readonly costBaseAdjustmentsCents: number | null;
}

export type SeedProfile = "default" | "perf";

export interface World {
  readonly profile: SeedProfile;
  readonly seed: string;
  /** The fixed "today" of this run; nothing in the seed reads the real clock. */
  readonly today: PlainDate;
  readonly people: readonly WorldPerson[];
  /** `null` until a module sets the household settings. */
  readonly household: WorldHousehold | null;
  readonly institutions: readonly WorldInstitution[];
  readonly accounts: readonly WorldAccount[];
  readonly tags: readonly WorldTag[];
  readonly payees: readonly WorldPayee[];
  readonly transactions: readonly WorldTransaction[];
  readonly payAnchors: readonly WorldPayAnchor[];
  readonly budgets: readonly WorldBudget[];
  readonly recurringSeries: readonly WorldRecurringSeries[];
  readonly stages: readonly WorldStage[];
  readonly goals: readonly WorldGoal[];
  readonly goalRules: readonly WorldGoalRule[];
  readonly loanTerms: readonly WorldLoanTerms[];
  readonly loanRateChanges: readonly WorldLoanRateChange[];
  readonly properties: readonly WorldProperty[];
  readonly merchants: readonly WorldMerchant[];
  readonly bills: readonly WorldBill[];
  /** @internal */
  readonly _known?: SeedKnown;
}

/** Adds a person. Applied through `identity.createPerson`. */
export interface PersonCreatedEvent extends WorldPerson {
  readonly type: "person.created";
}

/** Sets the household settings. Applied through `system.updateHouseholdSettings`. */
export interface HouseholdSettingsEvent extends WorldHousehold {
  readonly type: "household.settings";
}

/** Adds an institution. Applied through `accounts.createInstitution`. */
export interface InstitutionCreatedEvent extends WorldInstitution {
  readonly type: "institution.created";
}

/** Adds an account. Applied through `accounts.createAccount`. */
export interface AccountCreatedEvent extends WorldAccount {
  readonly type: "account.created";
}

/** Adds a tag. Applied through `classify.createTag`. */
export interface TagCreatedEvent extends WorldTag {
  readonly type: "tag.created";
}

/** Adds a payee. Applied through `classify.createPayee`. */
export interface PayeeCreatedEvent extends WorldPayee {
  readonly type: "payee.created";
}

/** Records an account's balance on one day. Applied through `accounts.recordBalanceSnapshot`. */
export interface BalanceRecordedEvent {
  readonly type: "balance.recorded";
  /** The key of the account. */
  readonly account: string;
  /** `YYYY-MM-DD`; the snapshot covers that whole day. */
  readonly asOf: string;
  /** Signed: loans and credit cards are negative (AD-12). */
  readonly balanceCents: number;
  readonly source: "statement" | "manual";
}

/**
 * Adds one posted transaction to the account with key `account`. Applied through
 * `ledger.createTransaction`, then `setSplits`, `setSplitField` and `setSplitTags` for its
 * classification. Without `splits` it has one split for the whole amount, which takes
 * `category` and `tags`; with `splits` those two are not used and each split carries its own.
 */
export interface TransactionCreatedEvent {
  readonly type: "transaction.created";
  /** Unique across the seed; later events (hide, transfer) refer to the transaction by it. */
  readonly key: string;
  /** The key of the account it belongs to. */
  readonly account: string;
  /** `YYYY-MM-DD`. */
  readonly postedOn: string;
  /** Signed integer minor units. */
  readonly amountCents: number;
  readonly description: string;
  /** The key of a payee. */
  readonly payee?: string;
  readonly notes?: string;
  /** The key of the person who performed it (AD-26); omitted when unattributed. */
  readonly performedBy?: string;
  readonly category?: CategoryRef;
  /** Keys of tags. */
  readonly tags?: readonly string[];
  readonly splits?: readonly SeedSplit[];
}

/**
 * Hides a shared-account transaction's name from the other owner. Applied through
 * `ledger.hideTransactionName` as the person `by`, until the use case's maximum from today.
 */
export interface NameHiddenEvent {
  readonly type: "transaction.name-hidden";
  /** The key of the transaction. */
  readonly transaction: string;
  /** The key of the person who hides it; an owner of its account. */
  readonly by: string;
}

/**
 * Links two transactions as both sides of a transfer. Applied through
 * `ledger.createTransferGroup` as the person `by`, who must see both accounts.
 */
export interface TransferGroupedEvent {
  readonly type: "transfer.grouped";
  /** The keys of the two transactions, of opposite amounts in different accounts. */
  readonly transactions: readonly [string, string];
  /** The key of the person it is applied as: an owner of every private account involved. */
  readonly by: string;
}

export interface PayAnchorCreatedEvent extends WorldPayAnchor {
  readonly type: "pay-anchor.created";
}

/**
 * Sets one person's forecast assumptions: the editable rates (integer basis points) and the
 * household loans the projection pays down. Applied through `planning.upsertForecastAssumptions`.
 */
export interface ForecastAssumptionSetEvent extends WorldForecastAssumptions {
  readonly type: "forecast-assumption.set";
  /** The key of the person. */
  readonly person: string;
}

export interface BudgetCreatedEvent extends WorldBudget {
  readonly type: "budget.created";
}

export interface RecurringSeriesCreatedEvent extends WorldRecurringSeries {
  readonly type: "recurring-series.created";
}

export interface StageCreatedEvent extends WorldStage {
  readonly type: "stage.created";
}

export interface GoalCreatedEvent extends WorldGoal {
  readonly type: "goal.created";
}

export interface GoalRuleCreatedEvent extends WorldGoalRule {
  readonly type: "goal-rule.created";
}

/**
 * A loan account's contract terms. Applied through `loans.setLoanTerms`. The terms carry no
 * nominal rate: the loan's first `loan.rate-change.created` row is its starting rate.
 */
export interface LoanTermsSetEvent {
  readonly type: "loan.terms.set";
  /** The key of the `home_loan` account. */
  readonly account: string;
  readonly lender: string;
  /** One of `app`'s loan types, e.g. `principal_and_interest`. */
  readonly loanType: string;
  /** The amount borrowed, positive cents. */
  readonly borrowedCents: number;
  /** `YYYY-MM-DD`; the date of the first repayment. */
  readonly startOn: string;
  readonly termMonths: number;
  /** The real per-period repayment for `repaymentCadence`, positive cents. */
  readonly repaymentCents: number;
  /** `weekly`, `fortnightly` or `monthly`. */
  readonly repaymentCadence: string;
  /** The lender's comparison rate as a decimal-string percent. */
  readonly comparisonRate?: string | null;
  /** The contract's yearly additional-repayment cap in cents. */
  readonly yearlyExtraCapCents?: number | null;
  /** The key of a linked `offset` account. */
  readonly offsetAccount?: string | null;
}

/**
 * One step of a loan's nominal rate over time; the first is the starting rate. Applied through
 * `loans.addLoanRateChange`.
 */
export interface LoanRateChangeCreatedEvent {
  readonly type: "loan.rate-change.created";
  /** The key of the loan account, whose terms an earlier event set. */
  readonly account: string;
  /** `YYYY-MM-DD`, never before the loan's `startOn`. */
  readonly effectiveFrom: string;
  /** Annual rate as a decimal-string percent (`"6.175"` is 6.175% p.a.). */
  readonly rate: string;
}

/**
 * One statement period of entered interest on a loan (story 14.8); the figures the property
 * view reads. Applied through `loans.addLoanInterestEntry`, so the audit row rides along (AD-1).
 * The world itself tracks nothing: the entry is a fact about the loan, not a moving part of it.
 */
export interface LoanInterestEntryCreatedEvent {
  readonly type: "loan.interest-entry.created";
  /** The key of the loan account, whose terms an earlier event set. */
  readonly account: string;
  /** `YYYY-MM-DD`, never before the loan's `startOn`. */
  readonly periodStart: string;
  /** `YYYY-MM-DD`, after `periodStart`; no other period on the loan shares a day with it. */
  readonly periodEnd: string;
  /** The interest figure off the statement: non-negative cents. */
  readonly interestCents: number;
}

/**
 * Adds a property. Applied through the property repository (story 14.7): no use case creates
 * one yet, so the loader inserts the row and audits it as a `create`.
 */
export interface PropertyCreatedEvent extends WorldProperty {
  readonly type: "property.created";
}

/**
 * One registered `fy_config` value for one FY (story 15.2, AD-10): the hand-entered per-FY
 * config the home buying planner starts with. Applied through `updateFyConfig` as `cli:seed`,
 * so every value is written and audited by its use case. The world itself tracks nothing:
 * the value is a household fact, not a moving part of it.
 */
export interface FyConfigSetEvent {
  readonly type: "fy-config.set";
  /** The FY label from `shared/period` (AD-2: 2026 = FY2026). */
  readonly fy: number;
  /** A registered key of the shared registry (`@pangolin/shared/fy-config`). */
  readonly key: string;
  /** The key's typed value: integer cents for `hem`, a decimal-string percent for the rest. */
  readonly value: number | string;
}

/** Everything a module may emit. Later epics add events here and to the server's loader. */
export type SeedEvent =
  | PersonCreatedEvent
  | HouseholdSettingsEvent
  | InstitutionCreatedEvent
  | AccountCreatedEvent
  | TagCreatedEvent
  | PayeeCreatedEvent
  | BalanceRecordedEvent
  | TransactionCreatedEvent
  | NameHiddenEvent
  | TransferGroupedEvent
  | PayAnchorCreatedEvent
  | ForecastAssumptionSetEvent
  | BudgetCreatedEvent
  | RecurringSeriesCreatedEvent
  | StageCreatedEvent
  | GoalCreatedEvent
  | GoalRuleCreatedEvent
  | LoanTermsSetEvent
  | LoanRateChangeCreatedEvent
  | LoanInterestEntryCreatedEvent
  | PropertyCreatedEvent
  | FyConfigSetEvent;

/** An event as it appears in the seed output: stamped with the module that emitted it. */
export type EmittedEvent = SeedEvent & { readonly module: string };

export function emptyWorld(
  seed: string,
  today: PlainDate,
  profile: SeedProfile = "default",
): World {
  return {
    profile,
    seed,
    today,
    people: [],
    household: null,
    institutions: [],
    accounts: [],
    tags: [],
    payees: [],
    transactions: [],
    payAnchors: [],
    budgets: [],
    recurringSeries: [],
    stages: [],
    goals: [],
    goalRules: [],
    loanTerms: [],
    loanRateChanges: [],
    properties: [],
    merchants: [],
    bills: [],
    _known: emptySeedKnown(),
  };
}

/**
 * What `world` has created, by key, as the shared reference rules read it. A tag's or payee's
 * owner is the owner of its private origin account.
 */
function knownOf(world: World): SeedKnown {
  const known = emptySeedKnown();
  for (const person of world.people) known.people.add(person.key);
  for (const institution of world.institutions) known.institutions.add(institution.key);
  for (const account of world.accounts) {
    known.accounts.set(account.key, {
      isPrivate: account.isPrivate,
      owners: account.owners.map((owner) => owner.person),
      type: account.accountType,
    });
  }
  const ownerOf = (origin: string | null): string | null =>
    origin === null ? null : (known.accounts.get(origin)?.owners[0] ?? null);
  for (const tag of world.tags) known.tags.set(tag.key, ownerOf(tag.origin));
  for (const payee of world.payees) known.payees.set(payee.key, ownerOf(payee.origin));
  for (const txn of world.transactions) {
    known.transactions.set(txn.key, {
      account: txn.account,
      amountCents: txn.amountCents,
      grouped: false,
      hidden: false,
    });
  }
  for (const pa of world.payAnchors) known.payAnchors.add(pa.key);
  for (const person of world.people) {
    if (person.forecastAssumptions !== undefined) known.forecastAssumptions.add(person.key);
  }
  for (const b of world.budgets) known.budgets.add(b.key);
  for (const rs of world.recurringSeries) known.recurringSeries.add(rs.key);
  for (const s of world.stages) known.stages.add(s.key);
  for (const g of world.goals) known.goals.add(g.key);
  for (const gr of world.goalRules) known.goalRules.add(gr.key);
  for (const terms of world.loanTerms) {
    known.loanTerms.set(terms.account, { startOn: terms.startOn, rates: new Set() });
  }
  for (const change of world.loanRateChanges) {
    known.loanTerms.get(change.account)?.rates.add(change.effectiveFrom);
  }
  for (const property of world.properties) known.properties.add(property.key);
  return known;
}

function cloneKnown(k: SeedKnown): SeedKnown {
  return {
    people: new Set(k.people),
    institutions: new Set(k.institutions),
    accounts: new Map(k.accounts),
    tags: new Map(k.tags),
    payees: new Map(k.payees),
    transactions: new Map(k.transactions),
    payAnchors: new Set(k.payAnchors),
    forecastAssumptions: new Set(k.forecastAssumptions),
    budgets: new Set(k.budgets),
    recurringSeries: new Set(k.recurringSeries),
    stages: new Set(k.stages),
    goals: new Set(k.goals),
    goalRules: new Set(k.goalRules),
    loanTerms: new Map(
      [...k.loanTerms].map(([account, terms]) => [
        account,
        { startOn: terms.startOn, rates: new Set(terms.rates) },
      ]),
    ),
    loanInterestEntries: new Map(
      [...k.loanInterestEntries].map(([account, periods]) => [account, [...periods]]),
    ),
    properties: new Set(k.properties),
  };
}

/** The world after applying a sequence of events in linear time. */
export function applyEvents(world: World, events: readonly SeedEvent[]): World {
  if (events.length === 0) return world;
  const known = cloneKnown(world._known ?? knownOf(world));
  const people = [...world.people];
  let household = world.household;
  const institutions = [...world.institutions];
  const accounts = [...world.accounts];
  const tags = [...world.tags];
  const payees = [...world.payees];
  const transactions = [...world.transactions];
  const payAnchors = [...world.payAnchors];
  const budgets = [...world.budgets];
  const recurringSeries = [...world.recurringSeries];
  const stages = [...world.stages];
  const goals = [...world.goals];
  const goalRules = [...world.goalRules];
  const loanTerms = [...world.loanTerms];
  const loanRateChanges = [...world.loanRateChanges];
  const properties = [...world.properties];
  const merchants = [...world.merchants];
  const bills = [...world.bills];

  for (const event of events) {
    const problems = checkSeedReferences(event, known);
    if (problems.length > 0) {
      throw new Error(`Seed event ${event.type} contradicts the world: ${problems.join("; ")}`);
    }
    switch (event.type) {
      case "person.created":
        people.push({ key: event.key, displayName: event.displayName, colour: event.colour });
        break;
      case "household.settings":
        household = {
          timezone: event.timezone,
          baseCurrency: event.baseCurrency,
          sharedAttribution: event.sharedAttribution,
          householdPayAnchorPersonId: event.householdPayAnchorPersonId ?? null,
        };
        break;
      case "institution.created":
        institutions.push({ key: event.key, name: event.name, kind: event.kind });
        break;
      case "account.created":
        accounts.push({
          key: event.key,
          name: event.name,
          accountType: event.accountType,
          currency: event.currency,
          isPrivate: event.isPrivate,
          owners: event.owners,
          institution: event.institution,
          isSavings: event.isSavings,
          ...(event.lowBalanceThresholdCents === undefined
            ? {}
            : { lowBalanceThresholdCents: event.lowBalanceThresholdCents }),
        });
        break;
      case "tag.created":
        tags.push({ key: event.key, name: event.name, origin: event.origin });
        break;
      case "payee.created":
        payees.push({
          key: event.key,
          name: event.name,
          websiteUrl: event.websiteUrl,
          defaultCategory: event.defaultCategory,
          origin: event.origin,
        });
        break;
      case "transaction.created":
        transactions.push({
          key: event.key,
          account: event.account,
          postedOn: event.postedOn,
          amountCents: event.amountCents,
          description: event.description,
          payee: event.payee ?? null,
          ...(event.category !== undefined ? { category: event.category } : {}),
          ...(event.splits !== undefined ? { splits: event.splits } : {}),
        });
        break;
      case "pay-anchor.created":
        payAnchors.push({
          key: event.key,
          person: event.person ?? null,
          account: event.account,
          cadence: event.cadence,
          anchorDate: event.anchorDate ?? null,
          dayOfMonth: event.dayOfMonth ?? null,
          alignment: event.alignment ?? "calendar",
          expectedNetCents: event.expectedNetCents ?? null,
          expectedGrossCents: event.expectedGrossCents ?? null,
        });
        break;
      case "forecast-assumption.set": {
        const at = people.findIndex((p) => p.key === event.person);
        const person = at === -1 ? undefined : people[at];
        if (person !== undefined) {
          people[at] = {
            ...person,
            forecastAssumptions: {
              savingsRateBps: event.savingsRateBps,
              returnLowBps: event.returnLowBps,
              returnMidBps: event.returnMidBps,
              returnHighBps: event.returnHighBps,
              superRateBps: event.superRateBps,
              mortgages: event.mortgages.map((m) => ({
                account: m.account,
                countOffset: m.countOffset,
                annualRatePercent: m.annualRatePercent,
                monthlyRepaymentCents: m.monthlyRepaymentCents,
              })),
            },
          };
        }
        break;
      }
      case "budget.created":
        budgets.push({
          key: event.key,
          person: event.person ?? null,
          category: event.category ?? null,
          categoryGroup: event.categoryGroup ?? null,
          fundingAccount: event.fundingAccount ?? null,
          cadence: event.cadence,
          limitCents: event.limitCents,
          rollover: event.rollover,
        });
        break;
      case "recurring-series.created":
        recurringSeries.push({
          key: event.key,
          account: event.account,
          payee: event.payee,
          direction: event.direction ?? "bill",
          cadence: event.cadence,
          expectedCents: event.expectedCents,
          toleranceBp: event.toleranceBp ?? 1500,
          nextDueOn: event.nextDueOn,
          status: event.status ?? "candidate",
        });
        break;
      case "stage.created":
        stages.push({
          key: event.key,
          person: event.person ?? null,
          name: event.name,
          sort: event.sort,
          exitGoal: event.exitGoal ?? null,
          fallbackThresholdBp: event.fallbackThresholdBp ?? 8000,
          completedSharePolicy: event.completedSharePolicy ?? "rescale",
        });
        break;
      case "goal.created":
        goals.push({
          key: event.key,
          person: event.person ?? null,
          name: event.name,
          targetCents: event.targetCents,
          targetDate: event.targetDate ?? null,
          priority: event.priority ?? 0,
          kind: event.kind ?? "flexible",
          isEmergencyFund: event.isEmergencyFund ?? false,
        });
        break;
      case "goal-rule.created":
        goalRules.push({
          key: event.key,
          goal: event.goal,
          stage: event.stage,
          shareBp: event.shareBp,
          effectiveFrom: event.effectiveFrom,
          effectiveUntil: event.effectiveUntil ?? null,
          source: event.source ?? "rule",
        });
        break;
      case "loan.terms.set":
        loanTerms.push({
          account: event.account,
          lender: event.lender,
          loanType: event.loanType,
          borrowedCents: event.borrowedCents,
          startOn: event.startOn,
          termMonths: event.termMonths,
          repaymentCents: event.repaymentCents,
          repaymentCadence: event.repaymentCadence,
          comparisonRate: event.comparisonRate ?? null,
          yearlyExtraCapCents: event.yearlyExtraCapCents ?? null,
          offsetAccount: event.offsetAccount ?? null,
        });
        break;
      case "loan.rate-change.created":
        loanRateChanges.push({
          account: event.account,
          effectiveFrom: event.effectiveFrom,
          rate: event.rate,
        });
        break;
      case "property.created":
        properties.push({
          key: event.key,
          name: event.name,
          place: event.place ?? null,
          kind: event.kind,
          valueAccount: event.valueAccount,
          loanAccount: event.loanAccount ?? null,
          weeklyRentCents: event.weeklyRentCents ?? null,
          purchasePriceCents: event.purchasePriceCents ?? null,
          purchasedOn: event.purchasedOn ?? null,
          costBaseAdjustmentsCents: event.costBaseAdjustmentsCents ?? null,
        });
        break;
      case "balance.recorded":
      case "transaction.name-hidden":
      case "transfer.grouped":
      case "loan.interest-entry.created":
      case "fy-config.set":
        break;
    }
  }

  return {
    profile: world.profile,
    seed: world.seed,
    today: world.today,
    people,
    household,
    institutions,
    accounts,
    tags,
    payees,
    transactions,
    payAnchors,
    budgets,
    recurringSeries,
    stages,
    goals,
    goalRules,
    loanTerms,
    loanRateChanges,
    properties,
    merchants,
    bills,
    _known: known,
  };
}

/** The world after `event`. Throws when the event contradicts the world (e.g. a duplicate key). */
export function applyEvent(world: World, event: SeedEvent): World {
  return applyEvents(world, [event]);
}
