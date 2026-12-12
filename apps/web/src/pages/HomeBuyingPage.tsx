// `/planning/home-buying` (stories 15.1 + 15.3, HB-8 scenarios, HB-7 owned properties, HB-9
// saved plans): the lender-style borrowing hero on shared data. Every figure is the server's;
// the web only formats and relays (HB-12) —
// typed fields, the rate slider, the five assumption chips and the scenario cards post debounced
// asks, the last plan stays on screen while one is in flight (dimmed to 60%), and a failed
// recalc keeps the last figures with one plain message. The scenarios (story HB-8 entry 4) are
// page state only: the selected card's rate/term ride the existing top-level overrides, the
// `scenarios` array adds the rows the Scenarios card shows, and each card keeps its own
// property choices (entry 6) — flipping "Use equity | Sell it" moves the selected card's map,
// which rides the top level as the rate and term do. Saved plans (story HB-9 entry 7) store
// what the person typed, the cards and the server's headline; reopening replays the stored body
// through the same compute and puts the saved headline beside today's recalculation.
import { useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  HomeBuyingOverrides,
  HomeBuyingPropertyCard,
  HomeBuyingPropertyChoice,
  HomeBuyingScenarioInput,
  HomeBuyingStressView,
  HomePlanSaveBody,
  HomePlanView,
  ScenarioRow,
} from "../api.ts";
import { fetchHomePlans, saveHomePlan } from "../api.ts";
import { MascotIcon } from "../components/MascotLogo.tsx";
import { useHomeBuying } from "../hooks/useHomeBuying.ts";
import { formatWholeDollars, parseCents } from "../lib/money.ts";
import { quickRatePills } from "../lib/rate-pills.ts";
import { cn } from "../lib/utils.ts";

/** Money text with thousands separators stripped — display, never arithmetic. */
const parseMoney = (text: string): number | undefined => parseCents(text.replace(/[$,\s]/g, ""));

/** Whole dollars for a field's untouched echo: `$705,000` without the sign; blank with nothing to echo. */
const echoDollars = (cents: number | null): string =>
  cents === null ? "" : formatWholeDollars(cents).replace(/^\$/, "");

/**
 * A plain non-negative decimal-string percent — the exact shape the server's `ratePercentInput`
 * accepts (AD-13). The server sets no decimal places or ceiling, so neither does this: a derived
 * rate like `6.175` must pass, or the slider would show a fallback the plan never applied.
 */
const RATE_RE = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

type FieldKey =
  | "takeHome"
  | "usualSpending"
  | "deposit"
  | "homeCosts"
  | "termYears"
  | "annualRatePercent"
  | "calculatorAmountCents";

/** A null entry means untouched: the Pangolin-derived echo shows and nothing is sent. */
type TypedFields = Partial<Record<FieldKey, string>>;

function buildOverrides(fields: TypedFields): HomeBuyingOverrides {
  const overrides: Record<string, number | string> = {};
  const money = (key: "takeHome" | "usualSpending" | "deposit" | "homeCosts", wire: string) => {
    const text = fields[key];
    if (text === undefined) return;
    const cents = parseMoney(text);
    if (cents !== undefined && cents >= 0) overrides[wire] = cents;
  };
  money("takeHome", "takeHomeFortnightlyCents");
  money("usualSpending", "usualSpendingMonthlyCents");
  money("deposit", "depositCents");
  money("homeCosts", "homeCostsMonthlyCents");
  const term = fields.termYears;
  if (term !== undefined && /^\d+$/.test(term) && Number(term) >= 1 && Number(term) <= 50) {
    overrides.termYears = Number(term);
  }
  const rate = fields.annualRatePercent;
  if (rate !== undefined && RATE_RE.test(rate)) overrides.annualRatePercent = rate;
  const calcAmount = fields.calculatorAmountCents;
  if (calcAmount !== undefined) {
    const cents = parseMoney(calcAmount);
    if (cents !== undefined && cents >= 0) overrides.calculatorAmountCents = cents;
  }
  return overrides;
}

// ———— Scenario cards (story HB-8 entry 4) ————
// Page state — and since HB-9 entry 7 the set of cards is saved with a plan and rebuilt from
// the stored rows on reopen. The selected card's rate and term are what the request sends
// top-level — the hero path from 15.1 is untouched; the `scenarios` array only adds the
// response rows the cards echo. Junk typed mid-edit never reaches the wire: each field falls
// back to the last value the server applied at that index.

/** One scenario card as the page holds it; every figure stays the person's raw text. */
interface Scenario {
  readonly id: string;
  /** Committed already: the rename editor accepts 1–40 trimmed characters only. */
  name: string;
  /** Rate percent as typed — junk displays, but the wire carries `lastRate` meanwhile. */
  rate: string;
  /** The last rate text that passed the wire bounds. */
  lastRate: string;
  /** Rate variability in pp as typed; `""` and anything invalid ride nothing. */
  variability: string;
  /** Term in whole years as typed. */
  term: string;
  /** The last term text that passed the wire bounds. */
  lastTerm: number;
  /**
   * This card's own property choices (story HB-7 entry 6): property id → equity or sell.
   * Page state only — flipping back across scenario switches restores a property's pick.
   */
  propertyChoices: Record<string, "equity" | "sell">;
}

/** Position letters the mockup's discs show: A, B, C. */
const SCENARIO_LETTERS = ["A", "B", "C"] as const;

/** Fresh keys for card state — minted in handlers, never inside a state updater. */
let scenarioSeq = 0;
const nextScenarioId = (): string => `scenario-${String(++scenarioSeq)}`;

/** The wire bounds: a 0–100 % decimal string (the server's per-scenario `boundedPercent`). */
const isRateText = (text: string): boolean =>
  RATE_RE.test(text) && Number(text) >= 0 && Number(text) <= 100;

/** A whole-year term inside 1–50. */
const isTermText = (text: string): boolean =>
  /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= 50;

/** A 0–10 pp swing; `""`, zero and anything invalid ride no field (none shown, none sent). */
const scenarioVariability = (text: string): string | undefined =>
  RATE_RE.test(text) && Number(text) > 0 && Number(text) <= 10 ? text : undefined;

/** The swing editor's parse: clearing to empty or any parseable zero ("0", "0.0", "0.00")
 *  rides nothing; 0–10 rides as typed. */
const parseSwing = (text: string): string | undefined => {
  const trimmed = text.trim();
  if (trimmed === "") return "";
  const value = Number(trimmed);
  if (Number.isFinite(value) && value === 0) return "";
  return scenarioVariability(text);
};

/** The map as the wire carries it (entry 6): picks in insertion order; none picks nothing. */
function wirePropertyChoices(scenario: Scenario): readonly HomeBuyingPropertyChoice[] {
  return Object.entries(scenario.propertyChoices).map(([id, choice]) => ({ id, choice }));
}

/** One card's wire shape: mid-typing junk never travels — the last valid text does. */
function wireScenario(scenario: Scenario): HomeBuyingScenarioInput {
  const swing = scenarioVariability(scenario.variability);
  return {
    name: scenario.name,
    annualRatePercent: isRateText(scenario.rate) ? scenario.rate : scenario.lastRate,
    termYears: isTermText(scenario.term) ? Number(scenario.term) : scenario.lastTerm,
    ...(swing === undefined ? {} : { rateVariabilityPercent: swing }),
    properties: wirePropertyChoices(scenario),
  };
}

/** A removal parked for the Undo toast: the card, where it sat, and who was selected. */
interface UndoRemoval {
  readonly scenario: Scenario;
  readonly index: number;
  readonly selectedId: string;
}

// ———— Saved plans (story HB-9 entry 7) ————
// The row is the server's: typed inputs, cards and the headline triple it computed at save
// time. The page only replays the stored body through the existing compute ask — no client
// money math (HB-12) — and lines the saved triple up beside today's figures.

/** The row meta's timestamp: the mockup's "5 Oct 2026, 9:42 pm". */
function savedPlanTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString("en-AU", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      });
}

/** Saved vs today for one headline figure — the reopened plan's side-by-side stat tiles. */
function CompareTile({
  title,
  savedCents,
  todayCents,
  testid,
}: {
  readonly title: string;
  readonly savedCents: number;
  readonly todayCents: number | null;
  readonly testid: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-background p-3" data-testid={testid}>
      <div className="text-xs font-medium text-muted-foreground">{title}</div>
      <div className="mt-1 flex items-baseline justify-between gap-2 text-sm tabular-nums">
        <span className="text-muted-foreground">Saved</span>
        <b className="text-primary">{formatWholeDollars(savedCents)}</b>
      </div>
      <div className="mt-0.5 flex items-baseline justify-between gap-2 text-sm tabular-nums">
        <span className="text-muted-foreground">Today</span>
        <span className="font-semibold text-foreground">
          {todayCents === null ? "—" : formatWholeDollars(todayCents)}
        </span>
      </div>
    </div>
  );
}

const PILL =
  "inline-flex items-center gap-1 rounded-full border border-border bg-card px-3 py-1 text-xs tabular-nums text-foreground";
const PILL_ON = "border-primary bg-primary font-semibold text-primary-foreground";

