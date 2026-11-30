// The loan detail's "Balance over time" card (story 14.3): the ledger's Actual line, the
// corrected Projected line and — when the terms record a yearly extras cap — the thin
// With-extras assumption, over one dotted "Today" divider with both payoff dates labelled at
// the zero line. Copy follows the Loan Detail mockup (§ Balance over time). The option builder
// is pure, so the series structure is testable without a canvas, as in `ForecastNetWorthChart`.
import * as echarts from "echarts";
import { useEffect, useRef, useState } from "react";
import type { LoanChartPoint, LoanScheduleChart } from "../api.ts";
import { useIsPhone } from "../hooks/useIsPhone.ts";
import { formatCents, formatWholeDollars } from "../lib/money.ts";
import { LoanBalanceTable } from "./LoanBalanceTable.tsx";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2047-04-15` -> `Apr 2047`, for the payoff labels. */
export function monthYear(isoDay: string): string {
  return `${MONTHS[Number(isoDay.slice(5, 7)) - 1]} ${isoDay.slice(0, 4)}`;
}

// The canvas renderer never resolves CSS variables, so read the tokens as the other charts do.
function token(name: string, fallback: string): string {
  if (typeof window !== "undefined") {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    if (value) return value;
  }
  return fallback;
}

const getPrimaryColor = () => token("--primary", "#A3441D");
const getMutedForegroundColor = () => token("--muted-foreground", "#6A594B");
const getForegroundColor = () => token("--foreground", "#2A1F17");
const getBorderColor = () => token("--border", "#E3D6C5");

const lastPoint = (points: readonly LoanChartPoint[]): LoanChartPoint | undefined =>
  points[points.length - 1];

/**
 * The thin "With extras" line to draw (story 14.4): what-if points replace the GET's
 * cap-assumption line and the marker dates off their last point; nulls fall back to the GET.
 * Shared with the table so chart and table always present the same numbers.
 */
export function extrasLine(
  chart: LoanScheduleChart,
  extrasOverride?: readonly LoanChartPoint[] | null,
): { points: readonly LoanChartPoint[] | null; payoffDate: string | null } {
  if (extrasOverride !== undefined && extrasOverride !== null && extrasOverride.length > 0) {
    return { points: extrasOverride, payoffDate: lastPoint(extrasOverride)?.date ?? null };
  }
  return { points: chart.withExtras, payoffDate: chart.payoffWithExtrasDate };
}

/** The spoken headline for the canvas's `aria-label`: only the lines that exist are named. */
export function loanBalanceAriaLabel(
  chart: LoanScheduleChart,
  extrasOverride?: readonly LoanChartPoint[] | null,
): string {
  const actual = lastPoint(chart.actual);
  if (chart.projected.length === 0) {
    return `Balance over time: paid off ${monthYear(chart.payoffDate)}.`;
  }
  const parts = [
    `Balance over time: ${formatWholeDollars(actual?.balanceCents ?? 0)} today`,
    `projected paid off ${monthYear(chart.payoffDate)}`,
  ];
  const extras = extrasLine(chart, extrasOverride);
  if (extras.points !== null && extras.payoffDate !== null) {
    parts.push(`with extras, ${monthYear(extras.payoffDate)}`);
  }
  return `${parts.join("; ")}.`;
}

/**
 * The echarts option for the balance chart. One category axis carries every date any line
 * plots; each line is null outside its own span (Actual up to today, the forward lines from
 * today on), so a solid line hands over to the dashed one without guessing anything between.
 * `today` carries the dotted divider; payoff dates are labelled at the zero line.
 */
export function buildLoanBalanceOption(
  chart: LoanScheduleChart,
  today: string,
  extrasOverride?: readonly LoanChartPoint[] | null,
): echarts.EChartsOption {
  const extras = extrasLine(chart, extrasOverride);
  const hasExtras = extras.points !== null && extras.points.length > 0;
  const hasProjected = chart.projected.length > 0;
  const dates = [
    ...new Set([
      ...chart.actual.map((p) => p.date),
      ...chart.projected.map((p) => p.date),
      ...(extras.points ?? []).map((p) => p.date),
      // Story 14.11: with no Projected line (paid off) the payoff day still needs a
      // category on the axis, or its label has nowhere to sit.
      ...(hasProjected ? [] : [chart.payoffDate]),
    ]),
  ].sort();
  const seriesFor = (points: readonly LoanChartPoint[]): (number | null)[] => {
    const byDate = new Map(points.map((p) => [p.date, p.balanceCents]));
    return dates.map((d) => byDate.get(d) ?? null);
  };
  const lastActualDay = lastPoint(chart.actual)?.date;
  // The dotted Today divider rides the ledger's last point — the app always ends that at
  // today — so it always lands on a category the axis really has.
  const dividerDay = lastActualDay ?? today;

  const series: echarts.SeriesOption[] = [
    {
      type: "line",
      name: "Actual",
      data: seriesFor(chart.actual),
      showSymbol: false,
      smooth: false,
      connectNulls: true,
      lineStyle: { color: getPrimaryColor(), width: 2.25 },
      itemStyle: { color: getPrimaryColor() },
      markLine: {
        symbol: "none",
        silent: true,
        lineStyle: { type: [2, 3], color: getBorderColor(), width: 1 },
        label: {
          show: true,
          position: "insideEndTop",
          formatter: "Today",
          color: getMutedForegroundColor(),
          fontSize: 11,
        },
        data: [{ xAxis: dividerDay }],
      },
      // Story 14.11: with no Projected line to carry it, the payoff label still rides the
      // zero line — the paid-off loan's chart names the day it closed.
      ...(hasProjected
        ? {}
        : {
            markPoint: {
              symbol: "circle",
              symbolSize: 7,
              itemStyle: { color: getMutedForegroundColor() },
              label: {
                show: true,
                position: "left",
                formatter: `Paid off ${monthYear(chart.payoffDate)}`,
                color: getMutedForegroundColor(),
                fontSize: 11,
              },
              data: [{ name: "Paid off", coord: [chart.payoffDate, 0] }],
            },
          }),
    },
  ];
  if (hasProjected) {
    series.push({
      type: "line",
      name: "Projected",
      data: seriesFor(chart.projected),
      showSymbol: false,
      smooth: false,
      connectNulls: true,
      lineStyle: { type: [4, 3], color: getMutedForegroundColor(), width: 2 },
      itemStyle: { color: getMutedForegroundColor() },
      markPoint: {
        symbol: "circle",
        symbolSize: 7,
        itemStyle: { color: getMutedForegroundColor() },
        label: {
          show: true,
          position: "left",
          formatter: `Paid off ${monthYear(chart.payoffDate)}`,
          color: getMutedForegroundColor(),
          fontSize: 11,
        },
        data: [{ name: "Paid off", coord: [chart.payoffDate, 0] }],
      },
    });
  }
  if (hasExtras && extras.points !== null) {
    series.push({
      type: "line",
      name: "With extras",
      data: seriesFor(extras.points),
      showSymbol: false,
      smooth: false,
      connectNulls: true,
      lineStyle: { color: getForegroundColor(), width: 1.25 },
      itemStyle: { color: getForegroundColor() },
      ...(extras.payoffDate === null
        ? {}
        : {
            markPoint: {
              symbol: "circle",
              symbolSize: 6,
              itemStyle: { color: getForegroundColor() },
              label: {
                show: true,
                position: "left",
                formatter: `With extras ${monthYear(extras.payoffDate)}`,
                color: getForegroundColor(),
                fontSize: 11,
              },
              data: [{ name: "With extras", coord: [extras.payoffDate, 0] }],
            },
          }),
    });
  }

  return {
    grid: { top: 30, right: 24, bottom: 30, left: 60, containLabel: false },
    tooltip: {
      trigger: "axis",
      valueFormatter: (value) =>
        typeof value === "number" ? formatCents(value) : String(value ?? ""),
    },
    xAxis: {
      type: "category",
      data: dates,
      boundaryGap: false,
      axisLine: { lineStyle: { color: getBorderColor() } },
      axisLabel: {
        color: getMutedForegroundColor(),
        fontSize: 11,
        // Year ticks: January's month-end, plus the very first and last dates.
        interval: (index: number) =>
          index === 0 || index === dates.length - 1 || (dates[index] ?? "").slice(5, 7) === "01",
        formatter: (value: string) => value.slice(0, 4),
      },
    },
    yAxis: {
      type: "value",
      min: 0,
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
    series,
  };
}

export interface LoanBalanceChartProps {
  readonly chart: LoanScheduleChart;
  readonly today: string;
  /**
   * Story 14.4: the what-if extras answer's month-end points. They replace the GET's thin
   * "With extras" cap assumption until the inputs clear; null or empty restores it.
   */
  readonly extrasOverride?: readonly LoanChartPoint[] | null | undefined;
}

/** The projection canvas. jsdom has no canvas, so init is skipped there, as in the other charts. */
export function LoanBalanceCanvas({ chart, today, extrasOverride }: LoanBalanceChartProps) {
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
        buildLoanBalanceOption(chart, today, extrasOverride),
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
  }, [chart, today, extrasOverride]);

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
      aria-label={loanBalanceAriaLabel(chart, extrasOverride)}
      data-testid="loan-balance-chart"
    />
  );
}

function LegendSwatch({ dash, color }: { dash: string; color: string }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block h-0.5 w-5 rounded"
      // The dashed swatch draws its gaps transparent over the card; a backgroundColor here
      // would fill them and render the Projected chip solid.
      style={
        dash === "solid"
          ? { backgroundColor: color }
          : {
              backgroundImage: `repeating-linear-gradient(90deg, ${color} 0 4px, transparent 4px 7px)`,
            }
      }
    />
  );
}

/** True when story 14.4's what-if points are driving the thin line, not the GET's cap run. */
const overridden = (extrasOverride?: readonly LoanChartPoint[] | null): boolean =>
  extrasOverride !== undefined && extrasOverride !== null && extrasOverride.length > 0;

/** The card: title, sub-line, legend, canvas (or the year table), and the extras caption.
 * Phones get the table directly, as the net-worth trend and the Sankey card do. */
export function LoanBalanceChart({ chart, today, extrasOverride }: LoanBalanceChartProps) {
  const isPhone = useIsPhone();
  const [showTable, setShowTable] = useState(false);
  const tableMode = isPhone || showTable;
  const extras = extrasLine(chart, extrasOverride);
  const hasExtras = extras.points !== null && extras.points.length > 0;
  const hasProjected = chart.projected.length > 0;

  return (
    <div className="mt-4 border-t border-border pt-3" data-testid="loan-balance-card">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div>
          <h4 className="m-0 text-sm font-semibold text-foreground">Balance over time</h4>
          <p className="m-0 mt-1 text-xs text-muted-foreground">
            The line you’re trying to get to zero.
          </p>
        </div>
        {/* Phones render the table directly, as SankeyCard's phone branch does, so there is no
            toggle offering a switch back that the phone view cannot make. */}
        {!isPhone && (
          <button
            type="button"
            onClick={() => setShowTable(!showTable)}
            className="cursor-pointer text-sm font-semibold text-primary hover:underline"
            data-testid="loan-balance-view-toggle"
          >
            {tableMode ? "View as chart" : "View as table · balance by year"}
          </button>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <LegendSwatch dash="solid" color={getPrimaryColor()} />
          Actual
        </span>
        {hasProjected && (
          <span className="inline-flex items-center gap-1.5">
            <LegendSwatch dash="dashed" color={getMutedForegroundColor()} />
            Projected
          </span>
        )}
        {hasExtras && (
          <span className="inline-flex items-center gap-1.5">
            <LegendSwatch dash="solid" color={getForegroundColor()} />
            With extras
          </span>
        )}
      </div>
      {tableMode ? (
        <LoanBalanceTable chart={chart} extrasOverride={extrasOverride} />
      ) : (
        <div className="mt-2">
          <LoanBalanceCanvas chart={chart} today={today} extrasOverride={extrasOverride} />
        </div>
      )}
      {/* The cap assumption caption belongs to the GET's line only; while the what-if card's
          typed extras drive the thin line, that card carries its own cap caption. */}
      {hasExtras && chart.yearlyExtraCapCents !== null && !overridden(extrasOverride) && (
        <p className="m-0 mt-2 text-xs text-muted-foreground">
          If you paid extras up to your {formatWholeDollars(chart.yearlyExtraCapCents)} a year cap.
        </p>
      )}
    </div>
  );
}
