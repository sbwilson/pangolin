// The seed's institutions and accounts: a joint household account of every cash type (one with
// unequal ownership) and one private account per person. Only the five cash types appear
// (transaction, savings, offset, credit_card, home_loan): their balance is a snapshot plus the
// transactions after it (AD-19).
import type { SeedModule } from "../module.ts";
import type { AccountCreatedEvent, InstitutionCreatedEvent } from "../world.ts";
import { ACCOUNT_KEYS, INSTITUTION_KEYS } from "./catalogue.ts";
import { PERSON_KEYS } from "./people-and-household.ts";

export { ACCOUNT_KEYS, INSTITUTION_KEYS } from "./catalogue.ts";

/**
 * The joint everyday account's low-balance threshold: set above the balance the account holds
 * today, so the seeded forecast always projects a dip and a warning
 * (the planning-forecast tracer story).
 */
export const FORECAST_WARNING_THRESHOLD_CENTS = 6_000_000;

/** The card's stated limit ($10,000.00): the seeded figure behind story 15.1's credit column. */
export const JOINT_CARD_CREDIT_LIMIT_CENTS = 1_000_000;

const INSTITUTIONS: readonly InstitutionCreatedEvent[] = [
  {
    type: "institution.created",
    key: INSTITUTION_KEYS.harbour,
    name: "Harbour Bank",
    kind: "bank",
  },
  {
    type: "institution.created",
    key: INSTITUTION_KEYS.ridge,
    name: "Ridge Credit Union",
    kind: "bank",
  },
  {
    type: "institution.created",
    key: INSTITUTION_KEYS.lantern,
    name: "Lantern Bank",
    kind: "bank",
  },
];

