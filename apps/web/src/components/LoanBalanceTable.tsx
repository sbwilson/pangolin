// The balance chart's table mode (story 14.3): the same lines as the chart, one row per year,
// each cell the value the line reaches as that year ends. A line that does not run through a
// year leaves it blank — the table never guesses further than the chart draws. Story 14.4: the
// what-if override drives the extras column and footnote here exactly as it drives the canvas.
import type { LoanChartPoint, LoanScheduleChart } from "../api.ts";
import { formatCents } from "../lib/money.ts";
import { extrasLine, monthYear } from "./LoanBalanceChart.tsx";

/** One year of the chart: the label, then the year-end balance of every line that runs here. */
export interface LoanBalanceYearRow {
  readonly year: string;
  readonly actual: number | null;
  readonly projected: number | null;
  readonly withExtras: number | null;
}

/**
 * The value a line reaches as `year` ends: its last plotted point on or before 31 December,
 * null when the line runs nowhere in that year.
 */
function yearEndValue(points: readonly LoanChartPoint[], year: string): number | null {
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  if (!points.some((p) => p.date >= yearStart && p.date <= yearEnd)) return null;
  let value: number | null = null;
  for (const p of points) {
    if (p.date <= yearEnd) value = p.balanceCents;
  }
  return value;
}

/** Every year any line touches, oldest first, with each line's year-end balance. The
 * what-if override, when present, stands in for the GET's extras run as on the canvas. */
export function balanceByYear(
  chart: LoanScheduleChart,
  extrasOverride?: readonly LoanChartPoint[] | null | undefined,
): LoanBalanceYearRow[] {
  const extras = extrasLine(chart, extrasOverride).points ?? [];
  const spans = [chart.actual, chart.projected, extras].filter((points) => points.length > 0);
  if (spans.length === 0) return [];
  const dates = spans.map((points) => points.map((p) => p.date));
  const first = Math.min(...dates.map((d) => Number(d[0]?.slice(0, 4) ?? 0)));
  const last = Math.max(...dates.map((d) => Number(d[d.length - 1]?.slice(0, 4) ?? 0)));
  const rows: LoanBalanceYearRow[] = [];
  for (let y = first; y <= last; y++) {
    const year = String(y);
    rows.push({
      year,
      actual: yearEndValue(chart.actual, year),
      projected: yearEndValue(chart.projected, year),
      withExtras: extras.length === 0 ? null : yearEndValue(extras, year),
    });
  }
  return rows;
}

export interface LoanBalanceTableProps {
  readonly chart: LoanScheduleChart;
  /** Story 14.4: the what-if extras points, replacing the GET's cap run as on the canvas. */
  readonly extrasOverride?: readonly LoanChartPoint[] | null | undefined;
}

export function LoanBalanceTable({ chart, extrasOverride }: LoanBalanceTableProps) {
  const extras = extrasLine(chart, extrasOverride);
  const rows = balanceByYear(chart, extrasOverride);
  const hasProjected = chart.projected.length > 0;
  const hasExtras = extras.points !== null && extras.points.length > 0;

  return (
    // biome-ignore lint/a11y/useSemanticElements: WCAG 2.1.1 scrollable table region
    <div
      className="mt-2 overflow-x-auto focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      data-testid="loan-balance-table"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: WCAG 2.1.1 scrollable container keyboard access
      tabIndex={0}
      role="region"
      aria-label="Balance over time by year"
    >
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-border text-xs uppercase tracking-wider text-muted-foreground font-semibold">
            <th scope="col" className="py-2 pr-4 font-semibold">
              Year
            </th>
            <th scope="col" className="py-2 px-4 text-right font-semibold">
              Actual
            </th>
            {hasProjected && (
              <th scope="col" className="py-2 px-4 text-right font-semibold">
                Projected
              </th>
            )}
            {hasExtras && (
              <th scope="col" className="py-2 pl-4 text-right font-semibold">
                With extras
              </th>
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((row) => (
            <tr key={row.year} className="hover:bg-muted/50 transition-colors">
              <th scope="row" className="py-2.5 pr-4 text-foreground font-medium text-left">
                {row.year}
              </th>
              <td className="py-2.5 px-4 text-right tabular-nums text-foreground">
                {row.actual === null ? "" : formatCents(row.actual)}
              </td>
              {hasProjected && (
                <td className="py-2.5 px-4 text-right tabular-nums text-foreground">
                  {row.projected === null ? "" : formatCents(row.projected)}
                </td>
              )}
              {hasExtras && (
                <td className="py-2.5 pl-4 text-right tabular-nums text-foreground">
                  {row.withExtras === null ? "" : formatCents(row.withExtras)}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {hasProjected && (
        <p className="m-0 mt-2 text-xs text-muted-foreground">
          {`Paid off ${monthYear(chart.payoffDate)}`}
          {hasExtras && extras.payoffDate !== null
            ? ` · with extras ${monthYear(extras.payoffDate)}`
            : ""}
          .
        </p>
      )}
    </div>
  );
}
