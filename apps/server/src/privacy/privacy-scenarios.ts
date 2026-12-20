// The privacy suite's scenarios (AD-3, AD-4, AD-5, AD-7, AD-18, decision 80): sequences of writes
// run in two worlds that differ in one thing partner B must never learn, with checkpoints where
// the suite compares what B can read. They go through the use cases and the real HTTP app, so a
// refusal or a success is the answer a client would get. Test support only; the assertions are in
// `privacy.test.ts`.
//
//   hiddenNameScenario  A hides the description and payee of a shared, payee-bearing, imported
//                       transaction; B reads, then edits, splits, tags and deletes it.
//   switchScenario      owner changes and privacy switches, both ways, on accounts whose history
//                       or hidden names must stay out of B's sight.
//   kestrelScenario     A flips the seeded investment property's value and loan accounts private
//                       and back and hands the loan account over; B's property reads, the card
//                       tiers and the split's `propertyId` drop must follow (ticket 10).
//   plannerScenario     A saves a household plan and holds both Kestrel legs private at once;
//                       the planner compute asks, B's saved-plan and cash-flow reads and the
//                       muted "Not in shared plans" wire shape must follow (ticket 9).
//   leaveScenario       A leaves the household holding private data in one world and none in the
//                       other; B then reads, and writes on what A handed over.
import { createHash } from "node:crypto";
import {
  closeAccount,
  createAccount,
  createActivity,
  createPayee,
  createPayeeAlias,
  createTag,
  createTransaction,
  createTransferGroup,
  getTransaction,
  hideTransactionName,
  recordBalanceSnapshot,
  type SplitRow,
  setSplitField,
  setSplitTags,
  type TransactionRow,
  type UseCaseContext,
  updateTransaction,
  write,
} from "@pangolin/app";
import type { Who, World } from "./privacy-harness.ts";

/** The two things the paired worlds differ in: a name, a payee, a private-era description. */
export type Flavour = "one" | "two";

/** One request or refusal in a scenario, as the client saw it. */
export interface Step {
  readonly name: string;
  readonly who: Who;
  readonly status: number;
  readonly text: string;
}

/** What B may read at a checkpoint: GET paths and the ids of transactions to read in the repo. */
export interface View {
  readonly paths: readonly string[];
  readonly transactionIds: readonly string[];
}

/** Called at each checkpoint; the suite records everything B can read there. */
export type Observe = (checkpoint: string, view: View) => Promise<void>;