export const institutionsAndAccounts: SeedModule = {
  name: "institutions-and-accounts",
  dependsOn: ["people-and-household"],
  generate() {
    const [a, b] = PERSON_KEYS;
    const account = (
      key: string,
      name: string,
      accountType: string,
      institution: string,
      owners: AccountCreatedEvent["owners"],
      options: {
        isPrivate?: boolean;
        isSavings?: boolean;
        lowBalanceThresholdCents?: number;
        creditLimitCents?: number;
      } = {},
    ): AccountCreatedEvent => ({
      type: "account.created",
      key,
      name,
      accountType,
      currency: "AUD",
      isPrivate: options.isPrivate ?? false,
      owners,
      institution,
      isSavings: options.isSavings ?? false,
      ...(options.lowBalanceThresholdCents === undefined
        ? {}
        : { lowBalanceThresholdCents: options.lowBalanceThresholdCents }),
      ...(options.creditLimitCents === undefined
        ? {}
        : { creditLimitCents: options.creditLimitCents }),
    });
    const even = [
      { person: a, shareBp: 5000 },
      { person: b, shareBp: 5000 },
    ];
    const events = [
      ...INSTITUTIONS,
      account(
        ACCOUNT_KEYS.everyday,
        "Joint everyday",
        "transaction",
        INSTITUTION_KEYS.harbour,
        even,
        { lowBalanceThresholdCents: FORECAST_WARNING_THRESHOLD_CENTS },
      ),
      account(ACCOUNT_KEYS.offset, "Joint offset", "offset", INSTITUTION_KEYS.harbour, even),
      account(
        ACCOUNT_KEYS.homeLoan,
        "Joint home loan",
        "home_loan",
        INSTITUTION_KEYS.harbour,
        even,
      ),
      // The story-14.1 tracer loan: the only seeded account with loan terms (home-loan module).
      account(
        ACCOUNT_KEYS.fortnightlyLoan,
        "Fortnightly home loan",
        "home_loan",
        INSTITUTION_KEYS.harbour,
        even,
      ),
      account(
        ACCOUNT_KEYS.card,
        "Joint credit card",
        "credit_card",
        INSTITUTION_KEYS.harbour,
        even,
        { creditLimitCents: JOINT_CARD_CREDIT_LIMIT_CENTS },
      ),
      // Unequal ownership: 60% / 40%.
      account(
        ACCOUNT_KEYS.savings,
        "Joint savings",
        "savings",
        INSTITUTION_KEYS.ridge,
        [
          { person: a, shareBp: 6000 },
          { person: b, shareBp: 4000 },
        ],
        { isSavings: true },
      ),
      account(
        ACCOUNT_KEYS.privateA,
        "Person A private",
        "transaction",
        INSTITUTION_KEYS.ridge,
        [{ person: a, shareBp: 10000 }],
        { isPrivate: true },
      ),
      account(
        ACCOUNT_KEYS.privateB,
        "Person B private",
        "savings",
        INSTITUTION_KEYS.lantern,
        [{ person: b, shareBp: 10000 }],
        { isPrivate: true, isSavings: true },
      ),
      // Story 14.7: the investment property's value and its dedicated loan. Both stay visible
      // to the household (not private); the value account's ownership is wholly person A's, so
      // the property's owner shares read from `account_owner` while B remains a viewer.
      account(
        ACCOUNT_KEYS.investmentProperty,
        "Investment property",
        "property",
        INSTITUTION_KEYS.harbour,
        [{ person: a, shareBp: 10000 }],
      ),
      account(
        ACCOUNT_KEYS.investmentLoan,
        "Investment property loan",
        "home_loan",
        INSTITUTION_KEYS.harbour,
        [{ person: a, shareBp: 10000 }],
      ),
      // Story HB-7 (entry 6): the properties the home buying planner demos. All created after
      // every existing account, so the default-rate "first shared home_loan with terms" read and
      // every existing pin stay untouched. `createAccount` requires owner shares to sum to 100 %,
      // so every account is fully attributed — the equity demo is named wholly to person A
      // ("Yours — Alex 100%"), the sale demo to the household half each ("Alex & Sam 100%").
      account(
        ACCOUNT_KEYS.equityProperty,
        "Equity demo property",
        "property",
        INSTITUTION_KEYS.harbour,
        [{ person: a, shareBp: 10_000 }],
      ),
      account(ACCOUNT_KEYS.equityLoan, "Equity demo loan", "home_loan", INSTITUTION_KEYS.harbour, [
        { person: a, shareBp: 10_000 },
      ]),
      // The sale demo is wholly the household's: half each, summing to a 100 % share.
      account(
        ACCOUNT_KEYS.sellProperty,
        "Sale demo property",
        "property",
        INSTITUTION_KEYS.harbour,
        [
          { person: a, shareBp: 5000 },
          { person: b, shareBp: 5000 },
        ],
      ),
      account(ACCOUNT_KEYS.sellLoan, "Sale demo loan", "home_loan", INSTITUTION_KEYS.harbour, [
        { person: a, shareBp: 5000 },
        { person: b, shareBp: 5000 },
      ]),
      // Person B's flat: private, so only she sees it — as the planner's muted card. No loan;
      // the muted card carries no figures anyway.
      account(
        ACCOUNT_KEYS.privatePropertyB,
        "Person B property",
        "property",
        INSTITUTION_KEYS.lantern,
        [{ person: b, shareBp: 10000 }],
        { isPrivate: true },
      ),
    ];
    const accounts = events.filter((e): e is AccountCreatedEvent => e.type === "account.created");
    return {
      events,
      expectations: {
        institutionCount: INSTITUTIONS.length,
        accountKeys: accounts.map((x) => x.key),
        sharedAccountKeys: accounts.filter((x) => !x.isPrivate).map((x) => x.key),
        privateAccountKeys: { [a]: ACCOUNT_KEYS.privateA, [b]: ACCOUNT_KEYS.privateB },
        accountTypes: Object.fromEntries(accounts.map((x) => [x.key, x.accountType])),
        unequalAccount: ACCOUNT_KEYS.savings,
        unequalSharesBp: { [a]: 6000, [b]: 4000 },
      },
    };
  },
};