/** The `.sc` card: letter disc (the accessible select), name with pencil, rows and caption. */
function ScenarioCard(props: {
  readonly scenario: Scenario;
  readonly index: number;
  /** The server's row at this index; undefined while the first scenarios ask is in flight. */
  readonly row: ScenarioRow | undefined;
  /** This card's property picks (entry 6), caption-ordered by the response's card order. */
  readonly chosen: readonly { readonly name: string; readonly choice: "equity" | "sell" }[];
  readonly selected: boolean;
  readonly removable: boolean;
  readonly editingName: boolean;
  readonly editingSwing: boolean;
  readonly onSelect: () => void;
  readonly onStartRename: () => void;
  readonly onCommitName: (name: string) => void;
  readonly onCancelRename: () => void;
  readonly onStartSwing: () => void;
  readonly onCommitSwing: (swing: string) => void;
  readonly onCancelSwing: () => void;
  readonly onRemove: () => void;
}) {
  const { scenario, index, row, selected } = props;
  const swing = scenarioVariability(scenario.variability);
  return (
    // Selection is the letter disc — the mockup's `.sh b`, pressed when the card drives the
    // hero. A whole-card click would put a dead mouse-only handler on a static div (or bury
    // the rename and remove buttons inside an interactive role, which axe forbids).
    <div
      className={cn(
        "rounded-xl border-2 p-3.5",
        selected ? "border-primary bg-card" : "border-border bg-card hover:border-primary/40",
      )}
      data-testid={`scenario-card-${String(index)}`}
    >
      <div className="mb-2 flex items-center gap-2">
        <button
          type="button"
          onClick={props.onSelect}
          aria-pressed={selected}
          aria-label={`Use ${scenario.name} to drive the number`}
          className={cn(
            "grid size-6 shrink-0 place-items-center rounded-full border text-xs font-semibold",
            selected
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border bg-background text-foreground",
          )}
          data-testid={`scenario-select-${String(index)}`}
        >
          {SCENARIO_LETTERS[index] ?? String(index + 1)}
        </button>
        {props.editingName ? (
          <span>
            <ChipEditor
              label="Scenario name"
              initial={scenario.name}
              suffix={undefined}
              parse={(text) => {
                const name = text.trim();
                return name !== "" && name.length <= 40 ? name : undefined;
              }}
              onCommit={props.onCommitName}
              onCancel={props.onCancelRename}
            />
          </span>
        ) : (
          <>
            <span className="truncate text-sm font-semibold">{scenario.name}</span>
            <button
              type="button"
              onClick={props.onStartRename}
              aria-label={`Rename ${scenario.name}`}
              className="text-muted-foreground"
              data-testid={`scenario-rename-${String(index)}`}
            >
              <ChipPencil />
            </button>
            {props.removable && (
              <button
                type="button"
                onClick={props.onRemove}
                aria-label={`Remove ${scenario.name}`}
                className="ml-auto text-xs text-muted-foreground hover:text-destructive"
                data-testid={`scenario-remove-${String(index)}`}
              >
                Remove
              </button>
            )}
          </>
        )}
      </div>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Rate</dt>
        <dd className="m-0 text-right font-semibold tabular-nums">
          {row === undefined ? "—" : `${row.annualRatePercent}%`}
        </dd>
        <dt className="text-muted-foreground">Repayments</dt>
        <dd className="m-0 text-right font-semibold tabular-nums">
          {row === undefined ? "—" : `${formatWholeDollars(row.repaymentMonthlyCents)} / mo`}
        </dd>
        <dt className="text-muted-foreground">Left for actual life</dt>
        <dd className="m-0 text-right font-semibold tabular-nums">
          {row === undefined
            ? "—"
            : `${formatWholeDollars(row.leftForActualLifeFortnightlyCents)} / fn`}
        </dd>
      </dl>
      {/* The caption (story HB-8 entry 4): the applied term, and the typed ± swing when the card
          carries one — HB-3's typed per-scenario field, inert on the maths this entry. */}
      <div
        className="mt-2.5 flex items-center gap-1 text-xs text-muted-foreground"
        data-testid={`scenario-caption-${String(index)}`}
      >
        {props.editingSwing ? (
          <span>
            <ChipEditor
              label="Rate variability"
              initial={scenario.variability}
              suffix="% swing"
              parse={parseSwing}
              onCommit={props.onCommitSwing}
              onCancel={props.onCancelSwing}
            />
          </span>
        ) : (
          <>
            <span>
              {row === undefined ? scenario.term : String(row.termYears)} years
              {swing !== undefined && ` \u00b7 \u00b1${swing}% rate swing`}
              {/* Entry 6: each of this card's property picks, named the way the card reads. */}
              {props.chosen.map(
                (pick) =>
                  ` \u00b7 ${pick.name}: ${pick.choice === "equity" ? "use equity" : "sell it"}`,
              )}
            </span>
            <button
              type="button"
              onClick={props.onStartSwing}
              aria-label={`Rate variability for ${scenario.name}`}
              className="text-muted-foreground"
              data-testid={`scenario-swing-${String(index)}`}
            >
              <ChipPencil />
            </button>
          </>
        )}
      </div>
      {selected && (
        <div className="mt-2.5 text-xs font-semibold text-primary">Drives the number above</div>
      )}
    </div>
  );
}

