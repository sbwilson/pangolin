// "Your offset" (story 14.4): what today's offset balance already saves against no offset,
// and a slider asking "what if the offset held more?". The slider's answers stay in this
// card — the extras card's scenario never joins in — and every ask is the compute-only
// what-if route: nothing here is ever saved. The slider copies CoverExpenseSheet's pattern:
// `type=range` in cents, step $1, with a paired decimal field.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { fetchAccount, fetchAccountBalance, fetchInstitutions } from "../api.ts";
import { useLoanWhatIf } from "../hooks/useLoanWhatIf.ts";
import { monthYear, yrsMos } from "../lib/loan-copy.ts";
import { formatCents, formatWholeDollars, parseCents } from "../lib/money.ts";

/** Slider max: 4× today's balance, rounded up to the next $10,000. */
export function sliderMaxCents(balanceCents: number): number {
  return Math.max(0, Math.ceil((4 * balanceCents) / 1_000_000) * 1_000_000);
}

/**
 * The slider's answer spoken: "At $X: paid off Jul 2045, 13 months sooner, and another
 * $44,759 of interest saved." — reversed for a smaller offset, plain when nothing moves.
 */
function OffsetCaption({
  scenarioCents,
  payoffDate,
  monthsSooner,
  interestSavedCents,
}: {
  scenarioCents: number;
  payoffDate: string;
  monthsSooner: number;
  interestSavedCents: number;
}) {
  const head = `At ${formatWholeDollars(scenarioCents)}: paid off `;
  const bold = (text: string) => <b className="text-foreground">{text}</b>;
  if (monthsSooner > 0) {
    return (
      <p className="m-0 text-xs text-muted-foreground">
        {head}
        {bold(monthYear(payoffDate))}
        {`, ${monthsSooner} months sooner, and another `}
        {bold(formatWholeDollars(interestSavedCents))}
        {" of interest saved."}
      </p>
    );
  }
  if (monthsSooner < 0) {
    return (
      <p className="m-0 text-xs text-muted-foreground">
        {head}
        {bold(monthYear(payoffDate))}
        {`, ${-monthsSooner} months later, and `}
        {bold(formatWholeDollars(-interestSavedCents))}
        {" more interest over the life."}
      </p>
    );
  }
  return (
    <p className="m-0 text-xs text-muted-foreground">
      {head}
      {bold(monthYear(payoffDate))}
      {", the same payoff"}
      {interestSavedCents === 0
        ? " as today."
        : `, and ${formatWholeDollars(Math.abs(interestSavedCents))} ${
            interestSavedCents > 0 ? "of interest saved." : "more interest over the life."
          }`}
    </p>
  );
}

