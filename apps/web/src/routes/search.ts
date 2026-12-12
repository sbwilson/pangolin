import { SEARCH_QUERY_MAX } from "@pangolin/shared";

/** `?token=` of a one-time link: a non-empty string, else absent (a bad value falls back). */
export function validateTokenSearch(search: Record<string, unknown>): { token?: string } {
  const { token } = search;
  return typeof token === "string" && token !== "" ? { token } : {};
}

/** Paths that carry a one-time link's token. */
const LINK_PATHS = ["/setup", "/recover"];

/** Normalize path by removing trailing slashes; single slash root remains "/". */
export function normalizePath(pathname: string): string {
  return pathname.replace(/\/+$/, "") || "/";
}

/**
 * What the root layout does with a location's search: the token is read only on `/setup` and
 * `/recover`, and any search at all on those paths is stripped (valid or not).
 */
export function oneTimeLink(
  pathname: string,
  search: Record<string, unknown>,
): { token: string; strip: boolean } {
  const path = normalizePath(pathname);
  if (!LINK_PATHS.includes(path)) return { token: "", strip: false };
  return { token: validateTokenSearch(search).token ?? "", strip: Object.keys(search).length > 0 };
}

/** Search parsing that keeps every value a string (the default would JSON-parse "1e5" to a number). */
export function parseSearch(search: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(search));
}

