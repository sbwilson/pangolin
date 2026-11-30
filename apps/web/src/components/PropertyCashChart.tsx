// The Property detail's "Rent in, costs out" card (story 14.9): monthly bars — rent above
// zero, loan interest (entered from statements) stacked with running costs below — and the
// net cash line, dotted, breaking wherever a month has no entered interest (14.8's strict
// null: a gap renders as a gap, never as zero). A dashed divider stands at each July, the
// financial years' start. The option builder is pure, so the series structure is testable
// without a canvas, as in `LoanBalanceChart`.
import * as echarts from "echarts";
import { useEffect, useRef, useState } from "react";
import type { PropertyMonthFiguresView } from "../api.ts";
import { useIsPhone } from "../hooks/useIsPhone.ts";
import { formatCents } from "../lib/money.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2026-07` -> `Jul 26`. */
export function monthShort(yearMonth: string): string {
  return `${MONTHS[Number(yearMonth.slice(5, 7)) - 1]} ${yearMonth.slice(2, 4)}`;
}

// The canvas renderer never resolves CSS variables, so read the tokens as the other charts do.
function token(name: string, fallback: string): string {
  if (typeof window !== "undefined") {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    if (value) return value;
  }
  return fallback;
}

const getMutedForegroundColor = () => token("--muted-foreground", "#6A594B");
const getForegroundColor = () => token("--foreground", "#2A1F17");
const getBorderColor = () => token("--border", "#E3D6C5");
const getPrimaryColor = () => token("--primary", "#A3441D");

/**
 * The option for the rent/cost/net-cash chart. `monthsOldFirst` is `figures.months` reversed:
 * oldest to newest, as DESIGN asks. A null `enteredInterestCents` or `netCashCents` stays a
 * null point — the interest bar simply does not stand, and the line breaks.
 */
export function buildPropertyCashOption(
  monthsOldFirst: readonly PropertyMonthFiguresView[],
  rentColor: string,
): echarts.EChartsOption {
  const labels = monthsOldFirst.map((m) => monthShort(m.month));
  const fyDividers = monthsOldFirst
    .map((m, index) => ({ m, index }))
    .filter(({ m, index }) => index > 0 && m.month.endsWith("-07"))
    .map(({ index }) => labels[index] as string);
  const interval = Math.max(0, Math.ceil(labels.length / 8) - 1);
  return {
    grid: { top: 30, right: 24, bottom: 30, left: 60, containLabel: false },
    tooltip: {
      trigger: "axis",
      valueFormatter: (value) =>
        typeof value === "number" ? formatCents(value) : String(value ?? ""),
    },
    xAxis: {
      type: "category",
      data: labels,
      axisLine: { lineStyle: { color: getBorderColor() } },
      axisLabel: {
        color: getMutedForegroundColor(),
        fontSize: 11,
        interval: (index: number) => index % (interval + 1) === 0,
      },
    },
    yAxis: {
      type: "value",
      splitLine: { lineStyle: { color: getBorderColor(), width: 1 } },
      axisLabel: {
        color: getMutedForegroundColor(),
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
        name: "Rent",
        data: monthsOldFirst.map((m) => m.rentCents),
        itemStyle: { color: rentColor },
        markLine: {
          symbol: "none",
          silent: true,
          lineStyle: { type: [4, 3], color: getBorderColor(), width: 1 },
          label: { show: false },
          data: fyDividers.map((label) => ({ xAxis: label })),
        },
      },
      {
        type: "bar",
        name: "Loan interest",
        stack: "out",
        data: monthsOldFirst.map((m) =>
          m.enteredInterestCents === null ? null : -m.enteredInterestCents,
        ),
        itemStyle: { color: getMutedForegroundColor() },
      },
      {
        type: "bar",
        name: "Running costs",
        stack: "out",
        data: monthsOldFirst.map((m) => -m.costsCents),
        itemStyle: { color: getPrimaryColor() },
      },
      {
        type: "line",
        name: "Net cash",
        data: monthsOldFirst.map((m) => m.netCashCents),
        showSymbol: true,
        symbolSize: 5,
        connectNulls: false,
        lineStyle: { type: [2, 3], color: getForegroundColor(), width: 2 },
        itemStyle: { color: getForegroundColor() },
      },
    ],
  };
}

/** The spoken headline for the canvas's `aria-label`. */
export function propertyCashAriaLabel(monthsOldFirst: readonly PropertyMonthFiguresView[]): string {
  if (monthsOldFirst.length === 0) return "Rent in, costs out: no months yet.";
  const newest = monthsOldFirst[monthsOldFirst.length - 1]!;
  const net =
    newest.netCashCents === null
      ? "missing (no interest entered)"
      : formatCents(newest.netCashCents);
  return `Rent in, costs out: ${monthShort(monthsOldFirst[0]!.month)} to ${monthShort(newest.month)}; net cash ${net} in ${monthShort(newest.month)}.`;
}

export interface PropertyCashChartProps {
  /** `figures.months`, newest first as the server sends them; the chart reverses them. */
  readonly months: readonly PropertyMonthFiguresView[];
  /** The viewer's colour, for the rent bars (DESIGN § Property detail tokens). */
  readonly rentColor: string;
}

