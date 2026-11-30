// The loan section on the account page (stories 14.1 + 14.2): a `home_loan`'s facts, worked
// from its terms and rate series by GET /api/accounts/:id/loan-schedule. Copy follows the Loan
// Detail screen (EXPERIENCE.md § Loan Detail, mockups/key-loan-detail.html): the header line,
// the "% repaid · next $Y on <date>" progress line, four KPI tiles, the estimate caption, and
// the interest entered off statements with its per-period split (14.2). Story 14.4 adds the
// two compute-only scenario cards — "What if I pay extra?" and "Your offset" — whose extras
// answer also redraws the chart line and the Paid off tile.
// A loan whose terms or starting rate are not recorded yet is offered the chance to add
// them — the server answers 200 with no schedule, so this is a message, never an error.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { lazy, type ReactNode, Suspense, useMemo, useState } from "react";
import {
  type AccountView,
  addLoanInterestEntry,
  deleteLoanInterestEntry,
  fetchAccount,
  fetchAccountProperty,
  fetchLoanSchedule,
  type LoanInterestEntryView,
  type LoanWhatIfScenario,
  type Me,
} from "../api.ts";
import { LoanOffsetCard } from "../components/LoanOffsetCard.tsx";
import { LoanWhatIfCard, type WhatIfValues } from "../components/LoanWhatIfCard.tsx";
import { OwnershipCard } from "../components/OwnershipCard.tsx";
import { useLoanWhatIf } from "../hooks/useLoanWhatIf.ts";
import { formatCents, formatWholeDollars, parseCents } from "../lib/money.ts";
import { fyLabel, monthsInFy } from "./PropertySection.tsx";

// echarts only loads when the balance and repayment cards actually render: it stays out of the
// entry graph and off the account page's critical path, as the net-worth trend does.
const LoanBalanceChart = lazy(() =>
  import("../components/LoanBalanceChart.tsx").then((m) => ({ default: m.LoanBalanceChart })),
);
const LoanRepaymentBars = lazy(() =>
  import("../components/LoanRepaymentBars.tsx").then((m) => ({ default: m.LoanRepaymentBars })),
);

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : "Something went wrong";

/** Loan type labels, shared with the "Add loan by hand" sheet (story 14.5). */
export const LOAN_TYPE_LABEL: Readonly<Record<string, string>> = {
  principal_and_interest: "Principal & interest",
  interest_only: "Interest only",
  line_of_credit: "Line of credit",
  other: "Loan",
};

/**
 * Story 14.6: while a rate-change proposal for this loan waits in Needs review, the section
 * says so under its header and links there. Ordinary set-aside rows never raise this line.
 */
