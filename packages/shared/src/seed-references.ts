// The reference rules of a seed (AD-15) that its generator (`tools/seed`, which folds events into
// a world) and its loader (the server's `seed` command, which validates a whole file before the
// first write) both enforce, in one place. Neither can import the other, so they share this.

/** An event as the reference rules read it: only the fields that name other events' keys. */
export type SeedReferenceEvent =
  | { readonly type: "person.created"; readonly key: string }
  | {
      readonly type: "household.settings";
      readonly householdPayAnchorPersonId?: string | null | undefined;
    }
  | { readonly type: "institution.created"; readonly key: string }
  | {
      readonly type: "account.created";
      readonly key: string;
      /** The account type, when the caller records it; terms may only be set on a `home_loan`. */
      readonly accountType?: string;
      readonly institution: string | null;
      readonly isPrivate: boolean;
      readonly owners: readonly { readonly person: string }[];
    }
  | { readonly type: "tag.created"; readonly key: string; readonly origin: string | null }
  | { readonly type: "payee.created"; readonly key: string; readonly origin: string | null }
  | { readonly type: "balance.recorded"; readonly account: string }
  | {
      readonly type: "transaction.created";
      readonly key: string;
      readonly account: string;
      readonly amountCents: number;
      readonly payee?: string | undefined;
      readonly performedBy?: string | undefined;
      readonly tags?: readonly string[] | undefined;
      readonly splits?:
        | readonly {
            readonly amountCents: number;
            readonly beneficiary?: string | undefined;
            readonly tags?: readonly string[] | undefined;
            /** The key of a property created earlier (story 14.7). */
            readonly property?: string | undefined;
          }[]
        | undefined;
    }
  | {
      readonly type: "transaction.name-hidden";
      readonly transaction: string;
      readonly by: string;
    }
  | {
      readonly type: "transfer.grouped";
      readonly transactions: readonly [string, string];
      readonly by: string;
    }
  | {
      readonly type: "pay-anchor.created";
      readonly key: string;
      readonly person?: string | null | undefined;
      readonly account: string;
      readonly cadence: "fortnightly" | "monthly";
      readonly anchorDate?: string | null | undefined;
      readonly dayOfMonth?: number | null | undefined;
    }
  | {
      readonly type: "forecast-assumption.set";
      readonly person: string;
      readonly savingsRateBps: number;
      readonly returnLowBps: number;
      readonly returnMidBps: number;
      readonly returnHighBps: number;
      readonly superRateBps: number;
      readonly mortgages: readonly {
        readonly account: string;
        readonly countOffset: boolean;
      }[];
    }
  | {
      readonly type: "budget.created";
      readonly key: string;
      readonly person?: string | null | undefined;
      readonly category?: { readonly group: string; readonly name: string } | null | undefined;
      readonly categoryGroup?: string | null | undefined;
      /** Optional funding account key; unset means the forecast charges the pay deposit account. */
      readonly fundingAccount?: string | null | undefined;
      readonly cadence: "fortnight" | "month";
      readonly limitCents: number;
      readonly rollover: boolean;
    }
  | {
      readonly type: "recurring-series.created";
      readonly key: string;
      readonly account: string;
      readonly payee: string;
      readonly direction?: "bill" | "income" | undefined;
      readonly cadence: "weekly" | "fortnightly" | "monthly" | "quarterly" | "annual";
      readonly expectedCents: number;
      readonly toleranceBp?: number | undefined;
      readonly nextDueOn: string;
      readonly status?: "candidate" | "confirmed" | "rejected" | undefined;
    }
  | {
      readonly type: "stage.created";
      readonly key: string;
      readonly person?: string | null | undefined;
      readonly name: string;
      readonly sort: number;
      readonly exitGoal?: string | null | undefined;
      readonly fallbackThresholdBp?: number | undefined;
      readonly completedSharePolicy?: "rescale" | "buffer" | undefined;
    }
  | {
      readonly type: "goal.created";
      readonly key: string;
      readonly person?: string | null | undefined;
      readonly name: string;
      readonly targetCents: number;
      readonly targetDate?: string | null | undefined;
      readonly priority?: number | undefined;
      readonly kind?: "flexible" | "protected" | undefined;
      readonly isEmergencyFund?: boolean | undefined;
    }
  | {
      readonly type: "goal-rule.created";
      readonly key: string;
      readonly goal: string;
      readonly stage: string;
      readonly shareBp: number;
      readonly effectiveFrom: string;
      readonly effectiveUntil?: string | null | undefined;
      readonly source?: "rule" | "shortfall_override" | undefined;
    }
  | {
      readonly type: "loan.terms.set";
      readonly account: string;
      /** `YYYY-MM-DD`; the date of the loan's first repayment. Rate changes cannot precede it. */
      readonly startOn: string;
      /** Optional linked offset account key. */
      readonly offsetAccount?: string | null | undefined;
    }
  | {
      readonly type: "loan.rate-change.created";
      readonly account: string;
      /** `YYYY-MM-DD`; never before the loan's `startOn`, never twice on one day. */
      readonly effectiveFrom: string;
    }
  | {
      readonly type: "loan.interest-entry.created";
      readonly account: string;
      /** `YYYY-MM-DD`, never before the loan's `startOn`. */
      readonly periodStart: string;
      /** `YYYY-MM-DD`, after `periodStart`; no period entered earlier shares a day with it. */
      readonly periodEnd: string;
      /** The interest figure off the statement: non-negative cents. */
      readonly interestCents: number;
    }
  | {
      readonly type: "property.created";
      readonly key: string;
      /** The key of the `property`-type value account. */
      readonly valueAccount: string;
      /** The key of the `home_loan` account funding it; absent or null while it carries none. */
      readonly loanAccount?: string | null | undefined;
    }
  /** One `fy_config` value (AD-10): names no other event's key, so there is nothing to check. */
  | { readonly type: "fy-config.set" };