export function LoanOffsetCard({
  accountId,
  offsetAccountId,
}: {
  accountId: string;
  offsetAccountId: string;
}) {
  const account = useQuery({
    queryKey: ["accounts", "one", offsetAccountId],
    queryFn: () => fetchAccount(offsetAccountId),
    retry: false,
  });
  const institutions = useQuery({
    queryKey: ["accounts", "institutions"],
    queryFn: fetchInstitutions,
    retry: false,
  });
  const balance = useQuery({
    queryKey: ["accounts", "balance", offsetAccountId],
    queryFn: () => fetchAccountBalance(offsetAccountId),
    retry: false,
  });

  const todayCents = Math.max(0, balance.data ?? 0);
  // The slider steps by $1; today's balance snaps to its nearest step as the starting point.
  const todayStep = Math.round(todayCents / 100) * 100;
  const max = sliderMaxCents(todayCents);
  // `null` means untouched: the slider sits at today and no "what if" has been asked.
  const [typed, setTyped] = useState<number | null>(null);
  const [text, setText] = useState<string | null>(null);
  const shown = typed ?? todayStep;
  const atToday = shown === todayStep;

  // The tiles' "vs no offset" run: with nothing netted the loan runs later and dearer, so
  // what the offset saves is that answer's (negative) deltas, turned back round.
  const noOffset = useLoanWhatIf(accountId, { offsetCents: 0 }, balance.data !== undefined);
  const vsNone = noOffset.answer?.offset ?? null;

  // The slider's own ask; starting at today, it stays silent until the balance moves.
  const slider = useLoanWhatIf(accountId, atToday ? {} : { offsetCents: shown }, true);

  const institutionName = institutions.data?.find(
    (institution) => institution.id === account.data?.institutionId,
  )?.name;

  const setScenarioCents = (cents: number) => {
    setTyped(Math.min(Math.max(0, Math.round(cents)), Math.max(max, 0)));
  };

  return (
    <div className="rounded-xl border border-border bg-card p-4" data-testid="loan-offset-card">
      <h4 className="m-0 text-sm font-semibold text-foreground">Your offset</h4>
      <p className="m-0 mt-1 text-xs text-muted-foreground" data-testid="loan-offset-sub">
        {`Offset${institutionName === undefined ? "" : ` · ${institutionName}`} · ${
          balance.data === undefined ? "—" : formatCents(todayCents)
        } today`}
      </p>
      <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <div className="text-xs font-medium text-muted-foreground">Interest it saves</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums text-primary">
            {vsNone === null ? "—" : formatWholeDollars(Math.max(0, -vsNone.interestSavedCents))}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            vs no offset, if the balance stays put
          </div>
        </div>
        <div>
          <div className="text-xs font-medium text-muted-foreground">Time it saves</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums text-foreground">
            {vsNone === null ? "—" : yrsMos(Math.max(0, -vsNone.monthsSooner))}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">off the end of the loan</div>
        </div>
      </div>
      <div className="mt-4">
        <span className="text-xs text-muted-foreground" id="offset-what-if-label">
          What if the offset held
        </span>
        <div className="mt-1 flex items-center gap-3">
          <div className="relative flex-1">
            <input
              type="range"
              min="0"
              max={String(max)}
              step="100" // $1 steps in cents
              value={String(Math.min(shown, max))}
              disabled={max === 0}
              aria-labelledby="offset-what-if-label"
              className="h-2 w-full cursor-pointer appearance-none rounded-lg bg-muted accent-primary disabled:cursor-not-allowed"
              data-testid="loan-offset-slider"
              onChange={(event) => {
                setText(null);
                setScenarioCents(Number(event.target.value));
              }}
            />
            {max > 0 && (
              // The tick that says where today sits on the slider, per the mockup.
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-full flex flex-col items-center"
                style={{ left: `calc(${(todayStep / max) * 100}% - 0.5px)` }}
              >
                <span className="h-1.5 w-px bg-muted-foreground" />
                <span className="text-[10px] leading-tight text-muted-foreground">today</span>
              </span>
            )}
          </div>
          <div className="relative flex w-24 items-center">
            <span aria-hidden="true" className="absolute left-2 text-xs text-muted-foreground">
              $
            </span>
            <input
              type="text"
              inputMode="decimal"
              disabled={max === 0}
              aria-label="Offset balance to try"
              className="h-8 w-full rounded border border-input bg-background pl-6 pr-2 text-right text-xs font-medium tabular-nums text-foreground outline-none focus:border-primary disabled:bg-muted"
              value={text ?? (shown / 100).toLocaleString("en-AU")}
              onChange={(event) => {
                const next = event.target.value;
                // Same shape the cover slider allows: digits with up to two decimals.
                if (next !== "" && !/^\d*\.?\d{0,2}$/.test(next)) return;
                setText(next);
                if (next === "" || next === ".") return;
                const cents = parseCents(next);
                if (cents !== undefined) setScenarioCents(cents);
              }}
              onBlur={() => setText(null)}
            />
          </div>
        </div>
      </div>
      {/* The slider's answer, heard politely; nothing shows while the slider sits at today. */}
      <div className="mt-6 min-h-4" aria-live="polite" data-testid="loan-offset-caption">
        {slider.error !== null ? (
          <p className="m-0 text-xs font-medium text-destructive">{slider.error}</p>
        ) : !atToday && slider.answer?.offset != null ? (
          <OffsetCaption scenarioCents={shown} {...slider.answer.offset} />
        ) : null}
      </div>
    </div>
  );
}
