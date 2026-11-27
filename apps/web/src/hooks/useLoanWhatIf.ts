// The debounced what-if ask (story 14.4): typed extras or a dragged offset slider post to the
// compute-only route ~300 ms after the keystroke, and an empty scenario never posts at all —
// the cards then fall back to what the GET already says. The answer is transient by design:
// nothing here is persisted, so a reload starts from nothing typed.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { fetchLoanWhatIf, type LoanWhatIfAnswer, type LoanWhatIfScenario } from "../api.ts";

/** Holds `value` back by `delayMs` of quiet: each change restarts the timer. */
function useDebounced(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export interface LoanWhatIfState {
  /** The answer once one has come back; null while nothing is asked or none has landed. */
  readonly answer: LoanWhatIfAnswer | null;
  /** The server's refusal, shown to the person to fix (e.g. a one-off without its date). */
  readonly error: string | null;
}

/**
 * Asks one what-if scenario for one loan, debounced. The scenario travels as JSON so a
 * fresh object literal each render cannot re-arm the timer; an empty `{}` scenario asks
 * nothing, and `enabled` gates the request while the loan's schedule is still loading.
 */
export function useLoanWhatIf(
  accountId: string,
  scenario: LoanWhatIfScenario,
  enabled: boolean,
  delayMs = 300,
): LoanWhatIfState {
  const debouncedKey = useDebounced(JSON.stringify(scenario), delayMs);
  const debounced = JSON.parse(debouncedKey) as LoanWhatIfScenario;
  const asking =
    debounced.extraPerPeriodCents !== undefined ||
    debounced.oneOffCents !== undefined ||
    debounced.offsetCents !== undefined;
  const query = useQuery({
    queryKey: ["accounts", "loan-what-if", accountId, debouncedKey],
    queryFn: () => fetchLoanWhatIf(accountId, debounced),
    enabled: enabled && asking,
    retry: false,
    // A fresh scenario key has no data yet, so without this the chart line, the tile's
    // extras row and the card outputs would drop to baseline between keystrokes; the last
    // answer stays up until its replacement lands.
    placeholderData: (previous) => previous,
  });
  if (!enabled || !asking) return { answer: null, error: null };
  return {
    answer: query.data ?? null,
    error: query.isError
      ? query.error instanceof Error
        ? query.error.message
        : "Could not ask"
      : null,
  };
}
