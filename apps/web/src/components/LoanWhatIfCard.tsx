// "What if I pay extra?" (story 14.4): two dollar fields and a date, answered live by the
// compute-only what-if route. The card is presentational — LoanSection holds the typed text
// and the debounced answer, so the chart's thin line and the Paid off tile follow one answer.
// Copy follows the Loan Detail mockup; the sub-line promises what the server guarantees:
// nothing here is saved.
import { useId } from "react";
import type { LoanWhatIfExtras } from "../api.ts";
import { monthYear, yearsMonths } from "../lib/loan-copy.ts";
import { formatWholeDollars } from "../lib/money.ts";
import { DateInput } from "./ui/date-input.tsx";

/** What the three fields hold: raw typed text, empty string when untouched. */
export interface WhatIfValues {
  readonly extra: string;
  readonly oneOff: string;
  readonly oneOffDate: string;
}

export interface LoanWhatIfCardProps {
  readonly values: WhatIfValues;
  readonly onChange: (field: keyof WhatIfValues, value: string) => void;
  /** The extras answer; null while nothing is typed or asked. */
  readonly extras: LoanWhatIfExtras | null;
  /** The projection's payoff the "sooner than" line compares against. */
  readonly baselinePayoffDate: string;
  /** The server's refusal (e.g. a one-off without its date), shown for the fix. */
  readonly error: string | null;
}

const soonerNote = (extras: LoanWhatIfExtras, baselinePayoffDate: string): string => {
  const span = yearsMonths(extras.monthsSooner);
  if (extras.monthsSooner > 0) return `${span} sooner than ${monthYear(baselinePayoffDate)}`;
  if (extras.monthsSooner < 0) return `${span} later than ${monthYear(baselinePayoffDate)}`;
  return `the same payoff as ${monthYear(baselinePayoffDate)}`;
};

function MoneyField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="text-xs text-muted-foreground">
      {label}
      <span className="relative mt-1 block">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground"
        >
          $
        </span>
        <input
          type="text"
          inputMode="decimal"
          // The visible label carries a "$" decoration; this names the field on its own.
          aria-label={label}
          className="h-8 w-full rounded border border-input bg-background pl-6 pr-2 text-right text-xs font-medium tabular-nums text-foreground outline-none focus:border-primary"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </span>
    </label>
  );
}

/** The one-off's day: `DateInput` is a component, so the label ties on with an id. */
function DateField({
  values,
  onChange,
}: {
  values: WhatIfValues;
  onChange: (field: keyof WhatIfValues, value: string) => void;
}) {
  const id = useId();
  return (
    <div className="text-xs text-muted-foreground">
      <label htmlFor={id}>One-off on</label>
      <DateInput
        id={id}
        className="mt-1 block h-8 w-full rounded border border-input bg-background px-2 text-xs font-medium tabular-nums text-foreground"
        value={values.oneOffDate}
        disabled={values.oneOff === ""}
        onChange={(event) => onChange("oneOffDate", event.target.value)}
      />
    </div>
  );
}

/** The outputs' stat block, as the tiles above it draw theirs. */
function Stat({
  title,
  value,
  note,
  accent,
}: {
  title: string;
  value: string;
  note: string;
  accent?: boolean;
}) {
  return (
    <div>
      <div className="text-xs font-medium text-muted-foreground">{title}</div>
      <div
        className={`mt-1 text-2xl font-semibold tabular-nums ${
          accent ? "text-primary" : "text-foreground"
        }`}
      >
        {value}
      </div>
      <div className="mt-1 text-xs text-muted-foreground">{note}</div>
    </div>
  );
}

export function LoanWhatIfCard({
  values,
  onChange,
  extras,
  baselinePayoffDate,
  error,
}: LoanWhatIfCardProps) {
  return (
    <div className="rounded-xl border border-border bg-card p-4" data-testid="loan-what-if-card">
      <h4 className="m-0 text-sm font-semibold text-foreground">What if I pay extra?</h4>
      <p className="m-0 mt-1 text-xs text-muted-foreground">Try it out. Nothing here is saved.</p>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <MoneyField
          label="Extra every month"
          value={values.extra}
          onChange={(value) => onChange("extra", value)}
        />
        <MoneyField
          label="One-off extra"
          value={values.oneOff}
          onChange={(value) => onChange("oneOff", value)}
        />
        <DateField values={values} onChange={onChange} />
      </div>
      {/* Every answer lands here, so a screen reader hears the payoff move as the figures do. */}
      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2" aria-live="polite">
        {error !== null ? (
          <p className="m-0 text-xs font-medium text-destructive">{error}</p>
        ) : extras === null ? (
          <p className="m-0 text-xs text-muted-foreground">Type an amount to see the difference.</p>
        ) : (
          <>
            <Stat
              title="Paid off"
              value={monthYear(extras.payoffDate)}
              note={soonerNote(extras, baselinePayoffDate)}
            />
            <Stat
              title="Interest saved"
              value={formatWholeDollars(extras.interestSavedCents)}
              note="over the life of the loan"
              accent
            />
          </>
        )}
      </div>
      {/* The cap line: the contract always gets named; the usage sentence belongs to any run
          that reaches the cap, whether or not the scenario had to be trimmed to it. */}
      {error === null && extras !== null && extras.capCents !== null && (
        <p className="m-0 mt-3 text-xs text-muted-foreground" data-testid="loan-what-if-cap">
          {`Your contract caps extras at ${formatWholeDollars(extras.capCents)} a year.`}
          {extras.usedThisFyCents >= extras.capCents
            ? ` This uses ${formatWholeDollars(extras.usedThisFyCents)} of it this financial year.`
            : ""}
        </p>
      )}
    </div>
  );
}
