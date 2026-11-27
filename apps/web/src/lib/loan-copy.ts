// Spoken loan figures shared by the what-if cards (story 14.4): month-year labels and month
// counts, phrased the way the Loan Detail mockup speaks them ("Mar 2042", "4 years 5 months",
// "2 yrs 5 mos").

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

/** "Apr 2047" from `2047-04-15`. Dates are plain days, so no timezone is involved. */
export function monthYear(isoDay: string): string {
  return `${MONTHS[Number(isoDay.slice(5, 7)) - 1]} ${isoDay.slice(0, 4)}`;
}

/** Whole months spoken: 53 → "4 years 5 months", 5 → "5 months", 24 → "2 years". */
export function yearsMonths(months: number): string {
  const abs = Math.abs(months);
  const years = Math.floor(abs / 12);
  const rest = abs % 12;
  const yearWord = years === 1 ? "year" : "years";
  const monthWord = rest === 1 ? "month" : "months";
  if (years === 0) return `${rest} ${monthWord}`;
  if (rest === 0) return `${years} ${yearWord}`;
  return `${years} ${yearWord} ${rest} ${monthWord}`;
}

/** The tiles' short form: 29 → "2 yrs 5 mos", 1 → "1 mo", 24 → "2 yrs". */
export function yrsMos(months: number): string {
  const abs = Math.abs(months);
  const years = Math.floor(abs / 12);
  const rest = abs % 12;
  const yearWord = years === 1 ? "yr" : "yrs";
  const monthWord = rest === 1 ? "mo" : "mos";
  if (years === 0) return `${rest} ${monthWord}`;
  if (rest === 0) return `${years} ${yearWord}`;
  return `${years} ${yearWord} ${rest} ${monthWord}`;
}
