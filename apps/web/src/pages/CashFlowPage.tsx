import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { lazy, Suspense, useMemo, useState } from "react";
import {
  fetchHomePlans,
  fetchTransactions,
  type HomeBuyingOverrides,
  type HomeBuyingPropertyChoice,
  type HomePlanInputs,
  type SharedShare,
} from "../api.ts";
import { BarListsCard } from "../components/BarListsCard.tsx";
import { BiggestLittleLeaksCard } from "../components/BiggestLittleLeaksCard.tsx";
import { DateRangeControl } from "../components/DateRangeControl.tsx";
import { HomeBuyingGlimpseCard } from "../components/HomeBuyingGlimpseCard.tsx";
import { useOptionalImport } from "../components/import/index.ts";
import { LatestTransactionsCard } from "../components/LatestTransactionsCard.tsx";
import { MascotIcon } from "../components/MascotLogo.tsx";
import { useHomeBuying } from "../hooks/useHomeBuying.ts";
import { cashFlowKey, sharedShareKey, useReportQueries } from "../hooks/useReportQueries.ts";
import { type DateRange, localDay, quarterRange } from "../lib/date-range.ts";
import { formatCents } from "../lib/money.ts";
import { validateCashFlowSearch } from "../routes/search.ts";

// The sankey card holds this page's only echarts import: it loads when the flow-of-funds card
// actually renders, keeping echarts out of the entry graph and off the first-load critical path.
const SankeyCard = lazy(() =>
  import("../components/SankeyCard.tsx").then((m) => ({ default: m.SankeyCard })),
);

export { cashFlowKey, sharedShareKey };

/**
 * "Your share: $X of $Y shared (N%)", every figure and the percent worked out by the server. With
 * nothing shared there is no percentage.
 */
export function formatShareLine(share: SharedShare): string {
  const line = `Your share: ${formatCents(share.shareCents)} of ${formatCents(share.sharedCents)} shared`;
  return share.sharePercent === null ? line : `${line} (${share.sharePercent}%)`;
}

/** A savings rate the server worked out, in permille, as "37.3%" ("—%" when there is none). */
export function formatSavingsRate(permille: number | null): string {
  if (permille === null) return "—%";
  const sign = permille < 0 ? "-" : "";
  const abs = Math.abs(permille);
  return `${sign}${Math.floor(abs / 10)}.${abs % 10}%`;
}

/**
 * The glimpse's compute body (story HB-13, frozen rule): the latest saved plan's stored inputs
 * with the stored rate and selected-card name stripped — the remainder replays through the
 * pinned compute, whose default rate read *is* today's — or `{}` when nothing is saved. A pick
 * adds its rate; the today pill never does (CashFlowPage clears the pick for it). `scenarios`
 * and `calculatorAmountCents` are never on this wire, and the client sums no money.
 */
export function glimpseBody(
  saved: HomePlanInputs | undefined,
  pickedRate: string | undefined,
): HomeBuyingOverrides {
  // Built field by field into a wire record (the `buildOverrides` idiom): only what the row
  // actually stores rides, and nothing undefined ever joins the JSON.
  const body: Record<string, number | string | readonly HomeBuyingPropertyChoice[]> = {};
  if (saved !== undefined) {
    // The stored `annualRatePercent` and `selectedScenarioName` are deliberately absent: the
    // compute's default rate read answers at today's rate. Everything else rides again,
    // each only when the row actually stores it (values stay the server's — HB-12).
    if (saved.takeHomeFortnightlyCents !== undefined) {
      body.takeHomeFortnightlyCents = saved.takeHomeFortnightlyCents;
    }
    if (saved.usualSpendingMonthlyCents !== undefined) {
      body.usualSpendingMonthlyCents = saved.usualSpendingMonthlyCents;
    }
    if (saved.depositCents !== undefined) body.depositCents = saved.depositCents;
    if (saved.homeCostsMonthlyCents !== undefined) {
      body.homeCostsMonthlyCents = saved.homeCostsMonthlyCents;
    }
    if (saved.termYears !== undefined) body.termYears = saved.termYears;
    if (saved.bufferPercentagePoints !== undefined) {
      body.bufferPercentagePoints = saved.bufferPercentagePoints;
    }
    if (saved.livingExpensesMonthlyCents !== undefined) {
      body.livingExpensesMonthlyCents = saved.livingExpensesMonthlyCents;
    }
    if (saved.rentIncludedPercent !== undefined) {
      body.rentIncludedPercent = saved.rentIncludedPercent;
    }
    if (saved.cardRatePercentPerMonth !== undefined) {
      body.cardRatePercentPerMonth = saved.cardRatePercentPerMonth;
    }
    if (saved.dtiMultiple !== undefined) body.dtiMultiple = saved.dtiMultiple;
    if (saved.properties !== undefined) body.properties = saved.properties;
  }
  if (pickedRate !== undefined) body.annualRatePercent = pickedRate;
  return body;
}

