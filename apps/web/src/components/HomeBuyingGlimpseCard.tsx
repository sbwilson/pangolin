// The "Home buying" glimpse (story HB-13 entry 8): the planner's answer beside the latest
// transactions on /cash-flow, composed entirely from the existing endpoints — CashFlowPage
// replays the latest saved plan (with the stored rate stripped, so the figures answer at
// today's rate) through the pinned compute, and this card only renders what comes back.
// Copy verbatim from key-cash-flow.html: the "today's " prefix shows at the today pill, the
// noodles clause and the "Estimates" tail render on `lg` only, and the tiles stand on no phone.
// Every figure is the server's; the web never recomputes (HB-12).
import { Link } from "@tanstack/react-router";
import type { HomeBuyingPlan } from "../api.ts";
import { formatWholeDollars } from "../lib/money.ts";
import { quickRatePills } from "../lib/rate-pills.ts";
import { cn } from "../lib/utils.ts";

/** The pill classes — the planner's own, mirrored here (HomeBuyingPage.tsx:214–216). */
const PILL =
  "inline-flex items-center gap-1 rounded-full border border-border bg-card px-3 py-1 text-xs tabular-nums text-foreground";
const PILL_ON = "border-primary bg-primary font-semibold text-primary-foreground";

export interface HomeBuyingGlimpseCardProps {
  readonly plan: HomeBuyingPlan;
  readonly onPickRate: (rate: string) => void;
}

/**
 * The glimpse itself; it renders nothing unless the compute answers `status: "ok"` with a
 * hero (Decision 2026-12-13) — an empty planner or a no-headroom plan stays silent here.
 */
export function HomeBuyingGlimpseCard({ plan, onPickRate }: HomeBuyingGlimpseCardProps) {
  const hero = plan.hero;
  if (plan.status !== "ok" || hero === null) return null;

  const today = plan.inputs.todayAnnualRatePercent;
  // The rate the plan applied — the pills light on that alone, like the planner's, so a pill
  // never sits pressed over figures that were not computed at it.
  const applied = plan.inputs.annualRatePercent;
  const isToday = Number(applied) === Number(today);

  return (
    <div className="rounded-lg border border-border bg-card p-4" data-testid="home-buying-glimpse">
      <header className="flex items-start justify-between gap-2">
        <h3 className="m-0 min-w-0 text-base font-semibold">Home buying</h3>
        <Link
          to="/planning/home-buying"
          search={{ rate: applied }}
          className="shrink-0 text-xs font-medium text-primary hover:underline"
          data-testid="open-planner"
        >
          Open planner →
        </Link>
      </header>

      <p className="m-0 mt-3 text-sm text-muted-foreground" data-testid="glimpse-lead">
        {isToday ? "At today\u2019s " : "At "}
        {applied}%<span className="hidden lg:inline">, without living on two-minute noodles,</span>{" "}
        you could borrow
      </p>
      <p
        className="m-0 mt-1.5 text-3xl leading-tight font-semibold tracking-tight tabular-nums"
        data-testid="glimpse-borrow"
      >
        {formatWholeDollars(hero.borrowCents)}
      </p>
      <p className="m-0 mt-1 text-sm text-muted-foreground" data-testid="glimpse-subline">
        and still have{" "}
        <b className="font-semibold text-foreground">
          {formatWholeDollars(hero.leftForActualLifeFortnightlyCents)} a fortnight
        </b>{" "}
        for actual life.
        <span className="hidden lg:inline"> Estimates, not a lender&#8217;s offer (sadly).</span>
      </p>

      {/* Quick rates: the planner's pills on the shared today rate — the pill equal to today
          carries the tag, the pill matching the applied rate sits pressed. Picking one re-asks
          in place; nothing navigates. */}
      <fieldset
        className="m-0 mt-3 flex flex-wrap items-center gap-1.5 border-0 p-0"
        aria-label="Quick rates"
        data-testid="glimpse-quick-rates"
      >
        {quickRatePills(today).map((pillRate) => {
          const on = Number(pillRate) === Number(applied);
          const pillIsToday = Number(pillRate) === Number(today);
          return (
            <button
              type="button"
              key={pillRate}
              onClick={() => onPickRate(pillRate)}
              aria-pressed={on}
              className={cn(PILL, on && PILL_ON)}
              data-testid={`rate-pill-${pillRate}`}
            >
              {pillRate}%{pillIsToday && <small className="text-[10px] opacity-85">today</small>}
            </button>
          );
        })}
      </fieldset>

      {/* The mock's phone view carries no tiles; they stand up with the second column on `lg`. */}
      <dl className="mt-4 hidden grid-cols-2 gap-3 lg:grid">
        <div
          className="min-w-0 rounded-lg border border-border bg-background p-3"
          data-testid="glimpse-repayments-tile"
        >
          <dt className="text-xs font-medium text-muted-foreground">Repayments</dt>
          <dd className="m-0 mt-1 text-lg font-semibold text-foreground tabular-nums">
            {formatWholeDollars(hero.repaymentMonthlyCents)} / mo
          </dd>
          <dd className="m-0 mt-1 text-xs text-muted-foreground">
            {formatWholeDollars(hero.repaymentFortnightlyCents)} a fortnight
          </dd>
        </div>
        <div
          className="min-w-0 rounded-lg border border-border bg-background p-3"
          data-testid="glimpse-left-for-actual-life-tile"
        >
          <dt className="text-xs font-medium text-muted-foreground">Left for actual life</dt>
          <dd className="m-0 mt-1 text-lg font-semibold text-foreground tabular-nums">
            {formatWholeDollars(hero.leftForActualLifeMonthlyCents)} / mo
          </dd>
          <dd className="m-0 mt-1 text-xs text-muted-foreground">Room for the odd smashed avo</dd>
        </div>
      </dl>
    </div>
  );
}