/** What the events checked so far created, by key. */
export interface SeedKnown {
  readonly people: Set<string>;
  readonly institutions: Set<string>;
  readonly accounts: Map<
    string,
    { isPrivate: boolean; owners: string[]; type?: string | undefined }
  >;
  /** The person an owner-only tag belongs to, or null for a shared one. */
  readonly tags: Map<string, string | null>;
  /** The person an owner-only payee belongs to, or null for a shared one. */
  readonly payees: Map<string, string | null>;
  readonly transactions: Map<
    string,
    { account: string; amountCents: number; grouped: boolean; hidden: boolean }
  >;
  readonly payAnchors: Set<string>;
  /** Person keys whose forecast assumptions an earlier event set. */
  readonly forecastAssumptions: Set<string>;
  readonly budgets: Set<string>;
  readonly recurringSeries: Set<string>;
  readonly goals: Set<string>;
  readonly stages: Set<string>;
  readonly goalRules: Set<string>;
  /** Property keys created by an earlier `property.created` (story 14.7). */
  readonly properties: Set<string>;
  /**
   * Account keys whose loan terms an earlier event set, with the loan's `startOn` and the
   * `effectiveFrom` days of the rate changes recorded so far.
   */
  readonly loanTerms: Map<string, { startOn: string; rates: Set<string> }>;
  /**
   * The interest periods entered so far on each account key (story 14.8): none may share a
   * day with another, the check the `addLoanInterestEntry` use case runs.
   */
  readonly loanInterestEntries: Map<string, { periodStart: string; periodEnd: string }[]>;
}

export function emptySeedKnown(): SeedKnown {
  return {
    people: new Set(),
    institutions: new Set(),
    accounts: new Map(),
    tags: new Map(),
    payees: new Map(),
    transactions: new Map(),
    payAnchors: new Set(),
    forecastAssumptions: new Set(),
    budgets: new Set(),
    recurringSeries: new Set(),
    goals: new Set(),
    stages: new Set(),
    goalRules: new Set(),
    properties: new Set(),
    loanTerms: new Map(),
    loanInterestEntries: new Map(),
  };
}