/** The canvas. jsdom has no canvas, so init is skipped there, as in the other charts. */
export function PropertyCashCanvas({ months, rentColor }: PropertyCashChartProps) {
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
      chartInstanceRef.current.setOption(
        buildPropertyCashOption(months.slice().reverse(), rentColor),
        true,
      );
      handleResize = () => chartInstanceRef.current?.resize();
      window.addEventListener("resize", handleResize);
    } catch {
      // Ignore canvas errors in unsupported environments
    }

    return () => {
      if (handleResize) window.removeEventListener("resize", handleResize);
    };
  }, [months, rentColor]);

  useEffect(() => {
    return () => {
      chartInstanceRef.current?.dispose();
      chartInstanceRef.current = null;
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className="h-72 w-full"
      role="img"
      aria-label={propertyCashAriaLabel(months.slice().reverse())}
      data-testid="property-cash-chart"
    />
  );
}

/** The same months as a plain table — the "View as table" branch, and the phone's view. */
export function PropertyCashTable({
  months,
}: {
  readonly months: readonly PropertyMonthFiguresView[];
}) {
  return (
    // Story 14.11 CI fix: at 320 px this table really scrolls, so the region must be
    // keyboard-reachable (axe scrollable-region-focusable).
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region needs keyboard access (WCAG 2.1.1)
    <section className="mt-2 overflow-x-auto" tabIndex={0} aria-label="Property cash, scrollable">
      <table className="w-full border-collapse text-sm tabular-nums">
        <caption className="sr-only">Rent, interest, costs and net cash by month</caption>
        <thead>
          <tr className="border-b border-border text-left text-xs text-muted-foreground">
            <th scope="col" className="py-1.5 pr-3 font-medium">
              Month
            </th>
            <th scope="col" className="py-1.5 pr-3 text-right font-medium">
              Rent
            </th>
            <th scope="col" className="py-1.5 pr-3 text-right font-medium">
              Loan interest
            </th>
            <th scope="col" className="py-1.5 pr-3 text-right font-medium">
              Running costs
            </th>
            <th scope="col" className="py-1.5 text-right font-medium">
              Net cash
            </th>
          </tr>
        </thead>
        <tbody>
          {months.map((m) => (
            <tr key={m.month} className="border-b border-border last:border-b-0">
              <th scope="row" className="py-1.5 pr-3 text-left font-medium">
                {monthShort(m.month)}
              </th>
              <td className="py-1.5 pr-3 text-right">{formatCents(m.rentCents)}</td>
              <td className="py-1.5 pr-3 text-right">
                {m.enteredInterestCents === null ? (
                  <span className="text-muted-foreground">missing</span>
                ) : (
                  formatCents(-m.enteredInterestCents)
                )}
              </td>
              <td className="py-1.5 pr-3 text-right">{formatCents(-m.costsCents)}</td>
              <td className="py-1.5 text-right">
                {m.netCashCents === null ? (
                  <span className="text-muted-foreground">missing</span>
                ) : (
                  formatCents(m.netCashCents)
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function LegendSwatch({ color, square }: { color: string; square?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={square ? "inline-block size-2.5 rounded-sm" : "inline-block h-0.5 w-5 rounded"}
      style={square ? { backgroundColor: color } : { backgroundColor: color }}
    />
  );
}

/** The card: title, sub-line, legend, canvas (or the months table on phones and "View as table"). */
export function PropertyCashChart({ months, rentColor }: PropertyCashChartProps) {
  const isPhone = useIsPhone();
  const [showTable, setShowTable] = useState(false);
  const tableMode = isPhone || showTable;
  const monthsOldFirst = months.slice().reverse();

  return (
    <div className="mt-4 border-t border-border pt-3" data-testid="property-cash-card">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div>
          <h4 className="m-0 text-sm font-semibold text-foreground">Rent in, costs out</h4>
          <p className="m-0 mt-1 text-xs text-muted-foreground">
            A month with no interest entered stands as a gap — never an estimate.
          </p>
        </div>
        {!isPhone && (
          <button
            type="button"
            onClick={() => setShowTable(!showTable)}
            className="cursor-pointer text-sm font-semibold text-primary hover:underline"
            data-testid="property-cash-view-toggle"
          >
            {tableMode ? "View as chart" : "View as table"}
          </button>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <LegendSwatch color={rentColor} square />
          Rent
        </span>
        <span className="inline-flex items-center gap-1.5">
          <LegendSwatch color={getMutedForegroundColor()} square />
          Loan interest (entered from statements)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <LegendSwatch color={getPrimaryColor()} square />
          Running costs
        </span>
        <span className="inline-flex items-center gap-1.5">
          <LegendSwatch color={getForegroundColor()} />
          Net cash
        </span>
      </div>
      {tableMode ? (
        <PropertyCashTable months={monthsOldFirst} />
      ) : (
        <div className="mt-2">
          <PropertyCashCanvas months={months} rentColor={rentColor} />
        </div>
      )}
    </div>
  );
}
