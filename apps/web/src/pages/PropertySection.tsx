// The Property detail surface (story 14.9): everything on `/accounts/:id` for a `property`
// account below its header — the header line, four KPI tiles, the "Rent in, costs out" chart,
// the gearing card, the by-FY table with principal shown separately, the "Value and loan"
// card with Update value, and the "Who owns it" editor. Every money number comes from
// `propertyFigures` through GET /api/accounts/:id/property — the web never recomputes one —
// and the "Your share (X%)" line scales a figure by the viewer's share without altering it.
// Copy follows EXPERIENCE.md § Property Detail and DESIGN.md § Property detail.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { lazy, type ReactNode, Suspense, useState } from "react";
import {
  type AccountView,
  fetchAccountProperty,
  type Me,
  type PropertyFyFiguresView,
  type PropertyMonthFiguresView,
  recordBalanceSnapshot,
} from "../api.ts";
import { OwnershipCard } from "../components/OwnershipCard.tsx";
import { formatCents, formatWholeDollars, parseCents } from "../lib/money.ts";

const PropertyCashChart = lazy(() =>
  import("../components/PropertyCashChart.tsx").then((m) => ({
    default: m.PropertyCashChart,
  })),
);

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : "Something went wrong";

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

/** "30 Jun 2026" from `2026-06-30`. */
function dayMonthYear(isoDay: string): string {
  const [year, month, day] = isoDay.split("-");
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year}`;
}

/** "Jul 2026" from `2026-07` — the valuation month the tiles cite. */
function monthYearShort(yearMonth: string): string {
  return `${MONTHS[Number(yearMonth.slice(5, 7)) - 1]} ${yearMonth.slice(0, 4)}`;
}

/** The financial year (July–June) a day falls in: `2026-11-29` -> `FY2027`. */
export function fyLabel(isoDay: string): string {
  const year = Number(isoDay.slice(0, 4));
  const month = Number(isoDay.slice(5, 7));
  return month >= 7 ? `FY${year + 1}` : `FY${year}`;
}

/** `FY2027` -> `FY2026`. */
export function previousFyLabel(fy: string): string {
  return `FY${Number(fy.slice(2)) - 1}`;
}

/**
 * The months of the window that belong to one financial year (July–June). The FY totals come
 * from the server; this only counts the months the window holds for the per-month line.
 */
export function monthsInFy(months: readonly PropertyMonthFiguresView[], fy: string): number {
  const year = Number(fy.slice(2));
  return months.filter((m) => {
    const [y = 0, mo = 0] = m.month.split("-").map(Number);
    return (mo >= 7 && y === year - 1) || (mo <= 6 && y === year);
  }).length;
}

/** A money tile; `share` renders the viewer's part-share line beneath the figure. */
function Tile({
  title,
  value,
  note,
  tone,
  share,
}: {
  title: string;
  value: ReactNode;
  note: ReactNode;
  tone?: "in" | "out" | undefined;
  share?: ReactNode | undefined;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="text-xs font-medium text-muted-foreground">{title}</div>
      <div
        className={
          tone === "in"
            ? "mt-1 text-2xl font-semibold tabular-nums text-money-in"
            : tone === "out"
              ? "mt-1 text-2xl font-semibold tabular-nums text-money-out"
              : "mt-1 text-2xl font-semibold tabular-nums text-foreground"
        }
      >
        {value}
      </div>
      <div className="mt-1 text-xs text-muted-foreground">{note}</div>
      {share}
    </div>
  );
}

/** "Your share (60%) · $X" — the figure scaled by basis points, whole figures always stand. */
export function ShareLine({ cents, shareBp }: { cents: number | null; shareBp: number | null }) {
  if (cents === null || shareBp === null) return null;
  const scaled =
    cents === 0 ? 0 : Math.sign(cents) * Math.round((Math.abs(cents) * shareBp) / 10_000);
  return (
    <div className="mt-1 text-xs text-muted-foreground tabular-nums" data-testid="share-line">
      Your share ({shareBp / 100}%) · {formatCents(scaled)}
    </div>
  );
}

/** Whether a `YYYY-MM` month falls in the given financial year (July–June). */
function inFy(monthId: string, fy: string): boolean {
  const year = Number(fy.slice(2));
  const [y = 0, mo = 0] = monthId.split("-").map(Number);
  return (mo >= 7 && y === year - 1) || (mo <= 6 && y === year);
}

/** At most this many category columns; a longer tail rolls into the trailing "Other costs". */
const COST_COLUMN_LIMIT = 4;
const OTHER_COSTS = "Other costs";

/**
 * The cost columns, from the categories the window actually holds: one per distinct name,
 * ordered by total cents descending, plus a trailing "Other costs" whenever names overflow
 * the limit or a cost carries no name at all.
 */
function costColumns(months: readonly PropertyMonthFiguresView[]): string[] {
  const totals = new Map<string, number>();
  let hasUnnamed = false;
  for (const m of months) {
    for (const cost of m.costsByCategory) {
      if (cost.name === null || cost.name === "") {
        hasUnnamed = true;
        continue;
      }
      totals.set(cost.name, (totals.get(cost.name) ?? 0) + cost.cents);
    }
  }
  const named = [...totals.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name]) => name);
  const top = named.slice(0, COST_COLUMN_LIMIT);
  return named.length > COST_COLUMN_LIMIT || hasUnnamed ? [...top, OTHER_COSTS] : top;
}

/** One FY's cents per column; unnamed and overflowed categories land in "Other costs". */
function fyCostRow(
  months: readonly PropertyMonthFiguresView[],
  fy: string,
  columns: readonly string[],
): number[] {
  const sums = new Map<string, number>();
  for (const m of months) {
    if (!inFy(m.month, fy)) continue;
    for (const cost of m.costsByCategory) {
      const key = cost.name === null || cost.name === "" ? OTHER_COSTS : cost.name;
      sums.set(key, (sums.get(key) ?? 0) + cost.cents);
    }
  }
  return columns.map((column) => {
    if (column !== OTHER_COSTS) return sums.get(column) ?? 0;
    let total = sums.get(OTHER_COSTS) ?? 0;
    for (const [name, cents] of sums) {
      if (!columns.includes(name)) total += cents;
    }
    return total;
  });
}

/** `FY2027` -> July-to-June dates, for the Transactions drill-down. */
function fyRange(fy: string): { from: string; to: string } {
  const year = Number(fy.slice(2));
  return { from: `${year - 1}-07-01`, to: `${year}-06-30` };
}

export function PropertySection({
  account,
  me,
  today,
}: {
  account: AccountView;
  me: Me;
  today: string;
}) {
  const view = useQuery({
    queryKey: ["accounts", "property", account.id],
    queryFn: () => fetchAccountProperty(account.id),
    retry: false,
  });
  if (view.isPending) return null;
  const data = view.isError ? { linked: false as const } : view.data;
  if (!data.linked || data.role !== "value") return null;
  const { property, figures, viewerShareBp } = data;
  const valueAccountId = property.valueAccountId;

  const thisFyName = fyLabel(today);
  const lastFyName = previousFyLabel(thisFyName);
  const thisFy = figures.fys.find((f) => f.fy === thisFyName) ?? null;
  const lastFy = figures.fys.find((f) => f.fy === lastFyName) ?? null;
  const thisFyMonths = thisFy === null ? 0 : monthsInFy(figures.months, thisFy.fy);
  const lastFyMonths = lastFy === null ? 0 : monthsInFy(figures.months, lastFy.fy);

  const ownersLine = account.owners.map((owner) => ({
    name:
      owner.personId === me.personId
        ? me.displayName
        : me.partner !== null && owner.personId === me.partner.personId
          ? me.partner.displayName
          : "Owner",
    shareBp: owner.shareBp,
    mine: owner.personId === me.personId,
  }));

  return (
    <section aria-labelledby="property-detail" data-testid="property-detail" className="mt-4">
      <div className="rounded-xl border bg-background px-4 py-3">
        <h3 id="property-detail" className="m-0 text-sm font-semibold text-foreground">
          {property.kind === "investment" ? "Investment property" : "Home"}
          {property.place === null ? "" : ` · ${property.place}`}
          {property.weeklyRentCents === null
            ? ""
            : ` · rented at ${formatCents(property.weeklyRentCents)} a week`}
        </h3>
        <p className="m-0 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {ownersLine.map((owner) => (
            <span key={owner.name} className="inline-flex items-center gap-1.5 tabular-nums">
              <span
                aria-hidden="true"
                className="inline-block size-2 rounded-full"
                style={{
                  backgroundColor: owner.mine ? me.colour || "currentColor" : "currentColor",
                }}
              />
              {owner.name} {owner.shareBp / 100}%
            </span>
          ))}
        </p>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Tile
            title="Value"
            value={figures.valuation === null ? "—" : formatWholeDollars(figures.valuation.cents)}
            note={
              figures.valuation === null ? (
                "Add a valuation to count this property."
              ) : (
                <>
                  you entered it {monthYearShort(figures.valuation.asOfMonth)} ·{" "}
                  <button
                    type="button"
                    className="text-xs font-semibold text-primary underline"
                    onClick={() => {
                      document
                        .getElementById("property-value-input")
                        ?.scrollIntoView({ block: "center" });
                      (
                        document.getElementById("property-value-input") as HTMLInputElement | null
                      )?.focus();
                    }}
                  >
                    Update
                  </button>
                </>
              )
            }
            share={<ShareLine cents={figures.valuation?.cents ?? null} shareBp={viewerShareBp} />}
          />
          <Tile
            title="Equity"
            value={figures.equityCents === null ? "—" : formatWholeDollars(figures.equityCents)}
            note={
              figures.equityCents === null
                ? "Add a valuation to count this property."
                : `value less the ${formatWholeDollars(figures.loanBalanceCents ?? 0)} loan (${
                    figures.lvrPermille === null ? "—" : Math.round(figures.lvrPermille / 10)
                  }% of value)`
            }
            share={<ShareLine cents={figures.equityCents} shareBp={viewerShareBp} />}
          />
          <NetCashTile
            title={`Net cash ${thisFyName} to date`}
            fy={thisFy}
            months={thisFyMonths}
            shareBp={viewerShareBp}
            valueAccountId={valueAccountId}
            today={today}
          />
          <NetCashTile
            title={`Net cash ${lastFyName}`}
            fy={lastFy}
            months={lastFyMonths}
            shareBp={viewerShareBp}
            valueAccountId={valueAccountId}
            today={today}
          />
        </div>

        <Suspense fallback={<div className="mt-4 h-72 w-full" aria-hidden="true" />}>
          <PropertyCashChart months={figures.months} rentColor={me.colour || "currentColor"} />
        </Suspense>

        {figures.gearing === null ? null : (
          <GearingCard gearing={figures.gearing} fy={lastFy} months={figures.months} />
        )}

        <FyTable
          figures={{ months: figures.months, fys: figures.fys }}
          shareBp={viewerShareBp}
          valueAccountId={valueAccountId}
          loanAccountId={property.loanAccountId}
        />

        <ValueAndLoanCard
          account={account}
          figures={figures}
          loanAccountId={property.loanAccountId}
          today={today}
        />
      </div>

      <OwnershipCard account={account} me={me} title="Who owns it" />
    </section>
  );
}

/** One net-cash tile for an FY: the figure, its per-month caption, and the missing state. */
function NetCashTile({
  title,
  fy,
  months,
  shareBp,
  valueAccountId,
  today,
}: {
  title: string;
  fy: PropertyFyFiguresView | null;
  months: number;
  shareBp: number | null;
  valueAccountId: string;
  today: string;
}) {
  const net = fy?.netCashCents ?? null;
  const range = fy === null ? null : fyRange(fy.fy);
  return (
    <Tile
      title={title === "" ? "Net cash" : title}
      value={net === null ? "—" : formatCents(net)}
      tone={net === null ? undefined : net < 0 ? "out" : "in"}
      note={
        fy === null
          ? "no activity yet"
          : net === null
            ? "waiting on interest entered from a statement"
            : months > 0
              ? `${formatCents(Math.round(net / months))} a month · ${dayMonthYear(range!.from)} – ${dayMonthYear(range!.to > today ? today : range!.to)}`
              : ""
      }
      share={<ShareLine cents={net} shareBp={shareBp} />}
    />
  );
}

/** "Negatively geared" / "Positively geared" from last FY's net cash, with the bar pair. */
function GearingCard({
  gearing,
  fy,
  months,
}: {
  gearing: { readonly label: "negative" | "positive" | "neutral"; readonly netCashCents: number };
  fy: PropertyFyFiguresView | null;
  months: readonly PropertyMonthFiguresView[];
}) {
  const label =
    gearing.label === "negative"
      ? "Negatively geared"
      : gearing.label === "positive"
        ? "Positively geared"
        : "Breaks even";
  const rent = fy?.rentCents ?? 0;
  const out = (fy?.enteredInterestCents ?? 0) + (fy?.costsCents ?? 0);
  const scale = Math.max(rent, out, 1);
  return (
    <div className="mt-4 border-t border-border pt-3" data-testid="gearing-card">
      <h4 className="m-0 text-sm font-semibold text-foreground">Gearing</h4>
      <p className="m-0 mt-1 text-2xl font-semibold text-foreground">{label}</p>
      <p className="m-0 mt-1 text-xs text-muted-foreground tabular-nums">
        {`Last FY ${gearing.netCashCents < 0 ? "short by " : "ahead by "}${formatCents(Math.abs(gearing.netCashCents))} · ${fy?.fy ?? ""}`}
      </p>
      <div className="mt-2 flex max-w-md flex-col gap-1" aria-hidden="true">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="w-16 shrink-0">Rent in</span>
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-border">
            <div
              className="h-full rounded-full bg-money-in"
              style={{ width: `${(rent / scale) * 100}%` }}
            />
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="w-16 shrink-0">Costs out</span>
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-border">
            <div
              className="h-full rounded-full bg-money-out"
              style={{ width: `${(out / scale) * 100}%` }}
            />
          </div>
        </div>
      </div>
      <p className="m-0 mt-2 text-xs text-muted-foreground">
        Based on the figures you entered — an estimate, not tax advice.
      </p>
    </div>
  );
}

/** "Rent and costs by financial year": last FY beside this FY to date, principal separate. */
function FyTable({
  figures,
  shareBp,
  valueAccountId,
  loanAccountId,
}: {
  figures: {
    readonly months: readonly PropertyMonthFiguresView[];
    readonly fys: readonly PropertyFyFiguresView[];
  };
  shareBp: number | null;
  valueAccountId: string;
  loanAccountId: string | null;
}) {
  if (figures.fys.length === 0) return null;
  const columns = costColumns(figures.months);
  // The out-of-pocket caption rides the most recent FY with a complete net cash — the
  // in-progress one is a gap until its interest is entered.
  const captionFy = figures.fys.find((f) => f.netCashCents !== null) ?? null;
  return (
    <div className="mt-4 border-t border-border pt-3" data-testid="property-fy-table">
      <h4 className="m-0 text-sm font-semibold text-foreground">
        Rent and costs by financial year
      </h4>
      <p className="m-0 mt-1 text-xs text-muted-foreground">
        Loan interest is entered from statements · drill into the figures for the transactions.
      </p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full border-collapse text-sm tabular-nums">
          <caption className="sr-only">
            Rent, loan interest, costs and net cash per financial year
          </caption>
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              <th scope="col" className="py-1.5 pr-3 font-medium">
                Financial year
              </th>
              <th scope="col" className="py-1.5 pr-3 text-right font-medium">
                Rent
              </th>
              <th scope="col" className="py-1.5 pr-3 text-right font-medium">
                Loan interest
              </th>
              {columns.map((name) => (
                <th key={name} scope="col" className="py-1.5 pr-3 text-right font-medium">
                  {name}
                </th>
              ))}
              <th scope="col" className="py-1.5 pr-3 text-right font-medium">
                Net cash
              </th>
              <th scope="col" className="py-1.5 text-right font-medium">
                Net cash per month
              </th>
            </tr>
          </thead>
          <tbody>
            {figures.fys.map((fy) => {
              const costs = fyCostRow(figures.months, fy.fy, columns);
              const months = monthsInFy(figures.months, fy.fy);
              const range = fyRange(fy.fy);
              const drill = { account: valueAccountId, from: range.from, to: range.to };
              return (
                <tr key={fy.fy} className="border-b border-border last:border-b-0 align-top">
                  <th scope="row" className="py-2 pr-3 text-left font-medium">
                    {fy.fy}
                  </th>
                  <td className="py-2 pr-3 text-right">
                    <Link
                      to="/transactions"
                      search={drill}
                      className="text-foreground underline-offset-2 hover:underline"
                    >
                      {formatCents(fy.rentCents)}
                    </Link>
                  </td>
                  <td className="py-2 pr-3 text-right">
                    {fy.enteredInterestCents === null ? (
                      loanAccountId === null ? (
                        <span className="text-muted-foreground">missing</span>
                      ) : (
                        <Link
                          to="/accounts/$id"
                          params={{ id: loanAccountId }}
                          className="text-muted-foreground underline-offset-2 hover:underline"
                        >
                          missing · add from a statement
                        </Link>
                      )
                    ) : (
                      formatCents(fy.enteredInterestCents)
                    )}
                  </td>
                  {costs.map((cents, index) => (
                    <td key={columns[index]} className="py-2 pr-3 text-right">
                      {formatCents(cents)}
                    </td>
                  ))}
                  <td className="py-2 pr-3 text-right font-semibold">
                    {fy.netCashCents === null ? (
                      <span className="font-normal text-muted-foreground">missing</span>
                    ) : (
                      <Link
                        to="/transactions"
                        search={drill}
                        className="text-foreground underline-offset-2 hover:underline"
                      >
                        {formatCents(fy.netCashCents)}
                      </Link>
                    )}
                    <ShareLine cents={fy.netCashCents} shareBp={shareBp} />
                  </td>
                  <td className="py-2 text-right">
                    {fy.netCashCents === null || months === 0
                      ? "—"
                      : formatCents(Math.round(fy.netCashCents / months))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <PrincipalCaption
        months={captionFy === null ? 0 : monthsInFy(figures.months, captionFy.fy)}
        netCashCents={captionFy?.netCashCents ?? null}
        principalCents={captionFy?.principalCents ?? 0}
      />
    </div>
  );
}

/** The out-of-pocket caption under the FY table (never counted into net cash). */
export function PrincipalCaption({
  netCashCents,
  principalCents,
  months,
}: {
  netCashCents: number | null;
  principalCents: number;
  months: number;
}) {
  if (netCashCents === null || months === 0) return null;
  const perMonth = (netCashCents - principalCents) / months;
  if (perMonth >= 0) return null;
  return (
    <p className="m-0 mt-2 text-xs text-muted-foreground">
      Principal isn’t a cost: it pays down your own loan. Counting it too, the property takes about{" "}
      {formatWholeDollars(Math.abs(Math.round(perMonth)))} a month out of pocket.
    </p>
  );
}

/** The "Value and loan" card: Update value through the snapshots route, and the loan row. */
function ValueAndLoanCard({
  account,
  figures,
  loanAccountId,
  today,
}: {
  account: AccountView;
  figures: {
    readonly valuation: { readonly cents: number; readonly asOfMonth: string } | null;
    readonly loanBalanceCents: number | null;
  };
  loanAccountId: string | null;
  today: string;
}) {
  const queryClient = useQueryClient();
  const [valueText, setValueText] = useState(
    figures.valuation === null ? "" : String(figures.valuation.cents / 100),
  );
  const [asOf, setAsOf] = useState(today);
  const [notice, setNotice] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const cents = valueText === "" ? undefined : parseCents(valueText);
  const update = useMutation({
    mutationFn: () => {
      if (cents === undefined || cents < 0) {
        throw new Error("Enter the value as an amount, like 860000.00");
      }
      return recordBalanceSnapshot(account.id, { asOf, balanceCents: cents });
    },
    onSuccess: () => {
      setNotice(null);
      setSaved(true);
      void queryClient.invalidateQueries({ queryKey: ["accounts", "property", account.id] });
      void queryClient.invalidateQueries({ queryKey: ["accounts", "one", account.id] });
      void queryClient.invalidateQueries({ queryKey: ["properties"] });
    },
    onError: (error) => setNotice(messageOf(error)),
  });

  return (
    <div className="mt-4 border-t border-border pt-3" data-testid="property-value-card">
      <h4 className="m-0 text-sm font-semibold text-foreground">Value and loan</h4>
      <p className="m-0 mt-1 text-xs text-muted-foreground">
        Pangolin doesn’t look up prices — enter what the property is worth.
      </p>
      <form
        className="mt-2 flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          update.mutate();
        }}
      >
        <label className="text-xs text-muted-foreground">
          Value
          <input
            id="property-value-input"
            type="text"
            inputMode="decimal"
            className="mt-1 block rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground"
            value={valueText}
            onChange={(event) => {
              setValueText(event.target.value);
              setSaved(false);
            }}
          />
        </label>
        <label className="text-xs text-muted-foreground">
          As of
          <input
            type="date"
            className="mt-1 block rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground"
            value={asOf}
            max={today}
            onChange={(event) => {
              setAsOf(event.target.value);
              setSaved(false);
            }}
          />
        </label>
        <button
          type="submit"
          className="rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-accent disabled:opacity-50"
          disabled={update.isPending || cents === undefined || cents < 0 || asOf === ""}
        >
          {update.isPending ? "Saving…" : "Update value"}
        </button>
      </form>
      {saved ? (
        <p className="m-0 mt-2 text-xs text-money-in" role="status">
          Valuation updated.
        </p>
      ) : null}
      {notice !== null ? (
        <p className="m-0 mt-2 text-xs text-destructive" role="alert">
          {notice}
        </p>
      ) : null}
      {loanAccountId === null ? (
        <p className="m-0 mt-3 text-sm text-muted-foreground">No loan linked yet.</p>
      ) : (
        <p className="m-0 mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm tabular-nums">
          <span>
            Linked loan ·{" "}
            {figures.loanBalanceCents === null
              ? "no balance recorded"
              : `${formatCents(figures.loanBalanceCents)} owed`}
          </span>
          <Link
            to="/accounts/$id"
            params={{ id: loanAccountId }}
            className="font-semibold text-primary underline"
          >
            View loan →
          </Link>
        </p>
      )}
    </div>
  );
}
