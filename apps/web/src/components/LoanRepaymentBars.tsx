// The loan detail's "Where your repayments went" card (story 14.3): one stacked bar per
// entered interest period, split into the principal the period repaid and the interest entered
// (the 14.2 figures). Quarters with no entry stay blank — the card never guesses a split.
// Copy follows the Loan Detail mockup. The option builder is pure, as in the other charts.
import * as echarts from "echarts";
import { useEffect, useRef } from "react";
import type { LoanInterestEntryView } from "../api.ts";
import { formatCents } from "../lib/money.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2026-09-30` -> the quarter index (year × 4 + 0-based quarter) its period ends in. */
function quarterIndex(day: string): number {
  return Number(day.slice(0, 4)) * 4 + Math.floor((Number(day.slice(5, 7)) - 1) / 3);
}

/** An axis slot's label: the quarter's ending month, `Sep 25`. */
function quarterLabel(index: number): string {
  const year = Math.floor(index / 4);
  const month = (index % 4) * 3 + 2;
  return `${MONTHS[month]} ${String(year).slice(-2)}`;
}

/** The tooltip's headline for one entry: `Jul–Sep 25`, or `Jul 25` for a one-month period. */
export function periodLabel(entry: LoanInterestEntryView): string {
  const startMonth = Number(entry.periodStart.slice(5, 7));
  const endMonth = Number(entry.periodEnd.slice(5, 7));
  const endYear = entry.periodEnd.slice(2, 4);
  if (entry.periodStart.slice(0, 4) === entry.periodEnd.slice(0, 4) && startMonth === endMonth) {
    return `${MONTHS[startMonth - 1]} ${endYear}`;
  }
  return `${MONTHS[startMonth - 1]}–${MONTHS[endMonth - 1]} ${endYear}`;
}

/** One axis slot: the quarter it stands for and the entry plotted there, if any. */
export interface RepaymentBarSlot {
  readonly quarter: number;
  readonly entry: LoanInterestEntryView | null;
}

/**
 * Several entries ending in the same quarter share one bar: the figures sum, so nothing typed
 * is dropped, and the period spans what the bar now stands for (`Jan–Feb 26` for two monthly
 * statements in the quarter ending March).
 */
function mergeQuarter(entries: readonly LoanInterestEntryView[]): LoanInterestEntryView {
  const first = entries[0] as LoanInterestEntryView;
  if (entries.length === 1) return first;
  return {
    id: entries.map((e) => e.id).join("+"),
    periodStart: entries.reduce(
      (a, e) => (e.periodStart < a ? e.periodStart : a),
      first.periodStart,
    ),
    periodEnd: entries.reduce((a, e) => (e.periodEnd > a ? e.periodEnd : a), first.periodEnd),
    interestCents: entries.reduce((sum, e) => sum + e.interestCents, 0),
    principalCents: entries.reduce((sum, e) => sum + e.principalCents, 0),
    source: first.source,
  };
}

/**
 * Every quarter from the earliest entered period's end to the latest, each carrying the entry
 * (or the sum of the entries) ending there, or null: the gaps are the periods nobody has
 * entered, so they stay blank on the canvas too.
 */
export function repaymentBarSlots(entries: readonly LoanInterestEntryView[]): RepaymentBarSlot[] {
  if (entries.length === 0) return [];
  const byQuarter = new Map<number, LoanInterestEntryView[]>();
  for (const entry of entries) {
    const quarter = quarterIndex(entry.periodEnd);
    byQuarter.set(quarter, [...(byQuarter.get(quarter) ?? []), entry]);
  }
  const first = Math.min(...[...byQuarter.keys()]);
  const last = Math.max(...[...byQuarter.keys()]);
  const slots: RepaymentBarSlot[] = [];
  for (let q = first; q <= last; q++) {
    const group = byQuarter.get(q);
    slots.push({ quarter: q, entry: group === undefined ? null : mergeQuarter(group) });
  }
  return slots;
}

/** The spoken shape of the card: which quarters carry a bar, so a screen reader gets the same story. */
export function repaymentBarsAriaLabel(entries: readonly LoanInterestEntryView[]): string {
  const slots = repaymentBarSlots(entries);
  const filled = slots.filter((s) => s.entry !== null);
  const totals = filled.reduce(
    (sum, s) => ({
      principal: sum.principal + (s.entry?.principalCents ?? 0),
      interest: sum.interest + (s.entry?.interestCents ?? 0),
    }),
    { principal: 0, interest: 0 },
  );
  return (
    `Where your repayments went: ${filled.length} ${filled.length === 1 ? "quarter" : "quarters"} ` +
    `with an entered figure (${filled.map((s) => quarterLabel(s.quarter)).join(", ")}), ` +
    `${formatCents(totals.principal)} principal and ${formatCents(totals.interest)} interest.`
  );
}

function mutedForegroundColor(): string {
  if (typeof window !== "undefined") {
    const value = getComputedStyle(document.documentElement)
      .getPropertyValue("--muted-foreground")
      .trim();
    if (value) return value;
  }
  return "#6A594B";
}

function primaryColor(): string {
  if (typeof window !== "undefined") {
    const value = getComputedStyle(document.documentElement).getPropertyValue("--primary").trim();
    if (value) return value;
  }
  return "#A3441D";
}

function borderColor(): string {
  if (typeof window !== "undefined") {
    const value = getComputedStyle(document.documentElement).getPropertyValue("--border").trim();
    if (value) return value;
  }
  return "#E3D6C5";
}

/**
 * The echarts option: two stacked bar series over a quarter axis, null in every quarter
 * without an entry. The tooltip names the entered period (`Jul–Sep 25`), not the quarter.
 */