/** The next pay date as people read it: "15 Jul". Display only. */
function payDayLabel(isoDay: string): string {
  return new Date(`${isoDay}T00:00:00Z`).toLocaleDateString("en-AU", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

const SOURCE_BADGE =
  "rounded-full px-2 py-0.5 text-[10px] font-semibold data-[source=fromPangolin]:bg-primary/10 data-[source=fromPangolin]:text-primary data-[source=typed]:bg-muted data-[source=typed]:text-muted-foreground";

interface MoneyFieldProps {
  readonly id: string;
  readonly label: string;
  readonly source: "fromPangolin" | "typed";
  readonly value: string;
  readonly onChange: (text: string) => void;
  readonly suffix?: string | undefined;
  readonly placeholder?: string | undefined;
}

/** One tagged money input: `$` prefix, plain text, the Pangolin/typed badge the mockup shows. */
function MoneyField({ id, label, source, value, onChange, suffix, placeholder }: MoneyFieldProps) {
  return (
    <label htmlFor={id} className="flex flex-col gap-1">
      <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        {label}
        <span className={SOURCE_BADGE} data-source={source}>
          {source === "fromPangolin" ? "from Pangolin" : "typed"}
        </span>
      </span>
      <span className="flex items-center gap-1 rounded-lg border border-border bg-background px-2 py-1.5 text-sm tabular-nums">
        <span className="text-muted-foreground" aria-hidden="true">
          $
        </span>
        <input
          id={id}
          type="text"
          inputMode="decimal"
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          className="min-w-0 flex-1 bg-transparent outline-none"
          data-testid={`${id}-input`}
        />
        {suffix !== undefined && <span className="text-xs text-muted-foreground">{suffix}</span>}
      </span>
    </label>
  );
}

interface TileProps {
  readonly title: string;
  readonly value: string;
  readonly note: string;
  readonly accent?: boolean;
  readonly testid: string;
}

/** The mockup's stat tile: label, big figure, one caption line. */
function Tile({ title, value, note, accent = false, testid }: TileProps) {
  return (
    <div className="rounded-lg border border-border bg-background p-3" data-testid={testid}>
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

/** One bar's fill width: the row's left as a share of the largest row — presentation only,
 *  the money itself is the server's (HB-12). A negative row clamps to an empty bar. */
function stressBarWidth(leftCents: number, maxLeftCents: number): string {
  if (maxLeftCents <= 0) return "0%";
  return `${((Math.max(leftCents, 0) / maxLeftCents) * 100).toFixed(1)}%`;
}

const STRESS_BAR = "h-2.5 overflow-hidden rounded-full border border-border bg-background";
const STRESS_FILL = "block h-full rounded-full bg-border";

/**
 * The "What's left if rates misbehave" card (story HB-6 entry 5, mockup :244–247): one `.sb`
 * bar row per scenario rate plus the hatched stress row, every row re-pricing the SAME loan
 * — only the rate moves. The selected card's row sits bold with a primary fill, like `.sb.on`.
 * Below the bars: the pass chip when the stress row survives usual spending, a plain warning
 * with the monthly shortfall when it doesn't, and wording that invites the missing figure
 * when take-home pay or usual spending is unknown — never a pass on an unknown.
 */
function StressCard(props: {
  readonly stress: HomeBuyingStressView;
  readonly scenarios: readonly Scenario[];
  readonly selectedIndex: number;
  /** The plan rate the hatched row sits above — the caption's "plan rate plus 3%". */
  readonly ratePercent: string;
  readonly takeHomeKnown: boolean;
  /** Hero borrow for the caption's "same loan" clause; null until there's a hero. */
  readonly heroBorrowCents: number | null;
  readonly termYears: number;
}) {
  const { stress, scenarios, selectedIndex, ratePercent, takeHomeKnown, heroBorrowCents } = props;
  const maxLeftCents = Math.max(0, ...stress.rows.map((row) => row.leftMonthlyCents));
  const afterSpendingCents = stress.leftAfterSpendingMonthlyCents;
  return (
    <div className="mt-4 rounded-xl border border-border bg-card p-4" data-testid="stress-card">
      <h3 className="m-0 text-sm font-semibold">What&#8217;s left if rates misbehave</h3>
      <p className="m-0 mt-1 text-xs text-muted-foreground">
        Monthly, after repayments and home costs
      </p>
      <div className="mt-3 flex flex-col gap-3">
        {stress.rows.map((row, index) => {
          const selected = !row.isStress && index === selectedIndex;
          return (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: read-only rows, the request index is their identity
              key={`${index}:${row.annualRatePercent}`}
              className={cn(
                "grid grid-cols-[96px_1fr_74px] items-center gap-2.5 text-[13px] tabular-nums",
                selected ? "font-semibold text-foreground" : "text-muted-foreground",
              )}
              data-testid={`stress-row-${index}`}
            >
              <span className="truncate">
                {row.isStress
                  ? `+${stress.bufferPercentagePoints}% \u00b7 ${row.annualRatePercent}%`
                  : `${scenarios[index]?.name ?? "?"} \u00b7 ${row.annualRatePercent}%`}
              </span>
              {/* Widths are a share of the largest row — the mockup's `.sb .tr`, no money here. */}
              <div className={STRESS_BAR} aria-hidden="true">
                <i
                  className={cn(
                    STRESS_FILL,
                    row.isStress
                      ? "bg-[repeating-linear-gradient(135deg,var(--border)_0_4px,var(--background)_4px_8px)]"
                      : selected && "bg-primary",
                  )}
                  style={{ width: stressBarWidth(row.leftMonthlyCents, maxLeftCents) }}
                />
              </div>
              <b className="text-right font-semibold text-foreground">
                {formatWholeDollars(row.leftMonthlyCents)}
              </b>
            </div>
          );
        })}
      </div>

      {stress.survivesRateJump ? (
        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          {/* The mockup's `.achip.pass` (:192): accent fill, primary text. */}
          <span
            className="inline-flex items-center gap-1.5 rounded-md border border-accent bg-accent px-2.5 py-1 text-xs font-semibold text-primary"
            data-testid="stress-pass"
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
            Survives a {stress.bufferPercentagePoints}% rate jump ({stress.stressAnnualRatePercent}
            %)
          </span>
        </div>
      ) : (
        <p className="m-0 mt-3.5 text-xs text-warning" data-testid="stress-warning">
          {!takeHomeKnown ? (
            <>
              We can&#8217;t see shared pay yet — type your take-home pay and we&#8217;ll run the
              check.
            </>
          ) : afterSpendingCents === null ? (
            <>
              Share or type your usual spending and we&#8217;ll check you survive the{" "}
              {stress.stressAnnualRatePercent}% rate.
            </>
          ) : (
            <>
              Doesn&#8217;t survive the jump — {formatWholeDollars(-afterSpendingCents)} a month
              short at {stress.stressAnnualRatePercent}%.
            </>
          )}
        </p>
      )}

      <p className="m-0 mt-3 text-xs text-muted-foreground" data-testid="stress-caption">
        The hatched row is the lender&#8217;s test rate: {ratePercent}% plus{" "}
        {stress.bufferPercentagePoints}%. Every row keeps the same loan
        {heroBorrowCents === null
          ? "."
          : `, ${formatWholeDollars(heroBorrowCents)} over ${props.termYears} years.`}
      </p>
    </div>
  );
}

// ———— "Properties you already own" (story HB-7 entry 6) ————
// The mockup's `.prop` anatomy: house mark, name, a `seg`-style "Use equity | Sell it" group,
// the Value/Loan/Rent/Yours dl and one result line per active choice. Every figure is the
// server's; the page only relays the flip (per scenario) back into the request.

const SEG_OPTION = "px-2.5 py-1 text-xs";
const SEG_ON = "bg-primary font-semibold text-primary-foreground";
const SEG_OFF = "bg-background text-foreground";

/** The mockup's house mark. */
function HouseIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 11l9-7 9 7" />
      <path d="M5 9.5V20h14V9.5" />
    </svg>
  );
}

/** The muted card's lock. */
function LockIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}

/**
 * The mockup's `.seg`: a labelled group with two pressed-until-flipped options, the scenario
 * disc's idiom. Clicking the lit option clears the pick — a property back to "not in the plan".
 */
function PropertySegment(props: {
  readonly id: string;
  readonly name: string;
  readonly choice: "equity" | "sell" | undefined;
  readonly disabled: boolean;
  readonly onFlip: (choice: "equity" | "sell") => void;
}) {
  const option = (value: "equity" | "sell", label: string) => (
    <button
      type="button"
      disabled={props.disabled}
      aria-pressed={props.choice === value}
      onClick={() => props.onFlip(value)}
      className={cn(
        SEG_OPTION,
        props.choice === value ? SEG_ON : SEG_OFF,
        props.disabled && "cursor-not-allowed opacity-50",
      )}
      data-testid={`property-choice-${props.id}-${value}`}
    >
      {label}
    </button>
  );
  return (
    // biome-ignore lint/a11y/useSemanticElements: a pill toggle, not a form fieldset
    <span
      role="group"
      aria-label={`${props.name} in this plan`}
      className="inline-flex overflow-hidden rounded-lg border border-border"
    >
      {option("equity", "Use equity")}
      <span className="w-px bg-border" aria-hidden="true" />
      {option("sell", "Sell it")}
    </span>
  );
}

const PROPERTY_DT = "text-muted-foreground";
const PROPERTY_DD = "m-0 text-right font-semibold tabular-nums";

/** One usable shared card: dl of the whole-property figures plus the active choice's result. */
function PropertyEntry(props: {
  readonly card: HomeBuyingPropertyCard;
  readonly choice: "equity" | "sell" | undefined;
  /** The lender rent chip — the equity line's "counts as income at 80%" echo. */
  readonly rentIncludedPercent: string;
  readonly onFlip: (choice: "equity" | "sell") => void;
}) {
  const { card, choice } = props;
  const shareText = `${String(card.shareBp / 100)}%`;
  return (
    <div
      className="rounded-lg border border-border bg-background p-3"
      data-testid={`property-entry-${card.id}`}
    >
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground">
          <HouseIcon />
        </span>
        <b className="text-sm">{card.name}</b>
        <span className="ml-auto">
          <PropertySegment
            id={card.id}
            name={card.name}
            choice={choice}
            disabled={false}
            onFlip={props.onFlip}
          />
        </span>
      </div>
      <dl className="m-0 mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className={PROPERTY_DT}>Value</dt>
        <dd className={PROPERTY_DD}>{formatWholeDollars(card.valueCents)}</dd>
        <dt className={PROPERTY_DT}>Loan</dt>
        <dd className={PROPERTY_DD}>{formatWholeDollars(card.loanBalanceCents)}</dd>
        <dt className={PROPERTY_DT}>Rent</dt>
        <dd className={PROPERTY_DD}>
          {card.rentMonthlyCents === 0
            ? "\u2014"
            : `${formatWholeDollars(card.rentMonthlyCents)} / mo`}
        </dd>
        <dt className={PROPERTY_DT}>Yours</dt>
        <dd className={PROPERTY_DD}>
          {card.ownerLabel === "" ? shareText : `${card.ownerLabel} ${shareText}`}
        </dd>
      </dl>
      {choice === "equity" && (
        <p
          className="m-0 mt-2.5 text-xs text-muted-foreground"
          data-testid={`property-result-${card.id}`}
        >
          Usable equity <b className="text-foreground">{formatWholeDollars(card.equityCents)}</b>{" "}
          (80% of value, less the loan) goes to the deposit. Rent counts as income at{" "}
          {props.rentIncludedPercent}%.
        </p>
      )}
      {choice === "sell" && (
        <div
          className="mt-2.5 text-xs text-muted-foreground"
          data-testid={`property-result-${card.id}`}
        >
          <p className="m-0">
            About <b className="text-foreground">{formatWholeDollars(card.saleProceedsCents)}</b> to
            the deposit; rent and repayments drop out.
          </p>
          <p className="m-0 mt-0.5">
            After 2.5% selling costs ({formatWholeDollars(card.sellingCostsCents)}) and a CGT
            estimate ({formatWholeDollars(card.cgtCents)}) &#8212; estimate, not tax advice.
          </p>
        </div>
      )}
    </div>
  );
}

/** The muted "Not in shared plans" entry: a name, a lock, and controls that do nothing. */
function MutedPropertyEntry(props: { readonly id: string; readonly name: string }) {
  return (
    <div
      className="rounded-lg border border-dashed border-border bg-background p-3 opacity-70"
      data-testid={`property-muted-${props.id}`}
    >
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground">
          <LockIcon />
        </span>
        <b className="text-sm">{props.name}</b>
        <span className="text-xs text-muted-foreground">Not in shared plans</span>
        <span className="ml-auto">
          <PropertySegment
            id={props.id}
            name={props.name}
            choice={undefined}
            disabled
            onFlip={() => undefined}
          />
        </span>
      </div>
    </div>
  );
}

// The "Lender-style estimate" card's assumptions row (story 15.3). The mockup's `.achip`
// anatomy (:188-193): label, value, pencil; a 6px primary dot and a reset link once a value
// differs from its default, and a row-end "Reset all". Inline class constants — the house
// style, no generic Chip component.
const CHIP_ROW = "mt-3 flex flex-wrap items-center gap-2";
const CHIP =
  "inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground";
const CHIP_KEY = "text-muted-foreground";
const CHIP_EDIT = "cursor-pointer";
const CHIP_DOT = "inline-block size-[6px] shrink-0 rounded-full bg-primary";
const CHIP_RESET = "ml-0.5 cursor-pointer text-xs text-primary underline";
const CHIP_INPUT = "w-16 rounded border border-border bg-card px-1 py-0.5 text-xs tabular-nums";

/** The mockup's pencil, the chip's edit affordance. */
function ChipPencil() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 20h4L19 9l-4-4L4 16z" />
      <path d="M13.5 6.5l4 4" />
    </svg>
  );
}