export function stringifySearch(search: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

/** The filters, date range and paging position of `/transactions`, all strings in the URL. */
export interface TransactionsSearch {
  readonly account?: string;
  readonly from?: string;
  readonly to?: string;
  readonly category?: string;
  readonly group?: string;
  readonly tag?: string;
  readonly payee?: string;
  readonly minCents?: string;
  readonly maxCents?: string;
  readonly type?: "in" | "out";
  readonly uncategorised?: "true";
  readonly transfers?: "true";
  readonly hidden?: "true";
  /** Free text: name, notes, memo, payee, tag, or an amount. */
  readonly q?: string;
  readonly page?: string;
  readonly after?: string;
  readonly before?: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The server's limit on `page`. */
const MAX_PAGE = 1_000_000;

/** A real calendar date: `2026-02-30` is not one. */
function isRealDay(value: string): boolean {
  if (!DAY.test(value)) return false;
  const time = new Date(`${value}T00:00:00Z`).getTime();
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}
const CURSOR = /^\d{4}-\d{2}-\d{2}~[0-9A-Za-z_-]{1,100}$/;
const WORD = /^[0-9A-Za-z_-]{1,100}$/;
const COUNT = /^\d{1,15}$/;

/** The server's limit on `q`. */
export const MAX_QUERY = SEARCH_QUERY_MAX;

/**
 * What `/transactions` reads from the URL: a known name with a well-formed value is kept, anything
 * else (an unknown name, a bad value) is dropped, so a mistyped link still opens the list. The
 * server validates again; this keeps a bad value from reaching it.
 */
export function validateTransactionsSearch(search: object): TransactionsSearch {
  const out: Record<string, string> = {};
  const keep = (name: string, ok: (v: string) => boolean) => {
    const value = (search as Record<string, unknown>)[name];
    if (typeof value === "string" && ok(value)) out[name] = value;
  };
  for (const name of ["account", "category", "group", "tag", "payee"])
    keep(name, (v) => WORD.test(v));
  for (const name of ["from", "to"]) keep(name, isRealDay);
  for (const name of ["minCents", "maxCents"]) keep(name, (v) => COUNT.test(v));
  keep("type", (v) => v === "in" || v === "out");
  for (const name of ["uncategorised", "transfers", "hidden"]) keep(name, (v) => v === "true");
  // Free text is kept trimmed; blank or over the server's limit is dropped.
  const text = (search as Record<string, unknown>).q;
  if (typeof text === "string" && text.trim() !== "" && text.trim().length <= MAX_QUERY) {
    out.q = text.trim();
  }
  keep("page", (v) => /^[1-9]\d{0,6}$/.test(v) && Number(v) <= MAX_PAGE);
  for (const name of ["after", "before"]) keep(name, (v) => CURSOR.test(v));
  // What the server would refuse: a reversed pair is dropped whole, and only one paging position
  // stays (a cursor beats a page number, `after` beats `before`).
  if (out.from !== undefined && out.to !== undefined && out.from > out.to) {
    delete out.from;
    delete out.to;
  }
  if (out.minCents !== undefined && out.maxCents !== undefined) {
    if (Number(out.minCents) > Number(out.maxCents)) {
      delete out.minCents;
      delete out.maxCents;
    }
  }
  if (out.after !== undefined) delete out.before;
  if (out.after !== undefined || out.before !== undefined) delete out.page;
  return out as TransactionsSearch;
}

/** The part of `search` that narrows rows: everything but the paging position. */
export function filtersOf(search: TransactionsSearch): TransactionsSearch {
  const { page: _p, after: _a, before: _b, ...filters } = search;
  return filters;
}

/** Whether a filter other than the date range narrows the list (what Clear filters resets). */
export function hasClearableFilters(search: TransactionsSearch): boolean {
  const { from: _f, to: _t, ...rest } = filtersOf(search);
  return Object.keys(rest).length > 0;
}

/** Whether any filter, the date range included, narrows the list. */
export function hasFilters(search: TransactionsSearch): boolean {
  return Object.keys(filtersOf(search)).length > 0;
}

/** `search` with every filter cleared but the date range, and back on the first page. */
export function clearedFilters(search: TransactionsSearch): TransactionsSearch {
  return {
    ...(search.from === undefined ? {} : { from: search.from }),
    ...(search.to === undefined ? {} : { to: search.to }),
  };
}

/**
 * What `/cash-flow` keeps from the URL: an inclusive range, both ends or neither, and `share=mine`
 * when the tiles are scoped to the viewer's share (absent means everything they can see).
 */
export interface CashFlowSearch {
  readonly from?: string;
  readonly to?: string;
  readonly share?: "mine";
}

/**
 * Reads `/cash-flow`'s range and share: both `from` and `to` real days with `from ≤ to`, else neither (the
 * page then shows and requests the current quarter). Any other name is dropped.
 */
export function validateCashFlowSearch(search: object): CashFlowSearch {
  const { from, to, share } = search as Record<string, unknown>;
  const scope = share === "mine" ? ({ share } as const) : {};
  if (typeof from !== "string" || typeof to !== "string") return scope;
  if (!isRealDay(from) || !isRealDay(to) || from > to) return scope;
  return { from, to, ...scope };
}

/**
 * `/planning/forecast`'s view and horizons: `horizon` in months for cash flow (anything else
 * means 3), `mode` for the segmented control (anything else means cash flow), and `years` for
 * the net-worth projection (anything else means 2).
 */
export interface ForecastSearch {
  readonly horizon?: "3" | "6" | "12";
  readonly mode?: "cashflow" | "networth";
  readonly years?: "1" | "2" | "5" | "10";
}

export function validateForecastSearch(search: object): ForecastSearch {
  const { horizon, mode, years } = search as Record<string, unknown>;
  const out: Record<string, string> = {};
  if (horizon === "3" || horizon === "6" || horizon === "12") out.horizon = horizon;
  if (mode === "cashflow" || mode === "networth") out.mode = mode;
  if (years === "1" || years === "2" || years === "5" || years === "10") out.years = years;
  return out as ForecastSearch;
}

/**
 * `/planning/home-buying`'s carried rate: the pill the cash-flow glimpse had selected, so the
 * planner opens its fresh Pangolin estimate at that rate (story HB-13 entry 8). No `?plan=`
 * replay — the rate only.
 */
export interface HomeBuyingSearch {
  readonly rate?: string;
}

/** The plain decimal-percent shape the compute's `ratePercentInput` accepts — HomeBuyingPage's
 *  RATE_RE verbatim — so no quick-rate pill the handoff must carry (e.g. "6.575") is dropped. */
const PILL_RATE = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

/** Reads `/planning/home-buying`'s `?rate=`: a well-formed pill rate, else nothing. Any other name is dropped. */
export function validateHomeBuyingSearch(search: object): HomeBuyingSearch {
  const { rate } = search as Record<string, unknown>;
  return typeof rate === "string" && PILL_RATE.test(rate) ? { rate } : {};
}