/**
 * Checks one event against `known` (what the events before it created), naming each problem, and
 * records what it creates in `known`. The rules: keys are unique per kind, and every key an
 * event names (owner, institution, origin account, account, payee, tag, beneficiary, person,
 * transaction, property) was created earlier; an origin account is private; splits add up to
 * the amount.
 */
export function checkSeedReferences(event: SeedReferenceEvent, known: SeedKnown): string[] {
  const problems: string[] = [];
  const bad = (message: string) => problems.push(message);
  /** The person who owns the private account `origin`, or null when it is not a private account. */
  const originOwner = (origin: string, what: string): string | null => {
    const account = known.accounts.get(origin);
    if (account === undefined) bad(`${what} has unknown origin account "${origin}"`);
    else if (!account.isPrivate)
      bad(`${what} has origin account "${origin}", which is not private`);
    return account?.isPrivate ? (account.owners[0] ?? null) : null;
  };

  switch (event.type) {
    case "person.created":
      if (known.people.has(event.key)) bad(`person key "${event.key}" is used twice`);
      known.people.add(event.key);
      break;
    case "institution.created":
      if (known.institutions.has(event.key)) bad(`institution key "${event.key}" is used twice`);
      known.institutions.add(event.key);
      break;
    case "account.created":
      if (known.accounts.has(event.key)) bad(`account key "${event.key}" is used twice`);
      for (const owner of event.owners) {
        if (!known.people.has(owner.person)) bad(`unknown owner "${owner.person}"`);
      }
      known.accounts.set(event.key, {
        isPrivate: event.isPrivate,
        owners: event.owners.map((owner) => owner.person),
        type: event.accountType,
      });
      if (event.institution !== null && !known.institutions.has(event.institution)) {
        bad(`unknown institution "${event.institution}"`);
      }
      break;
    case "tag.created":
      if (known.tags.has(event.key)) bad(`tag key "${event.key}" is used twice`);
      known.tags.set(
        event.key,
        event.origin === null ? null : originOwner(event.origin, `tag "${event.key}"`),
      );
      break;
    case "payee.created":
      if (known.payees.has(event.key)) bad(`payee key "${event.key}" is used twice`);
      known.payees.set(
        event.key,
        event.origin === null ? null : originOwner(event.origin, `payee "${event.key}"`),
      );
      break;
    case "balance.recorded":
      if (!known.accounts.has(event.account)) bad(`unknown account "${event.account}"`);
      break;
    case "transaction.created": {
      const account = known.accounts.get(event.account);
      if (known.transactions.has(event.key)) bad(`transaction key "${event.key}" is used twice`);
      if (account === undefined) bad(`unknown account "${event.account}"`);
      if (event.payee !== undefined && !known.payees.has(event.payee)) {
        bad(`unknown payee "${event.payee}"`);
      }
      if (event.performedBy !== undefined && !known.people.has(event.performedBy)) {
        bad(`unknown person "${event.performedBy}"`);
      }
      if (event.splits !== undefined) {
        const sum = event.splits.reduce((total, split) => total + split.amountCents, 0);
        if (sum !== event.amountCents) bad("splits must add up to the transaction amount");
      }
      const splitTags = (event.splits ?? []).flatMap((split) => split.tags ?? []);
      for (const tag of [...(event.tags ?? []), ...splitTags]) {
        if (!known.tags.has(tag)) bad(`unknown tag "${tag}"`);
      }
      for (const split of event.splits ?? []) {
        const { beneficiary } = split;
        if (beneficiary !== undefined && beneficiary !== "shared") {
          if (!known.people.has(beneficiary)) bad(`unknown beneficiary "${beneficiary}"`);
          else if (account?.isPrivate && account.owners[0] !== beneficiary) {
            bad(`a private account's splits belong to its owner, not "${beneficiary}"`);
          }
        }
        if (split.property !== undefined && !known.properties.has(split.property)) {
          bad(`unknown property "${split.property}"`);
        }
      }
      known.transactions.set(event.key, {
        account: event.account,
        amountCents: event.amountCents,
        grouped: false,
        hidden: false,
      });
      break;
    }
    case "transaction.name-hidden":
      if (!known.transactions.has(event.transaction)) {
        bad(`unknown transaction "${event.transaction}"`);
      }
      if (!known.people.has(event.by)) bad(`unknown person "${event.by}"`);
      break;
    case "transfer.grouped":
      for (const key of event.transactions) {
        if (!known.transactions.has(key)) bad(`unknown transaction "${key}"`);
      }
      if (!known.people.has(event.by)) bad(`unknown person "${event.by}"`);
      break;
    case "pay-anchor.created":
      if (known.payAnchors.has(event.key)) bad(`pay anchor key "${event.key}" is used twice`);
      if (event.person != null && !known.people.has(event.person)) {
        bad(`unknown person "${event.person}"`);
      }
      if (!known.accounts.has(event.account)) {
        bad(`unknown account "${event.account}"`);
      }
      known.payAnchors.add(event.key);
      break;
    case "forecast-assumption.set": {
      if (!known.people.has(event.person)) bad(`unknown person "${event.person}"`);
      if (known.forecastAssumptions.has(event.person)) {
        bad(`forecast assumptions for "${event.person}" are set twice`);
      }
      for (const mortgage of event.mortgages) {
        if (!known.accounts.has(mortgage.account)) bad(`unknown account "${mortgage.account}"`);
      }
      known.forecastAssumptions.add(event.person);
      break;
    }
    case "budget.created":
      if (known.budgets.has(event.key)) bad(`budget key "${event.key}" is used twice`);
      if (event.person != null && !known.people.has(event.person)) {
        bad(`unknown person "${event.person}"`);
      }
      if (
        (event.category != null && event.categoryGroup != null) ||
        (event.category == null && event.categoryGroup == null)
      ) {
        bad("budget must target either category or categoryGroup, but not both");
      }
      if (event.fundingAccount != null && !known.accounts.has(event.fundingAccount)) {
        bad(`unknown account "${event.fundingAccount}"`);
      }
      known.budgets.add(event.key);
      break;
    case "recurring-series.created":
      if (known.recurringSeries.has(event.key)) {
        bad(`recurring series key "${event.key}" is used twice`);
      }
      if (!known.accounts.has(event.account)) {
        bad(`unknown account "${event.account}"`);
      }
      if (!known.payees.has(event.payee)) {
        bad(`unknown payee "${event.payee}"`);
      }
      known.recurringSeries.add(event.key);
      break;
    case "stage.created":
      if (known.stages.has(event.key)) bad(`stage key "${event.key}" is used twice`);
      if (event.person != null && !known.people.has(event.person)) {
        bad(`unknown person "${event.person}"`);
      }
      if (event.exitGoal != null && !known.goals.has(event.exitGoal)) {
        bad(`unknown exit goal "${event.exitGoal}"`);
      }
      known.stages.add(event.key);
      break;
    case "goal.created":
      if (known.goals.has(event.key)) bad(`goal key "${event.key}" is used twice`);
      if (event.person != null && !known.people.has(event.person)) {
        bad(`unknown person "${event.person}"`);
      }
      if (event.targetCents <= 0) bad("targetCents must be greater than 0");
      known.goals.add(event.key);
      break;
    case "goal-rule.created":
      if (known.goalRules.has(event.key)) bad(`goal rule key "${event.key}" is used twice`);
      if (!known.goals.has(event.goal)) bad(`unknown goal "${event.goal}"`);
      if (!known.stages.has(event.stage)) bad(`unknown stage "${event.stage}"`);
      if (event.shareBp < 0 || event.shareBp > 10000) bad("shareBp must be in 0..10000");
      known.goalRules.add(event.key);
      break;
    case "loan.terms.set": {
      const account = known.accounts.get(event.account);
      if (account === undefined) bad(`unknown account "${event.account}"`);
      else if (account.type !== undefined && account.type !== "home_loan") {
        bad(`account "${event.account}" is not a home loan`);
      }
      if (known.loanTerms.has(event.account))
        bad(`loan terms for "${event.account}" are set twice`);
      if (event.offsetAccount != null && !known.accounts.has(event.offsetAccount)) {
        bad(`unknown offset account "${event.offsetAccount}"`);
      }
      known.loanTerms.set(event.account, { startOn: event.startOn, rates: new Set() });
      break;
    }
    case "loan.rate-change.created": {
      const terms = known.loanTerms.get(event.account);
      if (terms === undefined) {
        bad(`account "${event.account}" has no loan terms`);
      } else {
        if (event.effectiveFrom < terms.startOn) {
          bad(
            `a rate change on ${event.effectiveFrom} is before the loan starts on ${terms.startOn}`,
          );
        }
        if (terms.rates.has(event.effectiveFrom)) {
          bad(
            `the loan "${event.account}" already has a rate change effective ${event.effectiveFrom}`,
          );
        }
        terms.rates.add(event.effectiveFrom);
      }
      break;
    }
    case "loan.interest-entry.created": {
      const terms = known.loanTerms.get(event.account);
      if (terms === undefined) {
        bad(`interest entered for "${event.account}", which has no loan terms`);
      } else {
        if (event.periodStart < terms.startOn) {
          bad(
            `the interest period from ${event.periodStart} is before the loan starts on ${terms.startOn}`,
          );
        }
      }
      if (terms !== undefined && terms.rates.size === 0) {
        bad(`interest entered for "${event.account}", which has no rate change to apply`);
      }
      if (!Number.isInteger(event.interestCents) || event.interestCents < 0) {
        bad("entered interest must be non-negative whole cents");
      }
      const entered = known.loanInterestEntries.get(event.account) ?? [];
      for (const period of entered) {
        // The `addLoanInterestEntry` guard's own rule: a shared boundary day is an overlap.
        if (event.periodStart <= period.periodEnd && period.periodStart <= event.periodEnd) {
          bad(
            `the interest period ${event.periodStart}..${event.periodEnd} overlaps ${period.periodStart}..${period.periodEnd}`,
          );
        }
      }
      // The period is recorded only when the event raised no problem at all: a period refused
      // for any reason — bad order, no terms, no rate change, bad cents — is no fact about the
      // loan, and recording it would hand a phantom overlap to a later, clean event.
      if (event.periodEnd <= event.periodStart) {
        bad(
          `the interest period ${event.periodStart}..${event.periodEnd} must end after it starts`,
        );
      } else if (problems.length === 0) {
        known.loanInterestEntries.set(event.account, [
          ...entered,
          { periodStart: event.periodStart, periodEnd: event.periodEnd },
        ]);
      }
      break;
    }
    case "property.created": {
      if (known.properties.has(event.key)) bad(`property key "${event.key}" is used twice`);
      const value = known.accounts.get(event.valueAccount);
      if (value === undefined) bad(`unknown account "${event.valueAccount}"`);
      else if (value.type !== undefined && value.type !== "property") {
        bad(`account "${event.valueAccount}" is not a property account`);
      }
      if (event.loanAccount != null) {
        const loan = known.accounts.get(event.loanAccount);
        if (loan === undefined) bad(`unknown loan account "${event.loanAccount}"`);
        else if (loan.type !== undefined && loan.type !== "home_loan") {
          bad(`account "${event.loanAccount}" is not a home loan`);
        }
      }
      known.properties.add(event.key);
      break;
    }
    case "household.settings":
      if (
        event.householdPayAnchorPersonId != null &&
        !known.people.has(event.householdPayAnchorPersonId)
      ) {
        bad(`unknown person "${event.householdPayAnchorPersonId}"`);
      }
      break;
  }
  return problems;
}