/**
 * Cash flow, the landing page: money in, money out, kept and the savings rate over the range in
 * the URL (the current quarter when it has none), each a figure the server worked out (the web
 * never sums money). Transfers between our own accounts and money into investments count in
 * neither.
 */
export function CashFlowPage() {
  // The route's search is merged over the raw URL's, so read it through the validator again.
  const rawSearch = useSearch({ from: "/cash-flow" });
  const search = useMemo(() => validateCashFlowSearch(rawSearch), [rawSearch]);
  const navigate = useNavigate({ from: "/cash-flow" });
  const today = localDay(new Date());
  const importControls = useOptionalImport();
  const range: DateRange =
    search.from !== undefined && search.to !== undefined
      ? { from: search.from, to: search.to }
      : quarterRange(today);
  const share = search.share;

  const {
    totals,
    shared,
    accounts,
    categories,
    pnlGroup,
    pnlCategory,
    incomeMerchants,
    expenseMerchants,
    leaks,
  } = useReportQueries(range, { share, today });
  const data = totals.data;

  const latestTxns = useQuery({
    queryKey: ["ledger", "transactions", range.from, range.to],
    queryFn: () => fetchTransactions({ from: range.from, to: range.to, page: "1" }),
    placeholderData: keepPreviousData,
    retry: false,
  });

  // Home buying glimpse (story HB-13): the latest saved plan, replayed at today's rate beside
  // the latest transactions. A failed list read stays silent — the ask simply keeps the live
  // default — and last good figures survive a failed recalc inside `useHomeBuying`.
  const homePlans = useQuery({
    queryKey: ["home-plans"],
    queryFn: fetchHomePlans,
    retry: false,
  });
  const [pickedRate, setPickedRate] = useState<string | undefined>(undefined);
  const glimpse = useHomeBuying(glimpseBody(homePlans.data?.[0]?.inputs, pickedRate));
  // The shared today rate off the last echo; picking it clears the pick, so the ask keeps no
  // `annualRatePercent` at today (the compute's own default read answers it).
  const todayRate = glimpse.plan?.inputs.todayAnnualRatePercent;
  const pickGlimpseRate = (rate: string) =>
    setPickedRate(todayRate !== undefined && Number(rate) === Number(todayRate) ? undefined : rate);
  // The card appears only when the compute answers `status: "ok"` with a hero (Decision
  // 2026-12-13): an empty planner or no headroom renders no glimpse, silently.
  const glimpsePlan =
    glimpse.plan !== null && glimpse.plan.status === "ok" && glimpse.plan.hero !== null
      ? glimpse.plan
      : null;

  // The range and the share both live in the URL; changing one keeps the other.
  const setShare = (next: "mine" | undefined) =>
    void navigate({
      search: {
        ...(search.from === undefined || search.to === undefined
          ? {}
          : { from: search.from, to: search.to }),
        ...(next === undefined ? {} : { share: next }),
      },
    });

  const isEmptyDatabase = accounts.data !== undefined && accounts.data.length === 0;

  const isNothingInRange =
    accounts.data !== undefined &&
    accounts.data.length > 0 &&
    data !== undefined &&
    data.moneyInCents === 0 &&
    data.moneyOutCents === 0 &&
    latestTxns.data !== undefined &&
    latestTxns.data.transactions.length === 0;

  return (
    <section aria-labelledby="cash-flow">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <h2 id="cash-flow" className="m-0">
          Cash flow
        </h2>
        <DateRangeControl
          range={range}
          today={today}
          onChange={(next) =>
            void navigate({
              search: { from: next.from, to: next.to, ...(share === undefined ? {} : { share }) },
            })
          }
        />
      </header>

      {totals.isPending ? <p>Loading…</p> : null}
      {data === undefined && totals.isError ? (
        <p role="alert">Cash flow is unavailable. Reload to try again.</p>
      ) : null}

      {data === undefined ? null : (
        <dl
          className="m-0 mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4"
          data-testid="cash-flow-tiles"
        >
          {[
            { label: "Money in", figure: formatCents(data.moneyInCents) },
            { label: "Money out", figure: formatCents(data.moneyOutCents) },
            { label: "Kept", figure: formatCents(data.keptCents) },
            { label: "Savings rate", figure: formatSavingsRate(data.savingsRatePermille) },
          ].map((tile) => (
            <div key={tile.label} className="min-w-0 rounded-lg border border-border bg-card p-4">
              <dt className="text-sm text-muted-foreground">{tile.label}</dt>
              <dd className="m-0 mt-1 text-xl sm:text-2xl font-semibold tabular-nums">
                {tile.figure}
              </dd>
            </div>
          ))}
        </dl>
      )}

      <div
        className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-4 py-3"
        data-testid="share-line"
      >
        {shared.data === undefined ? (
          <span />
        ) : (
          <p className="m-0 text-sm tabular-nums" data-testid="share-line-text">
            {formatShareLine(shared.data)}
          </p>
        )}
        {/* biome-ignore lint/a11y/useSemanticElements: a pill toggle, not a form fieldset */}
        <div
          role="group"
          aria-label="Scope of the figures"
          className="inline-flex rounded-lg border border-border bg-muted p-1"
        >
          {(
            [
              { id: undefined, label: "Everything I can see" },
              { id: "mine", label: "My share" },
            ] as const
          ).map((option) => {
            const pressed = share === option.id;
            return (
              <button
                key={option.label}
                type="button"
                aria-pressed={pressed}
                onClick={() => setShare(option.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-all ${
                  pressed
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Empty Database State */}
      {isEmptyDatabase ? (
        <div
          className="mt-6 rounded-lg border border-border bg-card p-8 text-center"
          data-testid="empty-database-state"
        >
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-muted">
            <MascotIcon size="lg" />
          </div>
          <h3 className="m-0 text-lg font-semibold">Nothing to sniff at yet</h3>
          <p className="mx-auto mt-2 max-w-sm text-sm text-muted-foreground">
            Connect or import your bank accounts to see your cash flow.
          </p>
          <div className="mt-4">
            <button
              type="button"
              onClick={() => importControls?.openImport()}
              className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-xs hover:bg-primary/90"
            >
              Import a bank file
            </button>
          </div>
        </div>
      ) : isNothingInRange ? (
        /* In-Range Empty State */
        <div
          className="mt-6 rounded-lg border border-border bg-card p-8 text-center"
          data-testid="nothing-in-range-state"
        >
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-muted">
            <MascotIcon size="lg" />
          </div>
          <h3 className="m-0 text-lg font-semibold">Nothing in this period</h3>
          <p className="mx-auto mt-2 max-w-sm text-sm text-muted-foreground">
            There are no transactions in the chosen date range. Try selecting a different period
            above.
          </p>
        </div>
      ) : (
        /* Regular content with Sankey, Bar Lists, and Latest Transactions */
        <>
          {pnlGroup.data && pnlCategory.data && data ? (
            <Suspense
              fallback={
                <div
                  className="mt-6 rounded-lg border border-border bg-card p-4"
                  aria-hidden="true"
                >
                  <div className="h-96 min-h-[384px] w-full" />
                </div>
              }
            >
              <SankeyCard
                pnlGroup={pnlGroup.data}
                pnlCategory={pnlCategory.data}
                range={range}
                keptCents={data.keptCents}
              />
            </Suspense>
          ) : null}

          {pnlGroup.data && pnlCategory.data && incomeMerchants.data && expenseMerchants.data ? (
            <BarListsCard
              pnlGroup={pnlGroup.data}
              pnlCategory={pnlCategory.data}
              incomeMerchants={incomeMerchants.data}
              expenseMerchants={expenseMerchants.data}
              range={range}
            />
          ) : null}

          {/* The mock's two-column row: latest transactions (1.25fr) beside the Home buying
              glimpse (1fr) from `lg` up, stacked below. The card vanishes on its own whenever
              the compute has no hero; the grid simply carries the transactions card alone. */}
          {latestTxns.data !== undefined || glimpsePlan !== null ? (
            <div className="mt-6 grid grid-cols-1 items-start gap-6 lg:grid-cols-[1.25fr_1fr]">
              {latestTxns.data ? (
                <LatestTransactionsCard
                  transactions={latestTxns.data.transactions}
                  categories={categories.data ?? []}
                  range={range}
                />
              ) : null}
              {glimpsePlan ? (
                <HomeBuyingGlimpseCard plan={glimpsePlan} onPickRate={pickGlimpseRate} />
              ) : null}
            </div>
          ) : null}

          {leaks.data ? <BiggestLittleLeaksCard leaks={leaks.data.rows} range={range} /> : null}
        </>
      )}
    </section>
  );
}