/** The five overridable lender assumptions, keyed by their wire names. */
type ChipKey =
  | "bufferPercentagePoints"
  | "livingExpensesMonthlyCents"
  | "rentIncludedPercent"
  | "cardRatePercentPerMonth"
  | "dtiMultiple";

type ChipEdits = Pick<HomeBuyingOverrides, ChipKey>;

/** Drop one chip's override; `undefined` is "back to the server's default". */
function withoutEdit<K extends ChipKey>(edits: ChipEdits, key: K): ChipEdits {
  const next = { ...edits };
  delete next[key];
  return next;
}

/** A decimal-string number inside `[min, max]`; anything else never reaches the request. */
function decimalWithin(min: number, max: number) {
  return (text: string): string | undefined =>
    RATE_RE.test(text) && Number(text) >= min && Number(text) <= max ? text : undefined;
}

/**
 * One chip value editing in place, the AssumptionChips idiom: commits on Enter or blur, only
 * valid text ever reaches the server (invalid text keeps the editor open and marked), Escape
 * cancels — and so does committing text unchanged, which must never record an override.
 */
function ChipEditor<V>(props: {
  readonly label: string;
  readonly initial: string;
  readonly suffix: string | undefined;
  readonly parse: (text: string) => V | undefined;
  readonly onCommit: (value: V) => void;
  readonly onCancel: () => void;
}) {
  const [text, setText] = useState(props.initial);
  const [invalid, setInvalid] = useState(false);
  const commit = () => {
    // Untouched text is not an edit: committing the pre-fill would dot the chip and, on the
    // living chip, pin the rounded whole-dollar echo as a real cents override.
    if (text === props.initial) {
      props.onCancel();
      return;
    }
    const value = props.parse(text);
    if (value === undefined) {
      setInvalid(true);
      return;
    }
    props.onCommit(value);
  };
  return (
    <span className="inline-flex items-center gap-1">
      <input
        value={text}
        aria-label={`${props.label} value`}
        aria-invalid={invalid}
        // biome-ignore lint/a11y/noAutofocus: the inline editor opens on the person's click
        autoFocus
        onChange={(event) => {
          setText(event.target.value);
          setInvalid(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          if (event.key === "Escape") props.onCancel();
        }}
        onBlur={commit}
        className={cn(CHIP_INPUT, invalid && "border-destructive")}
        data-testid={`chip-input-${props.label.toLowerCase().replace(/[^a-z]+/g, "-")}`}
      />
      {props.suffix !== undefined && <span aria-hidden="true">{props.suffix}</span>}
    </span>
  );
}

/** One `.achip`: label, value with the pencil, a dot and a reset once changed. */
function LenderChip<V>(props: {
  readonly testid: string;
  readonly label: string;
  readonly valueText: string;
  readonly changed: boolean;
  readonly editing: boolean;
  readonly initial: string;
  readonly suffix: string | undefined;
  readonly parse: (text: string) => V | undefined;
  readonly onEdit: () => void;
  readonly onCommit: (value: V) => void;
  readonly onCancel: () => void;
  readonly onReset: () => void;
}) {
  return (
    <span className={CHIP} data-testid={`lender-chip-${props.testid}`}>
      <span className={CHIP_KEY}>{props.label}</span>
      {props.editing ? (
        <ChipEditor
          label={props.label}
          initial={props.initial}
          suffix={props.suffix}
          parse={props.parse}
          onCommit={props.onCommit}
          onCancel={props.onCancel}
        />
      ) : (
        <button
          type="button"
          onClick={props.onEdit}
          aria-label={`${props.label}: ${props.valueText}. Edit`}
          className={CHIP_EDIT}
        >
          <span className="tabular-nums">{props.valueText}</span>
          {props.changed && <span role="img" aria-label="changed" className={CHIP_DOT} />}
          <ChipPencil />
        </button>
      )}
      {/* While an editor is open its reset is hidden: clicking one would blur-commit first. */}
      {props.changed && !props.editing && (
        <button
          type="button"
          onClick={props.onReset}
          aria-label={`Reset ${props.label.toLowerCase()}`}
          className={CHIP_RESET}
        >
          reset
        </button>
      )}
    </span>
  );
}

/**
 * `/planning/home-buying`: what we could borrow, on data both partners can see. The hero card
 * carries the lender-style borrow figure, the "place up to" deposit line, the rate slider
 * (4–10%, step 0.05, slide or type) and the repayment / left-for-actual-life tiles; below sit
 * the "Lender-style estimate" card — five clickable assumption chips and the Simple /
 * Lender-style / Debt-to-income tiles — the tagged inputs card, the repayment calculator and
 * the "Saved plans" card (story HB-9 entry 7): save what the planner holds, reopen a stored
 * plan and see its headline beside today's recalculation.
 * No shared income opens the empty planner; no headroom earns a plain warning instead of a
 * hero number.
 */
export function HomeBuyingPage() {
  // The cash-flow glimpse hands its pill rate over as `?rate=` (story HB-13 entry 8): it
  // seeds the typed fields once at mount, so the very first ask carries the rate and the hero
  // opens at it with the same pill pressed. An effect would be too late — `useHomeBuying`'s
  // first ask is immediate, its debounce only delaying later edits — and with a seeded card
  // this lands exactly where `applyRateToSelected` would have put it.
  const search = useSearch({ from: "/planning/home-buying" });
  const [fields, setFields] = useState<TypedFields>(() =>
    search.rate === undefined ? {} : { annualRatePercent: search.rate },
  );
  // The assumption-chip overrides (story 15.3): page state and the request body only —
  // nothing is stored, the server defaults what is absent.
  const [chipEdits, setChipEdits] = useState<ChipEdits>({});
  const [editingChip, setEditingChip] = useState<ChipKey | null>(null);
  // The scenario cards (story HB-8 entry 4): page state only, never stored. Seeded once when
  // the first plan lands, from the rate and term that plan actually applied — the opening view
  // keeps the Pangolin figures under a name.
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingNameId, setEditingNameId] = useState<string | null>(null);
  const [editingSwingId, setEditingSwingId] = useState<string | null>(null);
  const [undoRemoval, setUndoRemoval] = useState<UndoRemoval | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seededRef = useRef(false);
  // Saved plans (story HB-9 entry 7): the shared rows, the draft name beside "Save plan",
  // and the row whose headline sits beside today's recalculation. A failed list read simply
  // leaves the pinned empty state.
  const [savedPlans, setSavedPlans] = useState<HomePlanView[]>([]);
  const [nameDraft, setNameDraft] = useState("");
  const [saveFailed, setSaveFailed] = useState(false);
  const [openedPlan, setOpenedPlan] = useState<HomePlanView | null>(null);
  const loadPlans = useCallback(() => {
    fetchHomePlans()
      .then(setSavedPlans)
      .catch(() => setSavedPlans([]));
  }, []);
  useEffect(() => {
    loadPlans();
  }, [loadPlans]);

  const selectedIndex = Math.max(
    0,
    scenarios.findIndex((s) => s.id === selectedId),
  );
  const selected = scenarios[selectedIndex];

  /** Entry-6 captions: a card's picks, named in the response's card order (muted rows aside). */
  const chosenFor = (scenario: Scenario) => {
    const picks: { name: string; choice: "equity" | "sell" }[] = [];
    for (const view of plan?.properties ?? []) {
      if ("muted" in view) continue;
      const choice = scenario.propertyChoices[view.id];
      if (choice !== undefined) picks.push({ name: view.name, choice });
    }
    return picks;
  };

  // The request (Design Notes): the selected card's rate and term ride the existing top-level
  // overrides — the hero path from 15.1 is untouched — and the array only adds the rows. A
  // stale pre-seed `fields` entry loses to the explicit keys below.
  const overrides = useMemo<HomeBuyingOverrides>(() => {
    const base = { ...buildOverrides(fields), ...chipEdits };
    if (scenarios.length === 0) return base;
    const wire = scenarios.map((s) => wireScenario(s));
    const chosen = wire[selectedIndex] ?? wire[0]!;
    return {
      ...base,
      annualRatePercent: chosen.annualRatePercent,
      termYears: chosen.termYears,
      scenarios: wire,
      // The active card's property choices ride the top level (entry 6) — like the rate and
      // term do — and the key's presence is what answers the `properties` view at all.
      properties: chosen.properties ?? [],
    };
  }, [fields, chipEdits, scenarios, selectedIndex]);
  const state = useHomeBuying(overrides);
  const plan = state.plan;

  // Seed once, from the first plan's applied rate/term — never before there is a plan to echo.
  useEffect(() => {
    if (seededRef.current || plan === null) return;
    seededRef.current = true;
    const id = nextScenarioId();
    const rate = plan.inputs.annualRatePercent;
    const term = String(plan.inputs.termYears);
    setScenarios([
      {
        id,
        name: "Today\u2019s rate",
        rate,
        lastRate: rate,
        variability: "",
        term,
        lastTerm: plan.inputs.termYears,
        propertyChoices: {},
      },
    ]);
    setSelectedId(id);
  }, [plan]);

  // The hero's rate/term and the calculator's rate edit the selected card once scenarios
  // exist — the card drives the top-level, not the old free-floating field.
  const applyRateToSelected = (text: string) => {
    if (scenarios.length === 0) {
      setFields((before) => ({ ...before, annualRatePercent: text }));
      return;
    }
    setScenarios((before) =>
      before.map((s) =>
        s.id === selectedId
          ? { ...s, rate: text, ...(isRateText(text) ? { lastRate: text } : {}) }
          : s,
      ),
    );
  };
  const applyTermToSelected = (text: string) => {
    if (scenarios.length === 0) {
      setFields((before) => ({ ...before, termYears: text }));
      return;
    }
    setScenarios((before) =>
      before.map((s) =>
        s.id === selectedId
          ? { ...s, term: text, ...(isTermText(text) ? { lastTerm: Number(text) } : {}) }
          : s,
      ),
    );
  };

  const selectScenario = (id: string) => setSelectedId(id);

  const addScenario = () => {
    if (scenarios.length >= 3) return;
    // Add duplicates the selected card's inputs, named by its position letter (B, C).
    const id = nextScenarioId();
    setScenarios((before) => {
      const source = before.find((s) => s.id === selectedId) ?? before[before.length - 1];
      if (source === undefined) return before;
      const letter = SCENARIO_LETTERS[before.length] ?? String(before.length + 1);
      return [
        ...before,
        { ...source, id, name: letter, propertyChoices: { ...source.propertyChoices } },
      ];
    });
    setSelectedId(id);
  };

  /**
   * Flip a property on the SELECTED card (entry 6): the pick belongs to that scenario alone,
   * so switching cards switches the card's choices too. Clicking the lit option clears the pick.
   */
  const flipProperty = (propertyId: string, choice: "equity" | "sell") => {
    setScenarios((before) =>
      before.map((s) => {
        if (s.id !== selectedId) return s;
        const next = { ...s.propertyChoices };
        if (next[propertyId] === choice) delete next[propertyId];
        else next[propertyId] = choice;
        return { ...s, propertyChoices: next };
      }),
    );
  };

  const removeScenario = (id: string) => {
    const index = scenarios.findIndex((s) => s.id === id);
    if (index < 0 || scenarios.length <= 1) return;
    const removed = scenarios[index]!;
    setScenarios((before) => before.filter((s) => s.id !== id));
    // Only removing the SELECTED card moves the selection — to its neighbour: the next card,
    // or the last one left. A non-selected card going must not drag the hero to another rate.
    if (selectedId === id) {
      const neighbour = scenarios[index + 1] ?? scenarios[index - 1];
      setSelectedId(neighbour?.id ?? null);
    }
    if (editingNameId === id) setEditingNameId(null);
    if (editingSwingId === id) setEditingSwingId(null);
    setUndoRemoval({ scenario: removed, index, selectedId: selectedId ?? removed.id });
    if (undoTimerRef.current !== null) clearTimeout(undoTimerRef.current);
    undoTimerRef.current = setTimeout(() => {
      setUndoRemoval(null);
      undoTimerRef.current = null;
    }, 10_000);
  };

  const undoRemove = () => {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    const removal = undoRemoval;
    setUndoRemoval(null);
    if (removal === null) return;
    // Back at its original index with the selection restored — but only when the card really
    // comes back: three can't go to four, so an Undo after fresh adds just dismisses the toast.
    // Restoring the selection without the insert would name a card that isn't there, unpressing
    // every disc and deadening the rate and term fields.
    if (scenarios.length >= 3 || scenarios.some((s) => s.id === removal.scenario.id)) return;
    const next = [...scenarios];
    next.splice(removal.index, 0, removal.scenario);
    setScenarios(next);
    setSelectedId(removal.selectedId);
  };

  /**
   * Save the planner as it stands (story HB-9 entry 7): insert-only, so "save a change" is
   * simply saving again. The body mirrors the live request — typed money, the selected card's
   * rate/term (via `overrides`), the chips, the cards and the selected card's choices — minus
   * the calculator amount, which is never stored. The server refuses (400) while there is no
   * hero, which the disabled button already mirrors.
   */
  const saveNow = async () => {
    const name = nameDraft.trim();
    if (hero === null || name === "") return;
    setSaveFailed(false);
    const {
      properties: topChoices,
      scenarios: scenarioWire,
      calculatorAmountCents: _calculator,
      ...typed
    } = overrides;
    const body: HomePlanSaveBody = {
      name,
      inputs: {
        ...typed,
        ...(selected === undefined ? {} : { selectedScenarioName: selected.name }),
      },
      ...(scenarioWire === undefined ? {} : { scenarios: scenarioWire }),
      ...(topChoices === undefined ? {} : { properties: topChoices }),
    };
    try {
      await saveHomePlan(body);
    } catch {
      setSaveFailed(true);
      return;
    }
    setNameDraft("");
    // The list refresh carries its own catch inside `loadPlans`: a save that landed must not
    // read as failed just because the refetch did not.
    loadPlans();
  };

  /**
   * Reopen a saved plan (HB-9): its stored body becomes the live ask and its headline is put
   * beside today's recalculation. Echoes ride exact cents — `String(cents / 100)` round-trips
   * every cent through `parseMoney`, where a whole-dollar echo would lose them and the replay
   * would ask for a different plan than the one that produced the stored headline.
   */
  const openPlan = (view: HomePlanView) => {
    // A parked Undo or an open editor must not survive underneath replaced cards.
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setUndoRemoval(null);
    setEditingChip(null);
    setEditingNameId(null);
    setEditingSwingId(null);

    const stored = view.inputs;
    const centsText = (cents: number | undefined): string | undefined =>
      cents === undefined ? undefined : String(cents / 100);
    const takeHome = centsText(stored.takeHomeFortnightlyCents);
    const usualSpending = centsText(stored.usualSpendingMonthlyCents);
    const deposit = centsText(stored.depositCents);
    const homeCosts = centsText(stored.homeCostsMonthlyCents);
    setFields({
      ...(takeHome === undefined ? {} : { takeHome }),
      ...(usualSpending === undefined ? {} : { usualSpending }),
      ...(deposit === undefined ? {} : { deposit }),
      ...(homeCosts === undefined ? {} : { homeCosts }),
    });
    setChipEdits({
      ...(stored.bufferPercentagePoints === undefined
        ? {}
        : { bufferPercentagePoints: stored.bufferPercentagePoints }),
      ...(stored.livingExpensesMonthlyCents === undefined
        ? {}
        : { livingExpensesMonthlyCents: stored.livingExpensesMonthlyCents }),
      ...(stored.rentIncludedPercent === undefined
        ? {}
        : { rentIncludedPercent: stored.rentIncludedPercent }),
      ...(stored.cardRatePercentPerMonth === undefined
        ? {}
        : { cardRatePercentPerMonth: stored.cardRatePercentPerMonth }),
      ...(stored.dtiMultiple === undefined ? {} : { dtiMultiple: stored.dtiMultiple }),
    });

    const cards = view.scenarios;
    if (cards.length > 0) {
      const built: Scenario[] = cards.map((s) => ({
        id: nextScenarioId(),
        name: s.name,
        rate: s.annualRatePercent,
        lastRate: s.annualRatePercent,
        variability: s.rateVariabilityPercent ?? "",
        term: String(s.termYears),
        lastTerm: s.termYears,
        propertyChoices: Object.fromEntries(
          (s.properties ?? []).map((p) => [p.id, p.choice] as const),
        ),
      }));
      // The selected card is restored by its stored name — a twin rate cannot tell cards
      // apart — and an unknown or absent name falls back to the first card.
      const at = built.findIndex((s) => s.name === stored.selectedScenarioName);
      const index = at < 0 ? 0 : at;
      // Loopback #1: the stored top-level choices were the selected card's picks at save
      // time — merge them back in so the replay's top level equals the saved body's.
      const topPicks = stored.properties ?? [];
      if (topPicks.length > 0) {
        const chosen = built[index]!;
        built[index] = {
          ...chosen,
          propertyChoices: {
            ...chosen.propertyChoices,
            ...Object.fromEntries(topPicks.map((p) => [p.id, p.choice] as const)),
          },
        };
      }
      seededRef.current = true; // the replay IS the state — never seed over it
      setScenarios(built);
      setSelectedId(built[index]!.id);
    } else {
      // No cards stored: a typed rate/term rides the free fields again, and the normal
      // seed may still open a "Today's rate" card from today's recalculation.
      setFields((before) => ({
        ...before,
        ...(stored.annualRatePercent === undefined
          ? {}
          : { annualRatePercent: stored.annualRatePercent }),
        ...(stored.termYears === undefined ? {} : { termYears: String(stored.termYears) }),
      }));
      setScenarios([]);
      setSelectedId(null);
    }
    setOpenedPlan(view);
  };

  // Drop detection (HB-9): the saved property choices — cards and stored top level — that no
  // longer sit on a shared card in the response. Generic message only; private names never
  // reach the diff (the response itself names nothing private, 15.6's muted rule). No response
  // yet means no shared set to diff against — like the comparison tiles, nothing compares
  // until the compute lands, so a row opened before it cannot flash every choice as dropped.
  const droppedInputs = useMemo(() => {
    if (openedPlan === null || plan === null) return false;
    const shared = new Set<string>();
    for (const view of plan?.properties ?? []) {
      if (!("muted" in view)) shared.add(view.id);
    }
    const storedIds: string[] = [];
    for (const p of openedPlan.inputs.properties ?? []) storedIds.push(p.id);
    for (const s of openedPlan.scenarios) for (const p of s.properties ?? []) storedIds.push(p.id);
    return storedIds.some((id) => !shared.has(id));
  }, [openedPlan, plan]);

  const setField = (key: FieldKey) => (text: string) =>
    setFields((before) => ({ ...before, [key]: text }));

  const setChipEdit = <K extends ChipKey>(key: K, value: ChipEdits[K] | undefined) =>
    setChipEdits((before) =>
      value === undefined ? withoutEdit(before, key) : { ...before, [key]: value },
    );

  const inputs = plan?.inputs;
  const hero = plan?.hero ?? null;
  const lender = plan?.lender ?? null;
  const nextPayDate = plan?.nextPayDate ?? null;
  // The hero's rate echo: the selected card's text once scenarios exist (mid-typing included),
  // the typed field or the plan's applied rate before the seed — as it always was.
  const rate = selected
    ? selected.rate
    : (fields.annualRatePercent ?? inputs?.annualRatePercent ?? "6.09");
  // The slider carries the rate the plan applied; mid-typing it stays on the last applied one.
  // An out-of-range value is clamped by the input itself (4–10, step 0.05).
  const sliderRate = RATE_RE.test(rate)
    ? rate
    : (selected?.lastRate ?? inputs?.annualRatePercent ?? "6.09");
  // The rate the server applied to the selected card — the pills light on that, not on
  // mid-typing text; the response echoes a rate string verbatim, so this holds at rest.
  const appliedRate =
    plan?.scenarios?.[selectedIndex]?.annualRatePercent ?? inputs?.annualRatePercent;
  const todayRate = inputs?.todayAnnualRatePercent;
  const recalcFailed = state.error !== null;

  const depositCents = inputs?.depositCents ?? null;
  const depositEcho = inputs === undefined ? "" : echoDollars(inputs.depositCents);

  return (
    <section className="mx-auto max-w-5xl px-4 py-6" data-testid="home-buying-page">
      <h1 className="m-0 text-2xl font-semibold">How much can we borrow?</h1>
      <p className="m-0 mt-1 text-sm text-muted-foreground">
        Estimates, not a lender&#8217;s offer (sadly).
      </p>

      <p className="mt-4 flex items-start gap-2 rounded-lg border border-border bg-card p-3 text-sm text-muted-foreground">
        <MascotIcon size="sm" />
        <span>
          Built only from what you can both see: shared accounts, the shared deposit goal and shared
          properties. Private accounts never feed a plan.
        </span>
      </p>

      {recalcFailed && (
        <p
          className="mt-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
          role="alert"
          data-testid="recalc-error"
        >
          Couldn&#8217;t recalculate. Showing the last figures.
        </p>
      )}

      <div
        className={`mt-4 rounded-xl border border-border bg-card p-4 transition-opacity ${
          state.isFetching ? "opacity-60" : ""
        }`}
        data-testid="hero-card"
      >
        <div className="text-xs text-muted-foreground">
          Comfortably, without living on two-minute noodles
        </div>
        <div aria-live="polite">
          {plan === null ? (
            <div className="mt-1 text-4xl font-semibold tabular-nums text-muted-foreground">—</div>
          ) : plan.status === "ok" && hero !== null ? (
            <>
              <div className="mt-0.5 text-sm text-foreground">You could borrow about</div>
              <div
                className="text-4xl font-semibold tabular-nums text-foreground"
                data-testid="hero-borrow"
              >
                {formatWholeDollars(hero.borrowCents)}
              </div>
              <p className="m-0 mt-2 text-sm text-muted-foreground" data-testid="left-to-live-line">
                At {inputs?.annualRatePercent ?? rate}% you&#8217;d still have{" "}
                <b className="text-primary">
                  {formatWholeDollars(hero.leftForActualLifeFortnightlyCents)} a fortnight
                </b>{" "}
                to live on.
              </p>
              {depositCents === null ? (
                <p className="m-0 mt-1 text-sm text-muted-foreground" data-testid="deposit-line">
                  That&#8217;s a place up to about <b>{formatWholeDollars(hero.placeUpToCents)}</b>{" "}
                  put together.
                </p>
              ) : (
                <p className="m-0 mt-1 text-sm text-muted-foreground" data-testid="deposit-line">
                  That&#8217;s a place up to about <b>{formatWholeDollars(hero.placeUpToCents)}</b>{" "}
                  with your {formatWholeDollars(depositCents)} deposit.
                </p>
              )}
            </>
          ) : plan.status === "noHeadroom" ? (
            <>
              <div
                className="mt-0.5 text-sm tabular-nums text-muted-foreground"
                data-testid="no-headroom-borrow"
              >
                You could borrow about {formatWholeDollars(0)}.
              </div>
              {depositCents !== null && (
                <p className="m-0 mt-1 text-sm text-muted-foreground" data-testid="deposit-line">
                  That&#8217;s a place up to about <b>{formatWholeDollars(depositCents)}</b> with
                  your {formatWholeDollars(depositCents)} deposit.
                </p>
              )}
              <p className="m-0 mt-2 text-sm" data-testid="no-headroom-warning">
                No headroom right now — what you spend and your home costs already reach your
                take-home pay. Lower a figure below, and the number comes back.
              </p>
            </>
          ) : (
            <p className="m-0 mt-2 text-sm text-muted-foreground" data-testid="empty-prompt">
              We can&#8217;t see shared pay yet. Type your take-home pay and usual spending below,
              and we&#8217;ll work out what that could borrow.
            </p>
          )}
        </div>

        <div className="mt-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Interest rate</span>
            <span>Slide or type</span>
          </div>
          <div className="mt-1 flex items-center gap-3">
            <input
              type="range"
              min="4"
              max="10"
              step="0.05"
              value={sliderRate}
              aria-label="Interest rate"
              onChange={(event) => applyRateToSelected(event.target.value)}
              className="h-2 min-w-0 flex-1 cursor-pointer appearance-none rounded-lg bg-muted accent-primary"
              data-testid="rate-slider"
            />
            <span className="flex items-center gap-1 rounded-lg border border-border bg-background px-2 py-1 text-sm tabular-nums">
              <input
                type="text"
                inputMode="decimal"
                aria-label="Interest rate percent"
                value={rate}
                onChange={(event) => applyRateToSelected(event.target.value)}
                className="w-14 bg-transparent text-right outline-none"
                data-testid="rate-input"
              />
              <span className="text-muted-foreground">%</span>
            </span>
          </div>
          {/* Quick rates (story HB-8 entry 4): today ± half a point and a full point up, on the
              shared today rate — the pill equal to today carries the tag, the pill matching the
              applied rate sits "on". Clicking sets the selected card's rate. */}
          {todayRate !== undefined && (
            <fieldset
              className="m-0 mt-3 flex flex-wrap items-center gap-1.5 border-0 p-0"
              aria-label="Quick rates"
              data-testid="quick-rates"
            >
              {quickRatePills(todayRate).map((pillRate) => {
                const on = appliedRate !== undefined && Number(pillRate) === Number(appliedRate);
                const isToday = Number(pillRate) === Number(todayRate);
                return (
                  <button
                    type="button"
                    key={pillRate}
                    onClick={() => applyRateToSelected(pillRate)}
                    aria-pressed={on}
                    className={cn(PILL, on && PILL_ON)}
                    data-testid={`rate-pill-${pillRate}`}
                  >
                    {pillRate}%{isToday && <small className="text-[10px] opacity-85">today</small>}
                  </button>
                );
              })}
            </fieldset>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Tile
            title="Repayments"
            value={hero === null ? "—" : `${formatWholeDollars(hero.repaymentMonthlyCents)} / mo`}
            note={
              hero === null
                ? "Once there's headroom, this is what the loan costs."
                : `or ${formatWholeDollars(hero.repaymentFortnightlyCents)} a fortnight, lined up with pay day${
                    nextPayDate === null ? "" : ` · next ${payDayLabel(nextPayDate)}`
                  }`
            }
            testid="repayments-tile"
          />
          <Tile
            title="Left for actual life"
            accent
            value={
              hero === null ? "—" : `${formatWholeDollars(hero.leftForActualLifeMonthlyCents)} / mo`
            }
            note="After rates & insurance. Room for the odd smashed avo."
            testid="left-for-actual-life-tile"
          />
        </div>
      </div>

      {/* The rate-stress table (story HB-6 entry 5, HB-6 "What's left if rates misbehave"):
          one bar per scenario rate plus the hatched stress row — every bar re-prices the
          hero's own loan, only the rate moves. Bar widths are a share of the largest row:
          presentation only, the web never sums money. Rows index-map the request like 15.4. */}
      {plan?.stress !== undefined && (
        <StressCard
          stress={plan.stress}
          scenarios={scenarios}
          selectedIndex={selectedIndex}
          ratePercent={plan.inputs.annualRatePercent}
          takeHomeKnown={plan.status !== "empty"}
          heroBorrowCents={hero?.borrowCents ?? null}
          termYears={plan.inputs.termYears}
        />
      )}

      {lender !== null && (
        <div className="mt-4 rounded-xl border border-border bg-card p-4" data-testid="lender-card">
          <h3 className="m-0 text-sm font-semibold">Lender-style estimate</h3>
          <p className="m-0 mt-1 text-xs text-muted-foreground">
            What a bank is likely to say, using rules lenders use. Estimates, not a lender&#8217;s
            offer (sadly). Click any assumption to change it.
          </p>
          <div className={CHIP_ROW}>
            <LenderChip
              testid="buffer"
              label="Assessment buffer"
              valueText={`+${lender.bufferPercentagePoints}% (tests at ${lender.assessmentRatePercent}%)`}
              changed={chipEdits.bufferPercentagePoints !== undefined}
              editing={editingChip === "bufferPercentagePoints"}
              initial={chipEdits.bufferPercentagePoints ?? lender.bufferPercentagePoints}
              suffix="%"
              parse={decimalWithin(0, 10)}
              onEdit={() => setEditingChip("bufferPercentagePoints")}
              onCommit={(value) => {
                setChipEdit("bufferPercentagePoints", value);
                setEditingChip(null);
              }}
              onCancel={() => setEditingChip(null)}
              onReset={() => setChipEdit("bufferPercentagePoints", undefined)}
            />
            <LenderChip
              testid="living"
              label="Living expenses"
              valueText={
                lender.livingCostSource === "override"
                  ? `${formatWholeDollars(lender.assessedLivingMonthlyCents)} a month`
                  : lender.hemMonthlyCents === null
                    ? `your spending (${formatWholeDollars(lender.assessedLivingMonthlyCents)})`
                    : `higher of yours (${formatWholeDollars(inputs?.usualSpendingMonthlyCents ?? 0)}) or HEM (${formatWholeDollars(lender.hemMonthlyCents)})`
              }
              changed={chipEdits.livingExpensesMonthlyCents !== undefined}
              editing={editingChip === "livingExpensesMonthlyCents"}
              initial={echoDollars(
                chipEdits.livingExpensesMonthlyCents ?? lender.assessedLivingMonthlyCents,
              )}
              suffix="a month"
              parse={(text) => {
                const cents = parseMoney(text);
                return cents !== undefined && cents >= 0 && cents <= 10_000_000 ? cents : undefined;
              }}
              onEdit={() => setEditingChip("livingExpensesMonthlyCents")}
              onCommit={(value) => {
                setChipEdit("livingExpensesMonthlyCents", value);
                setEditingChip(null);
              }}
              onCancel={() => setEditingChip(null)}
              onReset={() => setChipEdit("livingExpensesMonthlyCents", undefined)}
            />
            <LenderChip
              testid="rent"
              label="Rent counted at"
              valueText={`${lender.rentIncludedPercent}%`}
              changed={chipEdits.rentIncludedPercent !== undefined}
              editing={editingChip === "rentIncludedPercent"}
              initial={chipEdits.rentIncludedPercent ?? lender.rentIncludedPercent}
              suffix="%"
              parse={decimalWithin(0, 100)}
              onEdit={() => setEditingChip("rentIncludedPercent")}
              onCommit={(value) => {
                setChipEdit("rentIncludedPercent", value);
                setEditingChip(null);
              }}
              onCancel={() => setEditingChip(null)}
              onReset={() => setChipEdit("rentIncludedPercent", undefined)}
            />
            <LenderChip
              testid="card"
              label="Card limits"
              valueText={`${lender.cardRatePercentPerMonth}% a month (${formatWholeDollars(
                lender.sharedCardLimitsCents,
              )} \u2192 ${formatWholeDollars(lender.cardCommitmentMonthlyCents)})`}
              changed={chipEdits.cardRatePercentPerMonth !== undefined}
              editing={editingChip === "cardRatePercentPerMonth"}
              initial={chipEdits.cardRatePercentPerMonth ?? lender.cardRatePercentPerMonth}
              suffix="% a month"
              parse={decimalWithin(0, 10)}
              onEdit={() => setEditingChip("cardRatePercentPerMonth")}
              onCommit={(value) => {
                setChipEdit("cardRatePercentPerMonth", value);
                setEditingChip(null);
              }}
              onCancel={() => setEditingChip(null)}
              onReset={() => setChipEdit("cardRatePercentPerMonth", undefined)}
            />
            <LenderChip
              testid="dti"
              label="Debt-to-income cap"
              valueText={`${lender.dtiMultiple}\u00d7`}
              changed={chipEdits.dtiMultiple !== undefined}
              editing={editingChip === "dtiMultiple"}
              initial={chipEdits.dtiMultiple ?? lender.dtiMultiple}
              suffix="×"
              parse={decimalWithin(1, 15)}
              onEdit={() => setEditingChip("dtiMultiple")}
              onCommit={(value) => {
                setChipEdit("dtiMultiple", value);
                setEditingChip(null);
              }}
              onCancel={() => setEditingChip(null)}
              onReset={() => setChipEdit("dtiMultiple", undefined)}
            />
            {Object.keys(chipEdits).length > 0 && (
              <button
                type="button"
                onClick={() => setChipEdits({})}
                className={CHIP_RESET}
                data-testid="lender-reset-all"
              >
                Reset all
              </button>
            )}
          </div>
          <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-3" aria-live="polite">
            <Tile
              title="Simple calculator"
              value={formatWholeDollars(lender.simpleBorrowCents)}
              note="Income, spending and rate only"
              testid="simple-tile"
            />
            <Tile
              title="Lender-style estimate"
              accent
              value={formatWholeDollars(lender.borrowCents)}
              note="Used for the number above"
              testid="lender-tile"
            />
            <Tile
              title="Debt-to-income"
              value={lender.dtiRatioText === null ? "\u2014" : `${lender.dtiRatioText}\u00d7`}
              note={
                lender.dtiRatioText === null
                  ? "No shared gross income to compare against"
                  : lender.dtiCapped
                    ? `At the ${lender.dtiMultiple}\u00d7 cap`
                    : `Under the ${lender.dtiMultiple}\u00d7 cap`
              }
              testid="dti-tile"
            />
          </div>
        </div>
      )}

      {/* The scenario cards (story HB-8 entry 4, HB-8 "up to three named scenarios side by
          side"): one drives the hero, the rest answer the same maths at their own rate. Rows
          index-map the request order (Design Notes); rename/reorder never re-sorts the array. */}
      {scenarios.length > 0 && (
        <div
          className="mt-4 rounded-xl border border-border bg-card p-4"
          data-testid="scenarios-card"
        >
          <h3 className="m-0 text-sm font-semibold">Scenarios</h3>
          <p className="m-0 mt-1 text-xs text-muted-foreground">
            Side by side. Pick one to drive the big number.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {scenarios.map((scenario, index) => (
              <ScenarioCard
                key={scenario.id}
                scenario={scenario}
                index={index}
                row={plan?.scenarios?.[index]}
                chosen={chosenFor(scenario)}
                selected={scenario.id === selectedId}
                removable={scenarios.length > 1}
                editingName={editingNameId === scenario.id}
                editingSwing={editingSwingId === scenario.id}
                onSelect={() => selectScenario(scenario.id)}
                onStartRename={() => setEditingNameId(scenario.id)}
                onCommitName={(name) => {
                  setEditingNameId(null);
                  setScenarios((before) =>
                    before.map((s) => (s.id === scenario.id ? { ...s, name } : s)),
                  );
                }}
                onCancelRename={() => setEditingNameId(null)}
                onStartSwing={() => setEditingSwingId(scenario.id)}
                onCommitSwing={(swing) => {
                  setEditingSwingId(null);
                  setScenarios((before) =>
                    before.map((s) => (s.id === scenario.id ? { ...s, variability: swing } : s)),
                  );
                }}
                onCancelSwing={() => setEditingSwingId(null)}
                onRemove={() => removeScenario(scenario.id)}
              />
            ))}
            <button
              type="button"
              onClick={addScenario}
              disabled={scenarios.length >= 3}
              className={cn(
                "flex flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-border p-3 text-xs text-muted-foreground",
                scenarios.length < 3 && "hover:border-primary/60 hover:text-foreground",
              )}
              data-testid="scenario-add"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
              <span>Add scenario</span>
              {scenarios.length >= 3 && <span className="text-[10px]">Three at most</span>}
            </button>
          </div>
        </div>
      )}

      {/* "Properties you already own" (story HB-7 entry 6): one .prop card per shared
          property, oldest-first, then the muted "Not in shared plans" rows. The segment per
          card flips THAT scenario's pick — the selected card's map rides the top level, so
          the big number follows the flip. The view arrives exactly when the request carries
          the key, i.e. once the scenario cards exist. */}
      {plan?.properties !== undefined && plan.properties.length > 0 && (
        <div
          className="mt-4 rounded-xl border border-border bg-card p-4"
          data-testid="properties-card"
        >
          <h3 className="m-0 text-sm font-semibold">Properties you already own</h3>
          <p className="m-0 mt-1 text-xs text-muted-foreground">
            Use the equity or model selling. The big number updates as you flip.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-3">
            {plan.properties.map((view) =>
              "muted" in view ? (
                <MutedPropertyEntry key={view.id} id={view.id} name={view.name} />
              ) : (
                <PropertyEntry
                  key={view.id}
                  card={view}
                  choice={selected?.propertyChoices[view.id]}
                  rentIncludedPercent={lender?.rentIncludedPercent ?? "80"}
                  onFlip={(choice) => flipProperty(view.id, choice)}
                />
              ),
            )}
          </div>
        </div>
      )}

      <div className="mt-4 rounded-xl border border-border bg-card p-4" data-testid="inputs-card">
        <h3 className="m-0 text-sm font-semibold">What we&#8217;re working with</h3>
        <p className="m-0 mt-1 text-xs text-muted-foreground">
          Pulled from your shared data where we can. Change anything.
        </p>
        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <MoneyField
            id="take-home"
            label="Take-home pay"
            source={inputs?.tags.takeHome ?? "typed"}
            value={
              fields.takeHome ??
              (inputs === undefined ? "" : echoDollars(inputs.takeHomeFortnightlyCents))
            }
            placeholder={inputs?.tags.takeHome === null ? "Your take-home pay" : undefined}
            onChange={setField("takeHome")}
            suffix="a fortnight"
          />
          <MoneyField
            id="usual-spending"
            label="Usual spending"
            source={inputs?.tags.usualSpending ?? "typed"}
            value={
              fields.usualSpending ??
              (inputs === undefined ? "" : echoDollars(inputs.usualSpendingMonthlyCents))
            }
            placeholder={inputs?.tags.usualSpending === null ? "Your usual spending" : undefined}
            onChange={setField("usualSpending")}
            suffix="a month"
          />
          <MoneyField
            id="deposit"
            label="Deposit"
            source={inputs?.tags.deposit ?? "typed"}
            value={fields.deposit ?? depositEcho}
            placeholder={inputs?.tags.deposit === null ? "How much you have saved" : undefined}
            onChange={setField("deposit")}
          />
          <MoneyField
            id="home-costs"
            label="Home costs"
            source="typed"
            value={
              fields.homeCosts ??
              (inputs === undefined ? "" : echoDollars(inputs.homeCostsMonthlyCents))
            }
            onChange={setField("homeCosts")}
            suffix="a month"
          />
          <label htmlFor="term-years" className="flex flex-col gap-1">
            <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
              Loan term
              <span className={SOURCE_BADGE} data-source="typed">
                typed
              </span>
            </span>
            <span className="flex items-center gap-1 rounded-lg border border-border bg-background px-2 py-1.5 text-sm tabular-nums">
              <input
                id="term-years"
                type="text"
                inputMode="numeric"
                value={
                  selected ? selected.term : (fields.termYears ?? String(inputs?.termYears ?? 30))
                }
                onChange={(event) => applyTermToSelected(event.target.value)}
                className="w-12 bg-transparent outline-none"
                data-testid="term-years-input"
              />
              <span className="text-xs text-muted-foreground">years, principal &amp; interest</span>
            </span>
          </label>
        </div>
        <p className="m-0 mt-3 text-xs text-muted-foreground" data-testid="derivation-caption">
          {inputs?.tags.deposit === null
            ? "Deposit: type what you have saved. "
            : inputs?.depositSource === null || inputs?.depositSource === undefined
              ? ""
              : `Deposit = ${inputs.depositSource} ${formatWholeDollars(inputs.depositCents ?? 0)}. `}
          Take-home is both pays; home costs are rates and insurance; pay and spending use the last
          6 months.
        </p>
      </div>

      <div
        className="mt-4 rounded-xl border border-border bg-card p-4"
        data-testid="calculator-card"
      >
        <h3 className="m-0 text-sm font-semibold">Repayment calculator</h3>
        <p className="m-0 mt-1 text-xs text-muted-foreground">Any amount, any rate.</p>
        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <MoneyField
            id="calc-amount"
            label="Loan amount"
            source="typed"
            value={
              fields.calculatorAmountCents ??
              (plan === null ? "" : echoDollars(plan.calculator.amountCents))
            }
            onChange={setField("calculatorAmountCents")}
          />
          <label htmlFor="calc-rate" className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">Rate</span>
            <span className="flex items-center gap-1 rounded-lg border border-border bg-background px-2 py-1.5 text-sm tabular-nums">
              <input
                id="calc-rate"
                type="text"
                inputMode="decimal"
                value={rate}
                onChange={(event) => applyRateToSelected(event.target.value)}
                className="w-16 bg-transparent outline-none"
                data-testid="calc-rate-input"
              />
              <span className="text-muted-foreground">%</span>
            </span>
          </label>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2" aria-live="polite">
          <Tile
            title="Monthly"
            value={plan === null ? "—" : formatWholeDollars(plan.calculator.repaymentMonthlyCents)}
            note={`over ${String(inputs?.termYears ?? 30)} years`}
            testid="calc-monthly"
          />
          <Tile
            title="Fortnightly"
            value={
              plan === null ? "—" : formatWholeDollars(plan.calculator.repaymentFortnightlyCents)
            }
            note="lined up with pay day"
            testid="calc-fortnightly"
          />
        </div>
      </div>

      {/* Saved plans (story HB-9 entry 7): last on the card stack like the mockup. The name
          field and "Save plan" post the live request body; each row replays its stored body
          through the same compute and lines its headline up beside today's figures. There is
          no delete or rename — a change is a new save. */}
      <div
        className="mt-4 rounded-xl border border-border bg-card p-4"
        data-testid="saved-plans-card"
      >
        <h3 className="m-0 text-sm font-semibold">Saved plans</h3>
        <p className="m-0 mt-1 text-xs text-muted-foreground">
          Shared: either of you can reopen a plan and see it beside today&#8217;s numbers.
        </p>
        <div className="mt-3 flex items-center gap-2">
          <input
            type="text"
            value={nameDraft}
            onChange={(event) => setNameDraft(event.target.value)}
            placeholder="First look, Oct 2026"
            aria-label="Plan name"
            maxLength={80}
            className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2 py-1.5 text-sm outline-none"
            data-testid="plan-name-input"
          />
          <button
            type="button"
            onClick={() => {
              void saveNow();
            }}
            disabled={hero === null || nameDraft.trim() === ""}
            className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50"
            data-testid="save-plan"
          >
            Save plan
          </button>
        </div>
        {saveFailed && (
          <p className="m-0 mt-2 text-sm text-destructive" role="alert" data-testid="save-error">
            Couldn&#8217;t save the plan. Try again.
          </p>
        )}
        {savedPlans.length === 0 ? (
          <p className="m-0 mt-3 text-xs text-muted-foreground" data-testid="saved-plans-empty">
            No saved plans yet. Save this one to compare next time.
          </p>
        ) : (
          <ul className="m-0 mt-3 flex list-none flex-col gap-2 p-0">
            {savedPlans.map((saved) => (
              <li key={saved.id} data-testid={`saved-plan-${saved.id}`}>
                <div
                  className={cn(
                    "flex items-center gap-3 rounded-xl border border-border bg-background p-3",
                    openedPlan?.id === saved.id && "border-primary",
                  )}
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold">{saved.name}</div>
                    <div className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                      Saved {savedPlanTime(saved.createdAt)} &#183; borrow ~
                      {formatWholeDollars(saved.headline.borrowCents)}
                      {saved.annualRatePercent === null ? "" : ` at ${saved.annualRatePercent}%`}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => openPlan(saved)}
                    aria-label={`Open ${saved.name}`}
                    className="ml-auto shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                    data-testid={`open-plan-${saved.id}`}
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M9 6l6 6-6 6" />
                    </svg>
                  </button>
                </div>
                {openedPlan?.id === saved.id && (
                  <>
                    {droppedInputs && (
                      <p
                        className="m-0 mt-2 text-xs text-muted-foreground"
                        role="status"
                        data-testid="dropped-inputs-warning"
                      >
                        Some inputs are no longer shared
                      </p>
                    )}
                    <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <CompareTile
                        title="Borrow"
                        savedCents={saved.headline.borrowCents}
                        todayCents={hero?.borrowCents ?? null}
                        testid="compare-borrow"
                      />
                      <CompareTile
                        title="Repayments"
                        savedCents={saved.headline.repaymentMonthlyCents}
                        todayCents={hero?.repaymentMonthlyCents ?? null}
                        testid="compare-repayment"
                      />
                      <CompareTile
                        title="Left to live on"
                        savedCents={saved.headline.leftForActualLifeMonthlyCents}
                        todayCents={hero?.leftForActualLifeMonthlyCents ?? null}
                        testid="compare-left"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setOpenedPlan(null)}
                      className="mt-2 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-semibold text-foreground hover:bg-muted"
                      data-testid="close-comparison"
                    >
                      Close comparison
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {/* The Undo toast for a removed card (the GoalsPage idiom): ~10 s, and Undo restores the
          card at its original index with the selection. */}
      {undoRemoval !== null && (
        <div
          role="status"
          data-testid="undo-toast"
          className="fixed bottom-6 right-6 z-50 flex max-w-md items-center gap-3 rounded-xl border border-border bg-card p-4 text-xs text-foreground shadow-xl"
        >
          <span className="flex-1 leading-normal">
            Removed &#8220;{undoRemoval.scenario.name}&#8221;.
          </span>
          <button
            type="button"
            onClick={undoRemove}
            className="shrink-0 rounded-md border border-border bg-background px-2.5 py-1 font-semibold text-foreground hover:bg-muted"
            data-testid="undo-removal"
          >
            Undo
          </button>
        </div>
      )}
    </section>
  );
}
