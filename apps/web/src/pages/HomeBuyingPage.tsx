// `/planning/home-buying` (stories 15.1 + 15.3): the lender-style borrowing hero on shared
// data. Every figure is the server's; the web only formats and relays (HB-12) — typed fields,
// the rate slider and the five assumption chips post debounced asks, the last plan stays on
// screen while one is in flight (dimmed to 60%), and a failed recalc keeps the last figures
// with one plain message. Copy follows the mockup (key-home-buying.html:233-262); scenarios,
// properties and saved plans are later entries and deliberately absent.
import { useMemo, useState } from "react";
import type { HomeBuyingOverrides } from "../api.ts";
import { MascotIcon } from "../components/MascotLogo.tsx";
import { useHomeBuying } from "../hooks/useHomeBuying.ts";
import { formatWholeDollars, parseCents } from "../lib/money.ts";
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
 * Lender-style / Debt-to-income tiles — the tagged inputs card and the repayment calculator.
 * No shared income opens the empty planner; no headroom earns a plain warning instead of a
 * hero number.
 */
export function HomeBuyingPage() {
  const [fields, setFields] = useState<TypedFields>({});
  // The assumption-chip overrides (story 15.3): page state and the request body only —
  // nothing is stored, the server defaults what is absent.
  const [chipEdits, setChipEdits] = useState<ChipEdits>({});
  const [editingChip, setEditingChip] = useState<ChipKey | null>(null);
  const overrides = useMemo(
    () => ({ ...buildOverrides(fields), ...chipEdits }),
    [fields, chipEdits],
  );
  const state = useHomeBuying(overrides);
  const plan = state.plan;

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
  const rate = fields.annualRatePercent ?? inputs?.annualRatePercent ?? "6.09";
  // The slider carries the rate the plan applied; mid-typing it stays on the last applied one.
  // An out-of-range value is clamped by the input itself (4–10, step 0.05).
  const sliderRate = RATE_RE.test(rate) ? rate : (inputs?.annualRatePercent ?? "6.09");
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
              onChange={(event) => setField("annualRatePercent")(event.target.value)}
              className="h-2 min-w-0 flex-1 cursor-pointer appearance-none rounded-lg bg-muted accent-primary"
              data-testid="rate-slider"
            />
            <span className="flex items-center gap-1 rounded-lg border border-border bg-background px-2 py-1 text-sm tabular-nums">
              <input
                type="text"
                inputMode="decimal"
                aria-label="Interest rate percent"
                value={rate}
                onChange={(event) => setField("annualRatePercent")(event.target.value)}
                className="w-14 bg-transparent text-right outline-none"
                data-testid="rate-input"
              />
              <span className="text-muted-foreground">%</span>
            </span>
          </div>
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
                value={fields.termYears ?? String(inputs?.termYears ?? 30)}
                onChange={(event) => setField("termYears")(event.target.value)}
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
                onChange={(event) => setField("annualRatePercent")(event.target.value)}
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
    </section>
  );
}
