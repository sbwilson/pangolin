import { useEffect, useState } from "react";

/**
 * Holds `value` back by `delayMs` of quiet: each change restarts the timer.
 *
 * Shared by the planner's debounced asks (`useHomeBuying`, `useLoanWhatIf`), which each
 * used to carry this hook verbatim.
 */
export function useDebounced(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}