export function buildRepaymentBarsOption(
  entries: readonly LoanInterestEntryView[],
): echarts.EChartsOption {
  const slots = repaymentBarSlots(entries);
  const labels = slots.map((s) => quarterLabel(s.quarter));
  return {
    grid: { top: 20, right: 24, bottom: 30, left: 60, containLabel: false },
    tooltip: {
      trigger: "axis",
      formatter: (params) => {
        const items = Array.isArray(params) ? params : [params];
        const index = Number((items[0] as { dataIndex?: number } | undefined)?.dataIndex ?? 0);
        // The headline names the entered period ("Jul–Sep 25"); an unentered quarter only has
        // its axis label, and its series carry null, so nothing is drawn for it.
        const entry = slots[index]?.entry ?? null;
        const lines = [entry !== null ? periodLabel(entry) : (labels[index] ?? "")];
        for (const item of items) {
          const value = (item as { value?: unknown }).value;
          if (typeof value !== "number") continue;
          lines.push(
            `${String((item as { seriesName?: string }).seriesName ?? "")}: ${formatCents(value)}`,
          );
        }
        return lines.join("<br/>");
      },
    },
    xAxis: {
      type: "category",
      data: labels,
      axisLine: { lineStyle: { color: borderColor() } },
      axisLabel: { color: mutedForegroundColor(), fontSize: 11 },
    },
    yAxis: {
      type: "value",
      splitLine: { lineStyle: { color: borderColor(), width: 1 } },
      axisLabel: {
        color: mutedForegroundColor(),
        fontSize: 11,
        formatter: (value: number) => {
          const dollars = value / 100;
          const sign = dollars < 0 ? "-" : "";
          const abs = Math.abs(dollars);
          if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
          if (abs >= 1_000) return `${sign}$${Math.round(abs / 1_000)}k`;
          return `${sign}$${abs}`;
        },
      },
    },
    series: [
      {
        type: "bar",
        name: "Principal (debt paid down)",
        stack: "repaid",
        // Principal below, interest stacked on top of it.
        data: slots.map((s) => s.entry?.principalCents ?? null),
        itemStyle: { color: primaryColor() },
      },
      {
        type: "bar",
        name: "Interest (cost of the loan)",
        stack: "repaid",
        data: slots.map((s) => s.entry?.interestCents ?? null),
        itemStyle: { color: mutedForegroundColor() },
      },
    ],
  };
}

export interface LoanRepaymentBarsProps {
  readonly entries: readonly LoanInterestEntryView[];
}

/** The canvas. jsdom has no canvas, so init is skipped there, as in the other charts. */
export function LoanRepaymentBarsCanvas({ entries }: LoanRepaymentBarsProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartInstanceRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;

    const testCanvas = document.createElement("canvas");
    let hasCanvas = false;
    try {
      hasCanvas = Boolean(testCanvas.getContext?.("2d"));
    } catch {
      hasCanvas = false;
    }
    if (!hasCanvas) return;

    let handleResize: (() => void) | undefined;
    try {
      const width = containerRef.current.clientWidth || 800;
      const height = containerRef.current.clientHeight || 280;
      if (!chartInstanceRef.current || chartInstanceRef.current.isDisposed()) {
        chartInstanceRef.current = echarts.init(containerRef.current, null, {
          renderer: "canvas",
          width,
          height,
        });
      }
      chartInstanceRef.current.setOption(buildRepaymentBarsOption(entries), true);
      handleResize = () => chartInstanceRef.current?.resize();
      window.addEventListener("resize", handleResize);
    } catch {
      // Ignore canvas errors in unsupported environments
    }

    return () => {
      if (handleResize) window.removeEventListener("resize", handleResize);
    };
  }, [entries]);

  useEffect(() => {
    return () => {
      chartInstanceRef.current?.dispose();
      chartInstanceRef.current = null;
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className="h-64 w-full"
      role="img"
      aria-label={repaymentBarsAriaLabel(entries)}
      data-testid="loan-repayment-bars-chart"
    />
  );
}

/** The card: title, sub-line, legend and bars, or the message that invites the first entry. */
export function LoanRepaymentBars({ entries }: LoanRepaymentBarsProps) {
  const totals = entries.reduce(
    (sum, e) => ({
      principal: sum.principal + e.principalCents,
      interest: sum.interest + e.interestCents,
    }),
    { principal: 0, interest: 0 },
  );
  return (
    <div className="mt-4 border-t border-border pt-3" data-testid="loan-repayment-bars-card">
      <h4 className="m-0 text-sm font-semibold text-foreground">Where your repayments went</h4>
      <p className="m-0 mt-1 text-xs text-muted-foreground">
        From interest you’ve copied off your statements.
      </p>
      {entries.length === 0 ? (
        <p className="m-0 mt-2 text-sm text-muted-foreground">
          Add interest from a statement to see the split.
        </p>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="inline-block size-2.5 rounded-sm bg-primary" />
              <span>Principal (debt paid down)</span>
              <span className="tabular-nums text-foreground">{formatCents(totals.principal)}</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="inline-block size-2.5 rounded-sm bg-muted-foreground"
              />
              <span>Interest (cost of the loan)</span>
              <span className="tabular-nums text-foreground">{formatCents(totals.interest)}</span>
            </span>
          </div>
          <div className="mt-2">
            <LoanRepaymentBarsCanvas entries={entries} />
          </div>
          <p className="m-0 mt-2 text-xs text-muted-foreground">
            Quarters ending in the month shown. Only quarters with an entered figure show; earlier
            ones are blank, not guessed.
          </p>
        </>
      )}
    </div>
  );
}