async function step(
  world: World,
  log: Step[],
  who: Who,
  name: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Step> {
  const res = await world.request(who, method, path, body);
  const done = { name, who, status: res.status, text: res.text };
  log.push(done);
  return done;
}

/** The world's current instant as the stored timestamp text (milliseconds, UTC). */
const stamp = (ctx: UseCaseContext): string =>
  ctx.clock.now().toString({ fractionalSecondDigits: 3 });

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A day `days` after the world's today, `YYYY-MM-DD`. */
const after = (world: World, days: number): string => world.clock.today().add({ days }).toString();

const POSTED = "2026-07-11";
/** The month around `POSTED` that the report reads of the hidden-name scenario cover. */
const REPORT_RANGE = "from=2026-07-01&to=2026-07-31";

// ------------------------------------------------------------------------------------ hidden

export interface HiddenIds {
  readonly accountId: string;
  readonly transactionId: string;
  readonly payeeId: string;
  readonly description: string;
  readonly externalId: string;
  readonly fingerprint: string;
}

export interface HiddenRun {
  readonly ids: HiddenIds;
  readonly steps: Step[];
}

/**
 * A creates a joint account and puts an imported transaction on it, with a payee and a v1
 * fingerprint that hashes the description, then hides its name from B. The two flavours differ in
 * the description, the payee and the external ID, nothing else. Rows of unusual shape are planted
 * in the audit log beside it (a bare string, an array, an object with no name keys), for the
 * read's fail-closed paths. B then reads it, and edits, splits, tags and deletes it; the
 * checkpoints are before and after.
 */
export async function hiddenNameScenario(
  world: World,
  flavour: Flavour,
  observe: Observe,
): Promise<HiddenRun> {
  const a = world.ctx("a");
  const b = world.ctx("b");
  const steps: Step[] = [];
  const payees = {
    one: createPayee(b, { name: "Hidden probe payee one" }),
    two: createPayee(b, { name: "Hidden probe payee two" }),
  };
  const accountId = createAccount(a, {
    name: "Hidden probe joint",
    type: "transaction",
    currency: "AUD",
    isPrivate: false,
    owners: [
      { personId: world.people.a, shareBp: 5000 },
      { personId: world.people.b, shareBp: 5000 },
    ],
  });
  const description = `Hidden probe ${flavour} description`;
  const externalId = `BANK-HIDDEN-${flavour.toUpperCase()}`;
  const amountCents = -2500;
  const fingerprint = sha256(`${accountId}\n${POSTED}\n${amountCents}\n${description}`);
  const payeeId = payees[flavour].id;
  const transactionId = a.newId<"Transaction">();
  write(a, (tx, audit) => {
    const at = stamp(a);
    const row: TransactionRow = {
      id: transactionId,
      accountId,
      postedOn: POSTED,
      amountCents,
      descriptionRaw: description,
      payeeId,
      status: "posted",
      externalId,
      fingerprint,
      fingerprintVersion: 1,
      importId: "import-probe",
      performedBy: null,
      transferGroupId: null,
      needsReview: false,
      isHidden: false,
      nameHiddenBy: null,
      nameHiddenUntil: null,
      notes: null,
      createdAt: at,
      updatedAt: at,
    };
    const split: SplitRow = {
      id: a.newId<"Split">(),
      transactionId,
      amountCents,
      categoryId: null,
      activityId: null,
      beneficiary: "shared",
      propertyId: null,
      taxCategoryId: null,
      deductibleBp: null,
      memo: null,
      categorySource: null,
      activitySource: null,
      taxCategorySource: null,
      beneficiarySource: null,
      deductibleBpSource: null,
      createdAt: at,
      updatedAt: at,
    };
    tx.transactions.insert(row, [split]);
    audit({
      entity: "transaction",
      entityId: row.id,
      accountId,
      action: "create",
      before: null,
      after: { ...row, splits: [split] },
    });
  });
  hideTransactionName(a, { id: transactionId, until: after(world, 90) });
  plantAuditRows(world, { accountId, transactionId, description });

  const ids: HiddenIds = {
    accountId,
    transactionId,
    payeeId,
    description,
    externalId,
    fingerprint,
  };
  const path = `/api/ledger/transactions/${transactionId}`;
  const view: View = {
    paths: [
      "/api/ledger/transactions",
      path,
      "/api/classify/payees",
      // The report core over the row's month: the hidden row's payee must be B's null payee.
      `/api/reports/merchants?${REPORT_RANGE}&flow=expense`,
      `/api/reports/pnl?${REPORT_RANGE}&by=category`,
      `/api/reports/spending?${REPORT_RANGE}&by=group`,
      `/api/reports/leaks?${REPORT_RANGE}`,
    ],
    transactionIds: [transactionId],
  };
  await observe("hidden row, before B writes", view);

  // B's writes on the hidden row: the same outcome in both worlds, and nothing it answers differs.
  world.startRequestIds();
  await step(world, steps, "b", "B edits the notes", "PATCH", path, { notes: "B note" });
  const split = await step(world, steps, "b", "B splits it", "PUT", `${path}/splits`, {
    splits: [{ amountCents: -1500 }, { amountCents: -1000 }],
  });
  if (split.status !== 200) {
    throw new Error(`B's split of the hidden row answered ${split.status}: ${split.text}`);
  }
  const splitId = (JSON.parse(split.text) as { transaction: { splits: { id: string }[] } })
    .transaction.splits[0]?.id as string;
  await step(world, steps, "b", "B sets a category", "PATCH", `${path}/splits/${splitId}`, {
    field: "category",
    value: world.ok("category"),
  });
  await step(world, steps, "b", "B tags a split", "PUT", `${path}/splits/${splitId}/tags`, {
    tagIds: [world.ok("tag")],
  });
  await observe("hidden row, after B's edits", view);
  await step(world, steps, "b", "B deletes it", "DELETE", path);
  await observe("hidden row, after B's delete", view);
  return { ids, steps };
}

/**
 * Audit rows of a shape the real use cases never write, all about the hidden transaction. The
 * table's own check refuses text that is not JSON, so these are the odd JSON the read must still
 * fail closed on.
 */
function plantAuditRows(
  world: World,
  row: { accountId: string; transactionId: string; description: string },
): void {
  const a = world.ctx("a");
  const { accountId, transactionId, description } = row;
  // A bare string and an array that hold the description: valid JSON that SQL passes through.
  // An object with none of the name keys: the read must not add one.
  for (const after of [description, [description], { unrelated: 1 }]) {
    write(a, (_tx, audit) =>
      audit({
        entity: "transaction",
        entityId: transactionId,
        accountId,
        action: "update",
        before: null,
        after,
      }),
    );
  }
}

// ------------------------------------------------------------------------------------ switch

export interface SwitchIds {
  /** A joint account whose owners change and whose hidden name must survive. */
  readonly joint: string;
  readonly hiddenTransaction: string;
  /** A's private account with a private-era history, made public. */
  readonly privateAccount: string;
  /** A's public account made private and public again. */
  readonly flipped: string;
  readonly flippedTransaction: string;
  /** A's second transaction on the flipped account, made in its private era. */
  readonly privateEraTransaction: string;
  /** A's private activity (owner-scoped, with a private origin account). */
  readonly activity: string;
}

export interface SwitchRun {
  readonly ids: SwitchIds;
  readonly steps: Step[];
}

/**
 * Owner changes and privacy switches. The worlds differ in the description a private account's
 * transaction had in its private era and in the one a joint account's hidden transaction carries;
 * both end the same, so B reads the same whatever they were.
 *
 *   joint     B strips A from a joint account A hid a name on, A's takeover back is refused, A
 *             rejoins, leaves, joins again and is removed again, B makes it private and public
 *             again: the name stays hidden throughout
 *   private   A's private account uses a private activity, so making it public is refused; it
 *             goes public once the activity is cleared, and its private-era audit rows stay A's
 *   public    A's public account refuses a private activity on its split and B's hiding of a name
 *             on a row of an account B does not own, refuses to go private while a split is
 *             shared, goes private and public again, and its joint-era rows stay B's to read
 */
export async function switchScenario(
  world: World,
  flavour: Flavour,
  observe: Observe,
): Promise<SwitchRun> {
  const a = world.ctx("a");
  const steps: Step[] = [];
  const A = world.people.a;
  const B = world.people.b;
  const account = (
    name: string,
    isPrivate: boolean,
    owners: { personId: string; shareBp: number }[],
  ) => createAccount(a, { name, type: "transaction", currency: "AUD", isPrivate, owners });
  const firstSplit = (id: string) => getTransaction(a, { id }).splits[0]?.id as string;
  const privacy = (_id: string, isPrivate: boolean) => ({ isPrivate });

  // A joint account with a transaction whose name A hides.
  const joint = account("Switch probe joint", false, [
    { personId: A, shareBp: 5000 },
    { personId: B, shareBp: 5000 },
  ]);
  const hidden = createTransaction(a, {
    accountId: joint,
    postedOn: POSTED,
    amountCents: -1200,
    description: `Switch probe ${flavour} hidden`,
  });
  const hiddenSplit = firstSplit(hidden);
  hideTransactionName(a, { id: hidden, until: after(world, 90) });

  // A private account, a private activity of A's and a transaction that uses it.
  const privateAccount = account("Switch probe private", true, [{ personId: A, shareBp: 10_000 }]);
  const activity = createActivity(a, {
    name: "Switch probe private activity",
    originAccountId: privateAccount,
  });
  const privateTxn = createTransaction(a, {
    accountId: privateAccount,
    postedOn: POSTED,
    amountCents: -600,
    description: `Switch probe ${flavour} private era`,
  });
  const privateSplit = firstSplit(privateTxn);
  setSplitField(a, {
    transactionId: privateTxn,
    splitId: privateSplit,
    field: "activity",
    value: activity.id,
  });

  // A public account A owns alone, with a shared transaction.
  const flipped = account("Switch probe public", false, [{ personId: A, shareBp: 10_000 }]);
  const flippedTxn = createTransaction(a, {
    accountId: flipped,
    postedOn: POSTED,
    amountCents: -800,
    description: "Switch probe public one",
  });
  const flippedSplit = firstSplit(flippedTxn);

  const reads = (accounts: readonly string[], transactions: readonly string[]): View => ({
    paths: [
      "/api/accounts",
      "/api/ledger/transactions",
      ...accounts.flatMap((id) => [`/api/accounts/${id}`, `/api/accounts/${id}/balance`]),
      ...transactions.map((id) => `/api/ledger/transactions/${id}`),
    ],
    transactionIds: transactions,
  });
  const all = reads([joint, privateAccount, flipped], [hidden, privateTxn, flippedTxn]);
  const patch = (id: string, split: string) => `/api/ledger/transactions/${id}/splits/${split}`;

  // joint: the hiding outlives an owner change and both switches.
  await observe("start", all);
  world.startRequestIds();
  const owners = (...people: [string, number][]) => ({
    owners: people.map(([personId, shareBp]) => ({ personId, shareBp })),
  });
  const jointPath = `/api/accounts/${joint}`;
  await step(
    world,
    steps,
    "b",
    "B strips A from the joint account",
    "PATCH",
    jointPath,
    owners([B, 10_000]),
  );
  await observe("A removed", all);
  await step(world, steps, "a", "A tries to take it back", "PATCH", jointPath, owners([A, 10_000]));
  await observe("A's takeover refused", all);
  await step(world, steps, "a", "A rejoins it", "POST", `${jointPath}/rejoin`, {});
  await observe("A rejoined", all);
  await step(
    world,
    steps,
    "a",
    "A removes themself from it",
    "PATCH",
    jointPath,
    owners([B, 10_000]),
  );
  await step(
    world,
    steps,
    "a",
    "A joins it again",
    "PATCH",
    jointPath,
    owners([B, 5000], [A, 5000]),
  );
  await step(world, steps, "b", "B removes A again", "PATCH", jointPath, owners([B, 10_000]));
  await step(world, steps, "b", "B takes the split", "PATCH", patch(hidden, hiddenSplit), {
    field: "beneficiary",
    value: B,
  });
  await step(
    world,
    steps,
    "b",
    "B makes it private",
    "POST",
    `/api/accounts/${joint}/privacy`,
    privacy(joint, true),
  );
  await observe("joint account private", all);
  await step(
    world,
    steps,
    "b",
    "B makes it public",
    "POST",
    `/api/accounts/${joint}/privacy`,
    privacy(joint, false),
  );
  await observe("joint account public again", all);

  // private: owner-scoped references stop the switch; private-era history stays A's.
  await step(
    world,
    steps,
    "a",
    "A makes the private account public while it uses a private activity",
    "POST",
    `/api/accounts/${privateAccount}/privacy`,
    privacy(privateAccount, false),
  );
  await observe("private account refused", all);
  updateTransaction(a, { id: privateTxn, description: "Switch probe edited" });
  await step(world, steps, "a", "A clears the activity", "PATCH", patch(privateTxn, privateSplit), {
    field: "activity",
    value: null,
  });
  await step(
    world,
    steps,
    "a",
    "A makes the private account public",
    "POST",
    `/api/accounts/${privateAccount}/privacy`,
    privacy(privateAccount, false),
  );
  await observe("private account public", all);

  // public: the guards on the account A owns alone, then a private era in the middle of its life.
  await step(
    world,
    steps,
    "a",
    "A puts a private activity on a public split",
    "PATCH",
    patch(flippedTxn, flippedSplit),
    {
      field: "activity",
      value: activity.id,
    },
  );
  await step(
    world,
    steps,
    "a",
    "A sets a private activity through setSplits",
    "PUT",
    `/api/ledger/transactions/${flippedTxn}/splits`,
    {
      splits: [{ amountCents: -800, activityId: activity.id }],
    },
  );
  await step(
    world,
    steps,
    "b",
    "B hides a name on an account B does not own",
    "PUT",
    `/api/ledger/transactions/${flippedTxn}/name-hidden`,
    {},
  );
  await observe("public account refused", all);
  await step(
    world,
    steps,
    "a",
    "A makes it private while a split is shared",
    "POST",
    `/api/accounts/${flipped}/privacy`,
    privacy(flipped, true),
  );
  await step(
    world,
    steps,
    "a",
    "A gives the split to B",
    "PATCH",
    patch(flippedTxn, flippedSplit),
    {
      field: "beneficiary",
      value: B,
    },
  );
  await step(
    world,
    steps,
    "a",
    "A makes it private while a split is B's",
    "POST",
    `/api/accounts/${flipped}/privacy`,
    privacy(flipped, true),
  );
  await step(world, steps, "a", "A takes the split", "PATCH", patch(flippedTxn, flippedSplit), {
    field: "beneficiary",
    value: A,
  });
  await step(
    world,
    steps,
    "a",
    "A makes it private",
    "POST",
    `/api/accounts/${flipped}/privacy`,
    privacy(flipped, true),
  );
  const second = createTransaction(a, {
    accountId: flipped,
    postedOn: POSTED,
    amountCents: -400,
    description: `Switch probe ${flavour} private era two`,
  });
  updateTransaction(a, { id: second, description: "Switch probe edited two" });
  await observe("public account private", reads([flipped], [flippedTxn]));
  await step(
    world,
    steps,
    "a",
    "A makes it public",
    "POST",
    `/api/accounts/${flipped}/privacy`,
    privacy(flipped, false),
  );
  await observe(
    "public account public again",
    reads([joint, privateAccount, flipped], [hidden, privateTxn, flippedTxn, second]),
  );
  const ids: SwitchIds = {
    joint,
    hiddenTransaction: hidden,
    privateAccount,
    flipped,
    flippedTransaction: flippedTxn,
    privateEraTransaction: second,
    activity: activity.id,
  };
  return { ids, steps };
}

// ------------------------------------------------------------------------------------ kestrel

export interface KestrelIds {
  /** The seeded investment property: its value account, its loan account, the row itself. */
  readonly valueAccount: string;
  readonly loanAccount: string;
  readonly property: string;
  /** A rent row (on the value account) and a repayment row (on the loan account). */
  readonly rentTransaction: string;
  readonly repaymentTransaction: string;
}

export interface KestrelRun {
  readonly ids: KestrelIds;
  readonly steps: Step[];
}

/**
 * The property row and the two accounts and transactions the scenario flips, found through the
 * scoped repositories (no raw SQL: the read rule), throwing when the seed stops matching.
 */
function kestrelRows(world: World, a: UseCaseContext) {
  const today = world.clock.today().toString();
  return a.uow.read((repos) => {
    const account = (name: string): string => {
      const found = repos.accounts.list(a.viewer).find((row) => row.name === name);
      if (found === undefined) throw new Error(`Kestrel scenario: no account ${name}`);
      return found.id;
    };
    const property = repos.properties
      .listVisible(a.viewer)
      .find((row) => row.name === "Kestrel Lane");
    if (property === undefined) throw new Error("Kestrel scenario: no property Kestrel Lane");
    const transaction = (accountId: string, description: string): string => {
      const found = repos.transactions
        .listVisible(a.viewer, today)
        .filter((row) => row.accountId === accountId && row.descriptionRaw === description)
        .sort((x, y) => (x.id < y.id ? -1 : 1));
      const id = found[0]?.id;
      if (id === undefined) {
        throw new Error(`Kestrel scenario: no ${description} on ${accountId}`);
      }
      return id;
    };
    const valueAccount = account("Investment property");
    const loanAccount = account("Investment property loan");
    return {
      valueAccount,
      loanAccount,
      property: property.id,
      rentTransaction: transaction(valueAccount, "Rent received"),
      repaymentTransaction: transaction(loanAccount, "Repayment received"),
    };
  });
}

/** What B reads at every Kestrel checkpoint: the property's own routes and both accounts' legs. */
export const kestrelView = (ids: KestrelIds): View => ({
  paths: [
    "/api/properties",
    `/api/accounts/${ids.valueAccount}/property`,
    `/api/accounts/${ids.loanAccount}/property`,
    `/api/accounts/${ids.loanAccount}/loan-schedule`,
    `/api/ledger/transactions/${ids.rentTransaction}`,
    `/api/ledger/transactions/${ids.repaymentTransaction}`,
  ],
  transactionIds: [ids.rentTransaction, ids.repaymentTransaction],
});

/**
 * The seeded investment property (Kestrel Lane) taken apart and put back: A flips the value
 * account private and back, then the loan account private and back — each leg hiding the property
 * from B through one AD-22 leg while the other account stays readable — and last hands the loan
 * account's ownership to B and takes it back. The two worlds differ only in the private-era edit
 * A makes to a repayment description while the loan account is private (restored before the flip
 * back, so its audit rows are scoped to A and the row reads its original text again).
 *
 * While a leg is hidden, B keeps the visible account's reads: the property paths answer
 * `{linked:false}`, the card is gone from `/api/properties`, and the still-visible transactions'
 * splits drop their `propertyId` — the flag `redact` renders as absence. Ownership of the property
 * follows the value account alone, so the transfer checkpoints must read like the start.
 */
export async function kestrelScenario(
  world: World,
  flavour: Flavour,
  observe: Observe,
): Promise<KestrelRun> {
  const a = world.ctx("a");
  const A = world.people.a;
  const B = world.people.b;
  const steps: Step[] = [];

  const { valueAccount, loanAccount, property, rentTransaction, repaymentTransaction } =
    kestrelRows(world, a);

  const view = kestrelView({
    valueAccount,
    loanAccount,
    property,
    rentTransaction,
    repaymentTransaction,
  });
  const privacy = (isPrivate: boolean) => ({ isPrivate });
  const owners = (...people: [string, number][]) => ({
    owners: people.map(([personId, shareBp]) => ({ personId, shareBp })),
  });

  await observe("start", view);
  world.startRequestIds();

  // The value-account leg: B loses the value account and everything on it; the loan account's
  // property read says `{linked:false}` and its repayment splits lose the link.
  await step(
    world,
    steps,
    "a",
    "A makes the value account private",
    "POST",
    `/api/accounts/${valueAccount}/privacy`,
    privacy(true),
  );
  await observe("value account private", view);
  await step(
    world,
    steps,
    "a",
    "A makes the value account public",
    "POST",
    `/api/accounts/${valueAccount}/privacy`,
    privacy(false),
  );
  await observe("value account public again", view);

  // The loan-account leg, mirrored: while it is private A edits a repayment description and puts
  // the original text back, so the flip back scopes both audit rows to A and B's reads never move.
  await step(
    world,
    steps,
    "a",
    "A makes the loan account private",
    "POST",
    `/api/accounts/${loanAccount}/privacy`,
    privacy(true),
  );
  updateTransaction(a, {
    id: repaymentTransaction,
    description: `Kestrel ${flavour} private-era note`,
  });
  updateTransaction(a, { id: repaymentTransaction, description: "Repayment received" });
  await observe("loan account private", view);
  await step(
    world,
    steps,
    "a",
    "A makes the loan account public",
    "POST",
    `/api/accounts/${loanAccount}/privacy`,
    privacy(false),
  );
  await observe("loan account public again", view);

  // Ownership: the loan account's owners move A→B→A; the property belongs to the value account,
  // so every B read here must match the start checkpoint byte for byte.
  await step(
    world,
    steps,
    "a",
    "A hands the loan account to B",
    "PATCH",
    `/api/accounts/${loanAccount}`,
    owners([B, 10_000]),
  );
  await observe("loan account B's", view);
  await step(
    world,
    steps,
    "b",
    "B hands the loan account back to A",
    "PATCH",
    `/api/accounts/${loanAccount}`,
    owners([A, 10_000]),
  );
  await observe("loan account A's again", view);

  return {
    ids: { valueAccount, loanAccount, property, rentTransaction, repaymentTransaction },
    steps,
  };
}

// ------------------------------------------------------------------------------------ planner

/** The planner scenario flips exactly the Kestrel rows. */
export type PlannerIds = KestrelIds;

export interface PlannerRun {
  readonly ids: PlannerIds;
  readonly steps: Step[];
}

/**
 * The compute ask (HB-10): the manifest's sample body (`route-manifest.ts`, the same assumption
 * chips and scenario cards it registers) with its `properties` swapped for the Kestrel equity
 * pick. The pick is a shared-scope read while the property is public, and names nothing while it
 * is private — the two asks then differ only in the response's viewer-dependent `properties` view.
 */
const plannerAsk = (property: string) => ({
  annualRatePercent: "6.09",
  termYears: 30,
  bufferPercentagePoints: "3",
  livingExpensesMonthlyCents: 1_400_000,
  rentIncludedPercent: "80",
  cardRatePercentPerMonth: "3.8",
  dtiMultiple: "6",
  scenarios: [
    { name: "A", annualRatePercent: "6.09", termYears: 30 },
    { name: "B", annualRatePercent: "6.59", termYears: 30, rateVariabilityPercent: "1" },
  ],
  properties: [{ id: property, choice: "equity" }],
});

/**
 * The planner routes over a property one partner hid (ticket 9, AD-28/HB-10): A saves a
 * household plan — a shared row (AD-28), its name deliberately flavour-free so B's replayed
 * `GET /api/planning/home-plans` stays byte-identical across the worlds — and B asks the
 * borrowing hero naming the shared Kestrel Lane. Then A flips the value and loan accounts
 * private *together*, the state `kestrelScenario` never holds: Kestrel leaves the shared scope
 * (AD-22). B asks again naming the hidden id — silently ignored, no row, not 404 — and A's
 * identical ask answers with the same figures plus the muted `{id, name, muted: true}` wire
 * shape last in `properties`. The worlds differ only in the flavour note A writes and erases on
 * a repayment while both legs are private (restored before the checkpoint, its audit scoped to
 * A), and A flips both legs back before the last one.
 */
export async function plannerScenario(
  world: World,
  flavour: Flavour,
  observe: Observe,
): Promise<PlannerRun> {
  const a = world.ctx("a");
  const steps: Step[] = [];

  const ids = kestrelRows(world, a);
  const view = kestrelView(ids);
  const privacy = (isPrivate: boolean) => ({ isPrivate });
  const ask = plannerAsk(ids.property);

  await observe("start", view);
  world.startRequestIds();

  // The save body types its own take-home (the manifest's sample shape): typed literals only,
  // no ids — the minted plan row rides `startRequestIds()` and masks by order.
  await step(world, steps, "a", "A saves the household plan", "POST", "/api/planning/home-plans", {
    name: "Planner parity",
    inputs: { takeHomeFortnightlyCents: 705_000, termYears: 30, annualRatePercent: "6.5" },
  });
  await observe("plan saved", view);

  // Kestrel shared: B's equity pick folds the shared card's figures, identical in both worlds.
  await step(
    world,
    steps,
    "b",
    "B asks naming the shared Kestrel",
    "POST",
    "/api/planning/home-buying",
    ask,
  );

  // Both legs private at once: the property leaves the shared scope, its card, rate and limits
  // leave every planner figure, and the transactions on both accounts go dark for B.
  await step(
    world,
    steps,
    "a",
    "A makes the value account private",
    "POST",
    `/api/accounts/${ids.valueAccount}/privacy`,
    privacy(true),
  );
  await step(
    world,
    steps,
    "a",
    "A makes the loan account private",
    "POST",
    `/api/accounts/${ids.loanAccount}/privacy`,
    privacy(true),
  );
  updateTransaction(a, {
    id: ids.repaymentTransaction,
    description: `Kestrel ${flavour} private-era note`,
  });
  updateTransaction(a, { id: ids.repaymentTransaction, description: "Repayment received" });
  await observe("loan and property private", view);

  // The hidden id names nothing and feeds nothing for B; the owner's same ask moves no figure
  // either — the muted wire shape is all the privacy adds, and it is the response's only
  // viewer-dependent byte.
  await step(
    world,
    steps,
    "b",
    "B asks naming the hidden Kestrel",
    "POST",
    "/api/planning/home-buying",
    ask,
  );
  await step(
    world,
    steps,
    "a",
    "A asks naming its own private Kestrel",
    "POST",
    "/api/planning/home-buying",
    ask,
  );

  await step(
    world,
    steps,
    "a",
    "A makes the value account public",
    "POST",
    `/api/accounts/${ids.valueAccount}/privacy`,
    privacy(false),
  );
  await step(
    world,
    steps,
    "a",
    "A makes the loan account public",
    "POST",
    `/api/accounts/${ids.loanAccount}/privacy`,
    privacy(false),
  );
  await observe("loan and property public again", view);

  return { ids, steps };
}

// ------------------------------------------------------------------------------------ leave

export interface LeaveIds {
  /** A joint account A owned with B, and a transaction whose name A hid from B. */
  readonly joint: string;
  readonly hidden: string;
  /** A public account A owned alone, which passes to B. */
  readonly sole: string;
  readonly soleTransaction: string;
  /** A's private data, in flavour "one" only: accounts, scoped rows and an entry in a closed one. */
  readonly privateAccounts: readonly string[];
  readonly privateTransactions: readonly string[];
  readonly payee: string | undefined;
  readonly tag: string | undefined;
  readonly activity: string | undefined;
  readonly alias: string | undefined;
}

export interface LeaveRun {
  readonly ids: LeaveIds;
  readonly steps: Step[];
}

/** The description of the transaction A hides on the joint account, whatever the flavour. */
export const LEAVE_HIDDEN_NAME = "Leave probe hidden name";

/**
 * A leaves the household. Both worlds have the shared data first (a joint account with a
 * transaction whose name A hid from B, a public account A owns alone with an entry); flavour
 * "one" then gives A private data on top: private accounts (one closed, with a balance snapshot
 * and a transfer between them), an owner-scoped payee, alias, tag and activity used on an entry's
 * split, and review items. Flavour "two" gives A none. A then leaves through the real HTTP app,
 * and B reads and writes on what A handed over. B reads the same bytes in both worlds at every
 * checkpoint, the lifted hiding included: nothing says what A held.
 */
export async function leaveScenario(
  world: World,
  flavour: Flavour,
  observe: Observe,
): Promise<LeaveRun> {
  const a = world.ctx("a");
  const steps: Step[] = [];
  const A = world.people.a;
  const B = world.people.b;

  // Shared data first, so its ids are the same in both worlds whatever A holds privately.
  const joint = createAccount(a, {
    name: "Leave probe joint",
    type: "transaction",
    currency: "AUD",
    isPrivate: false,
    owners: [
      { personId: A, shareBp: 5000 },
      { personId: B, shareBp: 5000 },
    ],
  });
  const hidden = createTransaction(a, {
    accountId: joint,
    postedOn: POSTED,
    amountCents: -1200,
    description: LEAVE_HIDDEN_NAME,
  });
  hideTransactionName(a, { id: hidden, until: after(world, 90) });
  const sole = createAccount(a, {
    name: "Leave probe sole",
    type: "transaction",
    currency: "AUD",
    isPrivate: false,
    owners: [{ personId: A, shareBp: 10_000 }],
  });
  const soleTransaction = createTransaction(a, {
    accountId: sole,
    postedOn: POSTED,
    amountCents: -800,
    description: "Leave probe sole entry",
  });

  // A's private data, in one world only.
  const privateAccounts: string[] = [];
  const privateTransactions: string[] = [];
  let scoped: { payee: string; tag: string; activity: string; alias: string } | undefined;
  if (flavour === "one") {
    const priv = (name: string) =>
      createAccount(a, {
        name,
        type: "transaction",
        currency: "AUD",
        isPrivate: true,
        owners: [{ personId: A, shareBp: 10_000 }],
      });
    const cash = priv("Leave probe private cash");
    const closed = priv("Leave probe private closed");
    privateAccounts.push(cash, closed);
    const payee = createPayee(a, { name: "Leave probe payee", originAccountId: cash });
    const alias = createPayeeAlias(a, {
      payeeId: payee.id,
      pattern: "LEAVE PROBE PAYEE",
      matchKind: "contains",
      originAccountId: cash,
    });
    const tag = createTag(a, { name: "Leave probe tag", originAccountId: cash });
    const activity = createActivity(a, { name: "Leave probe trip", originAccountId: cash });
    scoped = { payee: payee.id, tag: tag.id, activity: activity.id, alias: alias.id };
    const line = (accountId: string, amountCents: number, description: string, payeeId?: string) =>
      createTransaction(a, {
        accountId,
        postedOn: POSTED,
        amountCents,
        description,
        ...(payeeId === undefined ? {} : { payeeId }),
      });
    const out = line(cash, -4200, "Leave probe secret out", payee.id);
    const into = line(closed, 4200, "Leave probe secret in");
    privateTransactions.push(out, into);
    const split = getTransaction(a, { id: out }).splits[0]?.id as string;
    setSplitTags(a, { transactionId: out, splitId: split, tagIds: [tag.id] });
    setSplitField(a, { transactionId: out, splitId: split, field: "activity", value: activity.id });
    createTransferGroup(a, { transactionIds: [out, into] });
    recordBalanceSnapshot(a, { accountId: cash, asOf: "2026-07-01", balanceCents: 99_900 });
    closeAccount(a, { id: closed, closedOn: POSTED });
  }

  const reads = (): View => ({
    paths: [
      "/api/accounts",
      "/api/ledger/transactions",
      "/api/classify/payees",
      "/api/classify/tags",
      "/api/classify/activities",
      "/api/classify/payees/aliases",
      ...[joint, sole].flatMap((id) => [`/api/accounts/${id}`, `/api/accounts/${id}/balance`]),
      ...[hidden, soleTransaction].map((id) => `/api/ledger/transactions/${id}`),
    ],
    transactionIds: [hidden, soleTransaction],
  });
  await observe("before A leaves", reads());

  // A's own request: the ids it mints are the same in both worlds, whatever A held.
  world.startRequestIds();
  await step(world, steps, "a", "A leaves", "POST", "/api/accounts/leave-household", {
    confirm: true,
  });
  await observe("after A left", reads());

  // B on what A handed over: the same answer in both worlds.
  const joined = `/api/accounts/${joint}`;
  await step(world, steps, "b", "B renames the joint account", "PATCH", joined, {
    name: "Leave probe renamed",
  });
  await step(
    world,
    steps,
    "b",
    "B edits the formerly hidden entry",
    "PATCH",
    `/api/ledger/transactions/${hidden}`,
    { notes: "B note" },
  );
  await step(
    world,
    steps,
    "b",
    "B closes the account A owned alone",
    "POST",
    `/api/accounts/${sole}/close`,
    {},
  );
  await step(world, steps, "a", "A tries again", "POST", "/api/accounts/leave-household", {
    confirm: true,
  });
  await observe("after B's writes", reads());
  const ids: LeaveIds = {
    joint,
    hidden,
    sole,
    soleTransaction,
    privateAccounts,
    privateTransactions,
    payee: scoped?.payee,
    tag: scoped?.tag,
    activity: scoped?.activity,
    alias: scoped?.alias,
  };
  return { ids, steps };
}
