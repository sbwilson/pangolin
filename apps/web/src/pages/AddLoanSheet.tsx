// The "Add loan by hand" sheet (story 14.5): a home loan typed from a statement — name,
// lender, type, rate, term, start, what is owed at the start, and the repayment with its
// cadence — plus who owns it. Modelled on AccountSheet: native inputs, the same owners
// fieldset, and the server's refusal shown in its own words. A save answers 201 and the
// page refreshes and opens the loan detail, whose schedule the entered terms imply.
import { useId, useState } from "react";
import { type AccountView, addLoanByHand, type Me } from "../api.ts";
import { Button } from "../components/ui/button.tsx";
import { DateInput } from "../components/ui/date-input.tsx";
import { INPUT_CLASS_RING } from "../components/ui/input-class.ts";
import { NativeSelect } from "../components/ui/select.tsx";
import { Sheet } from "../components/ui/sheet.tsx";
import { parseCents } from "../lib/money.ts";
import { LOAN_TYPE_LABEL } from "./LoanSection.tsx";

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : "Something went wrong";

/** A plain decimal string, the shape the server's `ratePercentInput` accepts. */
const RATE_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/** One owner row of the form: whether they own it and their share as typed (a percentage). */
interface OwnerDraft {
  on: boolean;
  share: string;
}

interface Candidate {
  readonly personId: string;
  readonly name: string;
}

type Drafts = Record<string, OwnerDraft>;

/** Even shares across the owners switched on: one owner has all, two split it. */
function withEvenShares(drafts: Drafts): Drafts {
  const on = Object.entries(drafts).filter(([, d]) => d.on).length;
  const share = on === 1 ? "100" : on === 2 ? "50" : "";
  return Object.fromEntries(
    Object.entries(drafts).map(([id, d]) => [id, { on: d.on, share: d.on ? share : "" }]),
  );
}

/** A refusal's message, verbatim — the server's own words, as AccountSheet shows them. */
function Refusal({ error }: { error: unknown }) {
  return (
    <div role="alert" className="mt-2 text-sm text-destructive">
      <p className="m-0">{messageOf(error)}</p>
    </div>
  );
}

/**
 * The add-a-loan sheet: ten entered fields (name, lender, type, rate, term, start, balance
 * at start, repayment, cadence, owners) and nothing else — the comparison rate, the extras
 * cap and privacy stay unset and are edited later in AccountSheet. The client checks mirror
 * the use case's zod; the server keeps every rule and refuses atomically.
 */
