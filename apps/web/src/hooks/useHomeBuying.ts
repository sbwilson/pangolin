// The debounced plan ask (story 15.1): typed inputs or a dragged rate slider post to the
// compute-only route ~300 ms after the keystroke, the last plan staying on screen until the
// next one lands — the hero never blanks between edits, and a failed recalc keeps the last
// figures with one plain message. The overrides travel as JSON so a fresh object literal each
// render cannot re-arm the timer.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { fetchHomeBuying, type HomeBuyingOverrides, type HomeBuyingPlan } from "../api.ts";

/** Holds `value` back by `delayMs` of quiet: each change restarts the timer. */
function useDebounced(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export interface HomeBuyingState {
  /** The plan once one has come back; null before the first lands. */
  readonly plan: HomeBuyingPlan | null;
  /** The server's refusal; the page keeps the last figures beside it. */
  readonly error: string | null;
  /** True while an ask is in flight — the hero dims to 60% until it settles. */
  readonly isFetching: boolean;
}

/** Asks for a plan, debounced; an empty `{}` asks for the Pangolin-derived defaults. */
export function useHomeBuying(overrides: HomeBuyingOverrides, delayMs = 300): HomeBuyingState {
  const debouncedKey = useDebounced(JSON.stringify(overrides), delayMs);
  const query = useQuery({
    queryKey: ["planning", "home-buying", debouncedKey],
    queryFn: () => fetchHomeBuying(JSON.parse(debouncedKey) as HomeBuyingOverrides),
    retry: false,
    placeholderData: keepPreviousData,
  });
  // react-query drops `data` once a fetch errors; "showing the last figures" outlives the
  // query state, so the last good plan is held here and shown until a fresh one lands.
  const [lastPlan, setLastPlan] = useState<HomeBuyingPlan | null>(null);
  useEffect(() => {
    if (query.data !== undefined) setLastPlan(query.data);
  }, [query.data]);
  return {
    plan: query.data ?? lastPlan,
    error: query.isError
      ? query.error instanceof Error
        ? query.error.message
        : "Could not recalculate"
      : null,
    isFetching: query.isFetching,
  };
}
