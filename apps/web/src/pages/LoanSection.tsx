// The loan section on the account page (story 14.1): a `home_loan`'s facts, worked from its
// terms and rate series by GET /api/accounts/:id/loan-schedule. Copy follows the Loan Detail
// screen (EXPERIENCE.md § Loan Detail, mockups/key-loan-detail.html): the header line, the
// "% repaid · next $Y on <date>" progress line, four KPI tiles, and the estimate caption.
// A loan whose terms or starting rate are not recorded yet is offered the chance to add
// them — the server answers 200 with no schedule, so this is a message, never an error.
import { useQuery } from "@tanstack/react-query";
import { type AccountView, fetchLoanSchedule, type Me } from "../api.ts";
import { formatCents } from "../lib/money.ts";

const LOAN_TYPE_LABEL: Readonly<Record<string, string>> = {
  principal_and_interest: "Principal & interest",
  interest_only: "Interest only",
  line_of_credit: "Line of credit",
  other: "Loan",
};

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

function Tile({ title, value, note }: { title: string; value: string; note: string }) {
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
  if (schedule.isPending) return null;
  // A terms-free loan (200, no schedule) and a schedule the projection refuses both offer
  // the terms message rather than figures.
  const facts = schedule.isError ? null : schedule.data.schedule;
  if (facts === null) {
    return (
      <section
        aria-labelledby="loan-terms"
        className="mt-4 rounded-xl border bg-background px-4 py-3"
      >
        <h3 id="loan-terms" className="m-0">
          Loan schedule
        </h3>
        <p className="m-0 mt-1 text-sm text-muted-foreground">
          Add the loan’s rate and term to see the schedule
        </p>
      </section>
    );
  }
  const { terms } = facts;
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
          {` · next ${formatCents(terms.repaymentCents)} on ${dayMonthYear(facts.nextDueDate)}`}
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
          value={monthYear(facts.payoffDate)}
          note={`~${remainingYears} ${remainingYears === 1 ? "year" : "years"} from today`}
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
          note={`estimate, at ${facts.currentRate}% over ~${remainingYears} ${
            remainingYears === 1 ? "year" : "years"
          }`}
        />
      </div>
      <p className="m-0 mt-3 text-xs text-muted-foreground">
        Estimate: worked out from the rate and term.
      </p>
    </section>
  );
}

/** The Accounts list's "% repaid" caption: shown only for loans whose terms exist. */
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