export function AddLoanSheet({
  me,
  onAdded,
  onClose,
}: {
  me: Me;
  /** Called with the created account, so the page can refresh and open its detail. */
  onAdded: (account: AccountView) => void;
  onClose: () => void;
}) {
  const ids = {
    name: useId(),
    lender: useId(),
    loanType: useId(),
    rate: useId(),
    term: useId(),
    start: useId(),
    balance: useId(),
    repayment: useId(),
    cadence: useId(),
  };
  const candidates: Candidate[] = [
    { personId: me.personId, name: me.displayName },
    ...(me.partner === null
      ? []
      : [{ personId: me.partner.personId, name: me.partner.displayName }]),
  ];
  const [name, setName] = useState("");
  const [lender, setLender] = useState("");
  const [loanType, setLoanType] = useState("principal_and_interest");
  const [rate, setRate] = useState("");
  const [term, setTerm] = useState("");
  const [startOn, setStartOn] = useState("");
  const [balanceText, setBalanceText] = useState("");
  const [repaymentText, setRepaymentText] = useState("");
  const [cadence, setCadence] = useState("monthly");
  const [drafts, setDrafts] = useState<Drafts>(() =>
    Object.fromEntries(
      candidates.map((c) => [
        c.personId,
        { on: c.personId === me.personId, share: c.personId === me.personId ? "100" : "" },
      ]),
    ),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const setOwner = (personId: string, change: Partial<OwnerDraft>, even: boolean) =>
    setDrafts((prev) => {
      const next = { ...prev, [personId]: { ...(prev[personId] as OwnerDraft), ...change } };
      return even ? withEvenShares(next) : next;
    });

  const owners = (): { personId: string; shareBp: number }[] | string => {
    const picked: { personId: string; shareBp: number }[] = [];
    for (const c of candidates) {
      const draft = drafts[c.personId];
      if (draft?.on !== true) continue;
      const shareBp = parseCents(draft.share);
      if (shareBp === undefined || shareBp <= 0) {
        return "Enter each share as a percentage, like 60";
      }
      picked.push({ personId: c.personId, shareBp });
    }
    if (picked.length === 0) return "An account needs an owner";
    if (picked.reduce((sum, owner) => sum + owner.shareBp, 0) !== 10_000) {
      return "Owner shares must add up to 100%";
    }
    return picked;
  };

  const save = async () => {
    setError(null);
    const trimmedName = name.trim();
    if (trimmedName === "") {
      setError(new Error("Enter a name"));
      return;
    }
    const trimmedLender = lender.trim();
    if (trimmedLender === "") {
      setError(new Error("Enter the lender"));
      return;
    }
    const trimmedRate = rate.trim();
    if (!RATE_RE.test(trimmedRate) || Number(trimmedRate) < 0) {
      setError(new Error("Expected a non-negative decimal-string percent"));
      return;
    }
    if (!/^\d+$/.test(term.trim())) {
      setError(new Error("Enter the term as a whole number of months"));
      return;
    }
    const termMonths = Number(term.trim());
    if (termMonths < 1 || termMonths > 1200) {
      setError(new Error("The term is between 1 and 1200 months"));
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startOn)) {
      setError(new Error("Expected a real YYYY-MM-DD date"));
      return;
    }
    const borrowedCents = parseCents(balanceText);
    if (borrowedCents === undefined || borrowedCents <= 0) {
      setError(new Error("Enter the balance at start as an amount to the cent, like 400000"));
      return;
    }
    const repaymentCents = parseCents(repaymentText);
    if (repaymentCents === undefined || repaymentCents <= 0) {
      setError(new Error("Enter the repayment as an amount to the cent, like 2865.75"));
      return;
    }
    const picked = owners();
    if (typeof picked === "string") {
      setError(new Error(picked));
      return;
    }
    setBusy(true);
    try {
      const account = await addLoanByHand({
        name: trimmedName,
        lender: trimmedLender,
        loanType,
        rate: trimmedRate,
        termMonths,
        startOn,
        borrowedCents,
        repaymentCents,
        repaymentCadence: cadence,
        owners: picked,
      });
      onAdded(account);
      onClose();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  const fieldClass = INPUT_CLASS_RING;

  return (
    <Sheet
      title="Add loan by hand"
      description="Enter the loan as you know it; Pangolin works out the schedule from it."
      onClose={onClose}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="m-0 text-sm" htmlFor={ids.name}>
          Name
          <input
            id={ids.name}
            className={fieldClass}
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="m-0 text-sm" htmlFor={ids.lender}>
          Lender
          <input
            id={ids.lender}
            className={fieldClass}
            value={lender}
            maxLength={120}
            onChange={(e) => setLender(e.target.value)}
          />
        </label>
        <label className="m-0 text-sm" htmlFor={ids.loanType}>
          Loan type
          <NativeSelect
            id={ids.loanType}
            value={loanType}
            onChange={(e) => setLoanType(e.target.value)}
          >
            {Object.entries(LOAN_TYPE_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </NativeSelect>
        </label>
        <label className="m-0 text-sm" htmlFor={ids.rate}>
          Rate (%)
          <input
            id={ids.rate}
            inputMode="decimal"
            className={fieldClass}
            value={rate}
            onChange={(e) => setRate(e.target.value)}
          />
        </label>
        <label className="m-0 text-sm" htmlFor={ids.term}>
          Term (months)
          <input
            id={ids.term}
            inputMode="numeric"
            className={fieldClass}
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
        </label>
        <label className="m-0 text-sm" htmlFor={ids.start}>
          Start
          <DateInput id={ids.start} value={startOn} onChange={(e) => setStartOn(e.target.value)} />
        </label>
        <label className="m-0 text-sm" htmlFor={ids.balance}>
          Balance at start
          <input
            id={ids.balance}
            inputMode="decimal"
            className={fieldClass}
            value={balanceText}
            onChange={(e) => setBalanceText(e.target.value)}
          />
        </label>
        <div className="flex items-start gap-2">
          <label className="m-0 flex-1 text-sm" htmlFor={ids.repayment}>
            Repayment
            <input
              id={ids.repayment}
              inputMode="decimal"
              className={fieldClass}
              value={repaymentText}
              onChange={(e) => setRepaymentText(e.target.value)}
            />
          </label>
          <label className="m-0 text-sm" htmlFor={ids.cadence}>
            every
            <NativeSelect
              id={ids.cadence}
              value={cadence}
              onChange={(e) => setCadence(e.target.value)}
            >
              <option value="weekly">week</option>
              <option value="fortnightly">fortnight</option>
              <option value="monthly">month</option>
            </NativeSelect>
          </label>
        </div>

        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-1 text-sm font-semibold">Owners</legend>
          {candidates.map((c) => {
            const draft = drafts[c.personId] as OwnerDraft;
            return (
              <div key={c.personId} className="flex items-center gap-2 text-sm">
                <label className="m-0 flex flex-1 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={draft.on}
                    onChange={(e) => setOwner(c.personId, { on: e.target.checked }, true)}
                  />
                  {c.name}
                </label>
                <div className="flex items-center gap-1">
                  <input
                    aria-label={`${c.name} share (%)`}
                    inputMode="decimal"
                    className="h-8 w-20 rounded-md border border-input bg-background px-2 text-right text-sm tabular-nums disabled:opacity-50"
                    value={draft.share}
                    disabled={!draft.on}
                    onChange={(e) => setOwner(c.personId, { share: e.target.value }, false)}
                  />
                  <span aria-hidden="true">%</span>
                </div>
              </div>
            );
          })}
        </fieldset>

        {error === null ? null : <Refusal error={error} />}
        <div className="flex justify-end gap-2">
          <Button type="submit" disabled={busy}>
            Add loan
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