function PendingRateChangeLine({ count }: { readonly count: number }) {
  if (count === 0) return null;
  return (
    <div className="mt-3 flex items-center gap-2.5 rounded-lg bg-warning-bg p-2.5 text-xs text-warning">
      <span className="flex size-4 shrink-0 items-center justify-center rounded-full border border-warning text-[10px] font-bold">
        !
      </span>
      <span className="font-medium">
        {count === 1 ? "A rate change" : `${count} rate changes`} from AI{" "}
        {count === 1 ? "waits" : "wait"} in Needs review.
      </span>
      <Link to="/review" className="ml-auto font-semibold underline hover:opacity-80">
        Open in Needs review
      </Link>
    </div>
  );
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** "Apr 2047" from `2047-04-15`. Dates are plain days, so no timezone is involved. */
function monthYear(isoDay: string): string {
  const [year, month] = isoDay.split("-");
  return `${MONTHS[Number(month) - 1]} ${year}`;
}

/** "16 Jul 2026" from `2026-07-16`. */
function dayMonthYear(isoDay: string): string {
  const [year, month, day] = isoDay.split("-");
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year}`;
}

/** The term in whole years, spoken: "30 years", "1 year". */
function termYears(months: number): string {
  const years = Math.max(1, Math.round(months / 12));
  return years === 1 ? "1 year" : `${years} years`;
}

/** Whole months from `today` to `payoffDate`, at least 1. */
function monthsUntil(payoffDate: string, today: string): number {
  const [py = 0, pm = 0] = payoffDate.split("-").map(Number);
  const [ty = 0, tm = 0] = today.split("-").map(Number);
  return Math.max(1, (py - ty) * 12 + (pm - tm));
}

function Tile({ title, value, note }: { title: string; value: ReactNode; note: string }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="text-xs font-medium text-muted-foreground">{title}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-foreground">{value}</div>
      <div className="mt-1 text-xs text-muted-foreground">{note}</div>
    </div>
  );
}

/** The account page's loan block: header line, progress line, four tiles, estimate caption. */
export function LoanSection({
  account,
  me,
  today,
}: {
  account: AccountView;
  me: Me;
  today: string;
}) {
  const schedule = useQuery({
    queryKey: ["accounts", "loan-schedule", account.id],
    queryFn: () => fetchLoanSchedule(account.id),
    retry: false,
  });
  // Story 14.4: the "What if I pay extra?" text is held here, not in the card, because the
  // answer also redraws the chart's thin line and the Paid off tile. Unparseable or zero
  // amounts ask nothing; the debounced hook does the asking.
  const [whatIfText, setWhatIfText] = useState<WhatIfValues>({
    extra: "",
    oneOff: "",
    oneOffDate: "",
  });
  const whatIfScenario = useMemo<LoanWhatIfScenario>(() => {
    const scenario: { extraPerPeriodCents?: number; oneOffCents?: number; oneOffDate?: string } =
      {};
    const extra = whatIfText.extra === "" ? undefined : parseCents(whatIfText.extra);
    if (extra !== undefined && extra > 0) scenario.extraPerPeriodCents = extra;
    const oneOff = whatIfText.oneOff === "" ? undefined : parseCents(whatIfText.oneOff);
    if (oneOff !== undefined && oneOff > 0) {
      scenario.oneOffCents = oneOff;
      if (whatIfText.oneOffDate !== "") scenario.oneOffDate = whatIfText.oneOffDate;
    }
    return scenario;
  }, [whatIfText]);
  // Story 14.11: a paid-off loan answers "This loan is paid off", so a scenario request
  // for one is never asked.
  const whatIfReady =
    !schedule.isPending &&
    !schedule.isError &&
    schedule.data.schedule !== null &&
    schedule.data.schedule.stillOwedCents > 0;
  const whatIf = useLoanWhatIf(account.id, whatIfScenario, whatIfReady);
  const extrasAnswer = whatIf.answer?.extras ?? null;
  if (schedule.isPending) return null;
  // A terms-free loan (200, no schedule) and a schedule the projection refuses both offer
  // the terms message rather than figures.
  const facts = schedule.isError ? null : schedule.data.schedule;
  // Story 14.6: open rate-change proposals ride both branches below.
  const pendingRateChangeProposals = schedule.isError
    ? 0
    : schedule.data.pendingRateChangeProposals;
  if (facts === null) {
    return (
      <>
        <section
          aria-labelledby="loan-terms"
          className="mt-4 rounded-xl border bg-background px-4 py-3"
        >
          <h3 id="loan-terms" className="m-0">
            Loan schedule
          </h3>
          <PendingRateChangeLine count={pendingRateChangeProposals} />
          <p className="m-0 mt-1 text-sm text-muted-foreground">
            Add the loan’s rate and term to see the schedule
          </p>
        </section>
        {/* Story 14.9: a property's loan gets the behind-it card and its ownership editor,
            even while terms-free; a loan with no property behind it shows neither. */}
        <PropertyBehindCard account={account} me={me} today={today} />
      </>
    );
  }
  const { terms } = facts;
  // Story 14.11: a loan paid off before today has no payment to forecast and no term left
  // to count down — every future-looking caption gives way to the fact.
  const paidOff = facts.stillOwedCents === 0;
  const myShare = account.owners.find((owner) => owner.personId === me.personId);
  const remainingYears = Math.max(1, Math.round(monthsUntil(facts.payoffDate, today) / 12));
  return (
    <section
      aria-labelledby="loan-schedule"
      className="mt-4 rounded-xl border bg-background px-4 py-3"
    >
      <h3 id="loan-schedule" className="m-0">
        Loan schedule
      </h3>
      <PendingRateChangeLine count={pendingRateChangeProposals} />
      <p className="m-0 mt-2 text-sm">
        <b>{terms.lender}</b>
        {` · ${LOAN_TYPE_LABEL[terms.loanType] ?? "Loan"}`}
        {` · ${facts.currentRate}% nominal`}
        {terms.comparisonRate === null ? "" : ` · ${terms.comparisonRate}% effective`}
        {` · ${termYears(terms.termMonths)} from ${monthYear(terms.startOn)}`}
        {myShare === undefined ? "" : ` · Yours: ${myShare.shareBp / 100}%`}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div
          role="img"
          aria-label={`${facts.repaidPercent}% repaid`}
          className="h-2 w-full max-w-64 overflow-hidden rounded-full bg-border"
        >
          <div
            className="h-full rounded-full bg-primary"
            style={{ width: `${Math.min(100, Math.max(0, facts.repaidPercent))}%` }}
          />
        </div>
        <p className="m-0 text-sm tabular-nums">
          <b>{facts.repaidPercent}% repaid</b>
          {facts.nextDueDate === null
            ? ""
            : ` · next ${formatCents(terms.repaymentCents)} on ${dayMonthYear(facts.nextDueDate)}`}
        </p>
      </div>
      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile
          title="Still owed"
          value={formatCents(facts.stillOwedCents)}
          note={`of ${formatCents(terms.borrowedCents)} borrowed`}
        />
        <Tile
          title="Paid off"
          value={
            extrasAnswer === null ? (
              monthYear(facts.payoffDate)
            ) : (
              <>
                {monthYear(facts.payoffDate)}
                {/* Story 14.4: the typed extras' payoff rides the tile, cleared with the inputs. */}
                <span className="block text-sm font-medium text-muted-foreground">
                  · {monthYear(extrasAnswer.payoffDate)} with your extras
                </span>
              </>
            )
          }
          note={
            paidOff
              ? "This loan is paid off"
              : `~${remainingYears} ${remainingYears === 1 ? "year" : "years"} from today`
          }
        />
        <Tile
          title="Interest paid"
          value={facts.interestPaidCents === null ? "—" : formatCents(facts.interestPaidCents)}
          note={
            facts.interestPaidCents === null
              ? "nothing entered yet"
              : "from the figures you’ve entered"
          }
        />
        <Tile
          title="Interest still to pay"
          value={formatCents(facts.interestStillToPayCents)}
          note={
            paidOff
              ? "nothing left to pay"
              : `estimate, at ${facts.currentRate}% over ~${remainingYears} ${
                  remainingYears === 1 ? "year" : "years"
                }`
          }
        />
      </div>
      <p className="m-0 mt-3 text-xs text-muted-foreground">
        Estimate: worked out from the rate and term.
      </p>
      {/* Story 14.3: the Balance-over-time lines and the repayment split, between the tiles and
          the interest entries the bars are drawn from. Story 14.4: typed what-if extras redraw
          the chart's thin "With extras" line with the scenario's points. */}
      <Suspense fallback={<div className="mt-4 h-72 w-full" aria-hidden="true" />}>
        <LoanBalanceChart
          chart={facts.chart}
          today={today}
          extrasOverride={extrasAnswer?.points ?? null}
        />
        <LoanRepaymentBars entries={facts.interestEntries ?? []} />
      </Suspense>
      {/* Story 14.4: the two scenario cards side by side, per the Loan Detail mockup. The
          offset card belongs only to a loan whose terms link an offset account. Story 14.11:
          a paid-off loan gets the honest state in place of the what-if card — typing an
          amount into a closed loan has nothing to answer. */}
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        {paidOff ? (
          <div
            className="rounded-xl border border-border bg-card p-4"
            data-testid="what-if-paid-off"
          >
            <div className="text-xs font-medium text-muted-foreground">What if I pay extra?</div>
            <p className="m-0 mt-1 text-sm text-foreground">
              This loan is paid off — there is nothing left to pay extra towards.
            </p>
          </div>
        ) : (
          <LoanWhatIfCard
            values={whatIfText}
            onChange={(field, value) =>
              setWhatIfText((previous) => ({ ...previous, [field]: value }))
            }
            extras={extrasAnswer}
            baselinePayoffDate={facts.payoffDate}
            error={whatIf.error}
          />
        )}
        {/* Story 14.11: a paid-off loan never asks a what-if scenario, so the offset card —
            whose own hooks POST them — stays unmounted on a closed loan too. */}
        {paidOff || terms.offsetAccountId === null ? null : (
          <LoanOffsetCard accountId={account.id} offsetAccountId={terms.offsetAccountId} />
        )}
      </div>
      <InterestEntries accountId={account.id} entries={facts.interestEntries ?? []} />
      {/* Story 14.9: the property this loan funds, and the loan's own ownership editor —
          both only when a property is linked; a plain loan shows neither. */}
      <PropertyBehindCard account={account} me={me} today={today} />
    </section>
  );
}

/**
 * The interest entered off statements (story 14.2): newest period first, each showing the
 * split the server worked out; the form sends exactly what was typed and the list refreshes
 * with the schedule. A refusal is shown, never swallowed.
 */
function InterestEntries({
  accountId,
  entries,
}: {
  accountId: string;
  entries: readonly LoanInterestEntryView[];
}) {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [amount, setAmount] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: ["accounts", "loan-schedule", accountId] });
  const add = useMutation({
    mutationFn: () => {
      const cents = parseCents(amount);
      if (cents === undefined || cents < 0) {
        throw new Error("Enter the interest as an amount, like 9000.00");
      }
      return addLoanInterestEntry(accountId, {
        periodStart: start,
        periodEnd: end,
        interestCents: cents,
      });
    },
    onSuccess: () => {
      setAdding(false);
      setStart("");
      setEnd("");
      setAmount("");
      setNotice(null);
      refresh();
    },
    onError: (error) => setNotice(messageOf(error)),
  });
  const remove = useMutation({
    mutationFn: (entryId: string) => deleteLoanInterestEntry(accountId, entryId),
    onSuccess: () => {
      setNotice(null);
      refresh();
    },
    onError: (error) => setNotice(messageOf(error)),
  });
  const newestFirst = entries.slice().sort((x, y) => y.periodEnd.localeCompare(x.periodEnd));
  return (
    <div className="mt-4 border-t border-border pt-3">
      <h4 className="m-0 text-sm font-semibold text-foreground">Interest you’ve entered</h4>
      {notice !== null && (
        <div
          role="alert"
          className="mt-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs font-medium text-destructive"
        >
          {notice}
        </div>
      )}
      {newestFirst.length === 0 ? (
        // 14.3: the repayment card above carries the plan's "Add interest from a statement to
        // see the split." invitation, so this list says its own piece rather than repeating it.
        <p className="m-0 mt-1 text-sm text-muted-foreground">
          No periods entered yet. Add one below to see its split.
        </p>
      ) : (
        <ul className="m-0 mt-2 list-none p-0">
          {newestFirst.map((entry) => (
            <li
              key={entry.id}
              className="flex items-center justify-between gap-3 border-b border-border py-2 last:border-b-0"
            >
              <span className="text-sm tabular-nums">
                <b>
                  {dayMonthYear(entry.periodStart)} – {dayMonthYear(entry.periodEnd)}
                </b>
                {` · ${formatCents(entry.interestCents)} interest · ${formatCents(entry.principalCents)} to principal`}
              </span>
              <button
                type="button"
                className="shrink-0 text-sm text-muted-foreground underline hover:text-foreground"
                onClick={() => remove.mutate(entry.id)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <form
          className="mt-3 flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            add.mutate();
          }}
        >
          <label className="text-xs text-muted-foreground">
            Period start
            <input
              type="date"
              className="mt-1 block rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground"
              value={start}
              onChange={(event) => setStart(event.target.value)}
            />
          </label>
          <label className="text-xs text-muted-foreground">
            Period end
            <input
              type="date"
              className="mt-1 block rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground"
              value={end}
              onChange={(event) => setEnd(event.target.value)}
            />
          </label>
          <label className="text-xs text-muted-foreground">
            Interest from the statement
            <input
              type="text"
              inputMode="decimal"
              className="mt-1 block rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
          <button
            type="submit"
            className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50"
            disabled={add.isPending || start === "" || end === "" || amount === ""}
          >
            Add
          </button>
          <button
            type="button"
            className="text-sm text-muted-foreground underline hover:text-foreground"
            onClick={() => {
              setAdding(false);
              setNotice(null);
            }}
          >
            Cancel
          </button>
        </form>
      ) : (
        <button
          type="button"
          className="mt-2 text-sm text-primary underline"
          onClick={() => setAdding(true)}
        >
          + Add from a statement
        </button>
      )}
    </div>
  );
}

/**
 * Story 14.9: the pair that a property's loan gets — "The property behind it" and the
 * loan's ownership editor. A loan with no property behind it shows neither. The figures
 * ride the same `{linked:true, role:"loan"}` view the Property detail uses; the card links
 * to Property detail through the value account.
 */
function PropertyBehindCard({
  account,
  me,
  today,
}: {
  account: AccountView;
  me: Me;
  today: string;
}) {
  const property = useQuery({
    queryKey: ["accounts", "property", account.id],
    queryFn: () => fetchAccountProperty(account.id),
    retry: false,
  });
  const data = property.data;
  const valueAccountId = data?.linked === true ? data.property.valueAccountId : null;
  const owners = useQuery({
    queryKey: ["accounts", "one", valueAccountId ?? ""],
    queryFn: () => fetchAccount(valueAccountId as string),
    enabled: valueAccountId !== null,
    retry: false,
  });
  if (data === undefined || !data.linked || data.role !== "loan") return null;
  const { figures, property: summary } = data;
  const fyName = fyLabel(today);
  const fy = figures.fys.find((f) => f.fy === fyName) ?? null;
  const fyMonths = fy === null ? 0 : monthsInFy(figures.months, fy.fy);
  const gearingLabel =
    figures.gearing === null
      ? null
      : figures.gearing.label === "negative"
        ? "Negatively geared"
        : figures.gearing.label === "positive"
          ? "Positively geared"
          : "Breaks even";
  return (
    <>
      <div className="mt-4 border-t border-border pt-3" data-testid="property-behind-card">
        <h4 className="m-0 text-sm font-semibold text-foreground">The property behind it</h4>
        <p className="m-0 mt-1 text-sm">
          <Link
            to="/accounts/$id"
            params={{ id: summary.valueAccountId }}
            className="font-medium text-foreground underline-offset-2 hover:underline"
          >
            {summary.name}
          </Link>
          {summary.place === null ? "" : ` · ${summary.place}`}
        </p>
        <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm tabular-nums">
          <span>
            <span className="text-xs text-muted-foreground">Value </span>
            {figures.valuation === null ? "—" : formatWholeDollars(figures.valuation.cents)}
            {figures.valuation === null
              ? ""
              : ` · ${figures.valuation.asOfMonth.slice(0, 4)}-${figures.valuation.asOfMonth.slice(5, 7)}`}
          </span>
          <span>
            <span className="text-xs text-muted-foreground">Net cash {fyName} </span>
            {fy?.netCashCents === null || fy === null ? "—" : formatCents(fy.netCashCents)}
            {fy === null || fy.netCashCents === null || fyMonths === 0
              ? ""
              : ` · ${formatCents(Math.round(fy.netCashCents / fyMonths))} a month`}
          </span>
          {gearingLabel === null ? null : (
            <span>
              <span className="text-xs text-muted-foreground">Gearing </span>
              {gearingLabel}
            </span>
          )}
        </div>
        {owners.data === undefined ? null : (
          <p className="m-0 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {owners.data.owners.map((owner) => (
              <span key={owner.personId} className="inline-flex items-center gap-1.5 tabular-nums">
                <span
                  aria-hidden="true"
                  className="inline-block size-2 rounded-full"
                  style={{
                    backgroundColor:
                      owner.personId === me.personId ? me.colour || "currentColor" : "currentColor",
                  }}
                />
                {owner.personId === me.personId
                  ? me.displayName
                  : me.partner !== null && owner.personId === me.partner.personId
                    ? me.partner.displayName
                    : "Owner"}{" "}
                {owner.shareBp / 100}%
              </span>
            ))}
          </p>
        )}
        <p className="m-0 mt-2 text-sm">
          <Link
            to="/accounts/$id"
            params={{ id: summary.valueAccountId }}
            className="font-semibold text-primary underline"
          >
            View property →
          </Link>
        </p>
      </div>
      <OwnershipCard account={account} me={me} title="Who owns this loan" />
    </>
  );
}

export function LoanRepaid({ account }: { account: AccountView }) {
  const schedule = useQuery({
    queryKey: ["accounts", "loan-schedule", account.id],
    queryFn: () => fetchLoanSchedule(account.id),
    enabled: account.type === "home_loan",
    retry: false,
  });
  const facts = schedule.data?.schedule;
  if (facts == null) return null;
  return (
    <span className="text-xs tabular-nums text-muted-foreground">
      {facts.repaidPercent}% repaid of {formatCents(facts.terms.borrowedCents)}
    </span>
  );
}
