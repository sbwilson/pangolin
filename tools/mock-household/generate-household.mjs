#!/usr/bin/env node
// Deterministic synthetic-statement generator for the Okafor household demo.
// Emits bank-style CSV files that pangolin's deployed import UI parses directly
// (formats: commbank_csv, ubank_csv, fy2025_multibank_csv), one file per
// account covering the account's whole history so the balance chain seeds the
// opening balance on import (reconcile ok needs no set-aside rows).
//
// Window: 2025-07-01 .. 2026-12-22 (18 months: a full FY2026 plus half of
// FY2027; many closed fortnights for budgets, current activity for pace).
// Household: Riley Okafor + Jordan Okafor, Sydney, dual fortnightly incomes.
// Fictional on purpose — no clash with the Harper/Morgan seed world.
//
// Usage: node tools/mock-household/generate-household.mjs
// Output: demo-data/okafor-household/*.csv

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const OUT_DIR = "demo-data/okafor-household";
const START = "2025-07-01";
const END = "2026-12-22";

/* ---------------------------------- rng ---------------------------------- */

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(20261224);

/** Whole cents in [minD, maxD] dollars. */
function cents(minD, maxD) {
  return Math.round((minD + rng() * (maxD - minD)) * 100);
}
function pick(arr) {
  return arr[Math.floor(rng() * arr.length)];
}

/* --------------------------------- dates --------------------------------- */

function parseISO(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
function toISO(date) {
  return date.toISOString().slice(0, 10);
}
function addDays(iso, n) {
  const d = parseISO(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return toISO(d);
}
function dayOfMonth(iso) {
  return parseISO(iso).getUTCDate();
}
function monthISO(iso) {
  return iso.slice(0, 7);
}
const START_D = parseISO(START);
const END_D = parseISO(END);

/** All dates in the window on the given weekday (0=Sun..6=Sat). */
function datesOnWeekday(weekday) {
  const out = [];
  const d = new Date(START_D);
  while (d.getUTCDay() !== weekday) d.setUTCDate(d.getUTCDate() + 1);
  for (; d <= END_D; d.setUTCDate(d.getUTCDate() + 7)) out.push(toISO(d));
  return out;
}

/** Fortnightly dates from an anchor, clipped to the window. */
function fortnights(anchor) {
  const out = [];
  for (let d = anchor; parseISO(d) <= END_D; d = addDays(d, 14)) {
    if (parseISO(d) >= START_D) out.push(d);
  }
  return out;
}

/** Dates on the weekday whose day-of-month is within [minDay, maxDay]. */
function monthlyOn(weekday, minDay, maxDay) {
  return datesOnWeekday(weekday).filter((iso) => {
    const day = dayOfMonth(iso);
    return day >= minDay && day <= maxDay;
  });
}

/** Every month in the window contributes the day-of-month (clamped to month length). */
function onDayOfMonth(n) {
  const out = [];
  let y = START_D.getUTCFullYear();
  let m = START_D.getUTCMonth();
  for (;;) {
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const iso = toISO(new Date(Date.UTC(y, m, Math.min(n, last))));
    if (parseISO(iso) >= START_D && parseISO(iso) <= END_D) out.push(iso);
    if (y > END_D.getUTCFullYear() || (y === END_D.getUTCFullYear() && m >= END_D.getUTCMonth()))
      break;
    m += 1;
    if (m > 11) {
      m = 0;
      y += 1;
    }
  }
  return out;
}

const MONDAYS = datesOnWeekday(1);
const TUESDAYS = datesOnWeekday(2);
const WEDNESDAYS = datesOnWeekday(3);
const THURSDAYS = datesOnWeekday(4);
const FRIDAYS = datesOnWeekday(5);
const SATURDAYS = datesOnWeekday(6);

/* -------------------------------- ledgers -------------------------------- */

/** A per-account row list that later computes a consistent running balance. */
class Ledger {
  /** @param {string} name */
  constructor(name) {
    this.name = name;
    /** @type {{postedOn: string, amountCents: number, description: string}[]} */
    this.rows = [];
    /** Cards carry what's owed: the walk starts at 0, not at a cushion. */
    this.creditStyle = false;
    /** @type {{ym: string, annualBasisPoints: number}[]} savers only. */
    this.monthlyInterest = [];
    /** @type {{postedOn: string, amountCents: number, description: string, balanceCents: number}[]} */
    this.final = [];
    this.opening = 0;
  }
  /** Money out: `c` is a positive magnitude here and becomes negative. */
  spend(postedOn, c, description) {
    this.rows.push({ postedOn, amountCents: -Math.abs(c), description });
  }
  receive(postedOn, c, description) {
    this.rows.push({ postedOn, amountCents: Math.abs(c), description });
  }
  /**
   * Sort by date (insertion order stable within a day), then chain balances.
   * `cushionCents` makes the displayed minimum balance exactly the cushion,
   * which derives a plausible opening balance. Monthly interest (savers) is
   * credited on the 28th on the balance just before the credit.
   */
  finalize(cushionCents) {
    this.rows.sort((a, b) => (a.postedOn < b.postedOn ? -1 : a.postedOn > b.postedOn ? 1 : 0));
    if (this.monthlyInterest.length > 0) {
      const byMonth = new Map();
      for (const r of this.rows) {
        const ym = monthISO(r.postedOn);
        if (!byMonth.has(ym)) byMonth.set(ym, []);
        byMonth.get(ym).push(r);
      }
      // Interest is computed on top of an opening estimate: walk with opening
      // = cushion - minCum first, then credit bp/12 on (opening + cum-by-month).
      let cum = 0;
      let minCum = 0;
      for (const r of this.rows) {
        cum += r.amountCents;
        if (cum < minCum) minCum = cum;
      }
      const openingEst = cushionCents - minCum;
      const credited = [];
      let running = 0;
      for (const { ym, annualBasisPoints } of this.monthlyInterest) {
        for (const r of byMonth.get(ym) ?? []) running += r.amountCents;
        const interest = Math.round(((openingEst + running) * annualBasisPoints) / 120000);
        if (interest > 0)
          credited.push({
            postedOn: `${ym}-28`,
            amountCents: interest,
            description: "SAVER INTEREST",
          });
        running += interest;
      }
      this.rows = [...this.rows, ...credited].sort((a, b) =>
        a.postedOn < b.postedOn ? -1 : a.postedOn > b.postedOn ? 1 : 0,
      );
    }
    let walk = 0;
    let minWalk = 0;
    for (const r of this.rows) {
      walk += r.amountCents;
      if (walk < minWalk) minWalk = walk;
    }
    this.opening = this.creditStyle ? 0 : cushionCents - minWalk;
    let bal = this.opening;
    this.final = this.rows.map((r) => {
      bal += r.amountCents;
      return { ...r, balanceCents: bal };
    });
    return this.final;
  }
}

/** One transfer as a matched pair of rows, same day, opposite sign. */
function transfer(date, amountCents, from, to, fromDesc, toDesc) {
  from.spend(date, amountCents, fromDesc);
  to.receive(date, amountCents, toDesc);
}

/* ------------------------------ csv writers ------------------------------ */

function money(c) {
  const abs = Math.abs(c);
  const s = `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
  return c < 0 ? `-${s}` : s;
}
function dmy(iso) {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}
function quoted(desc) {
  return `"${desc.replace(/"/g, '""')}"`;
}

/** CommBank CSV: Date,Amount,Description,Balance (D/M/YYYY). */
function commbankCsv(rows) {
  const lines = ["Date,Amount,Description,Balance"];
  for (const r of rows)
    lines.push(
      `${dmy(r.postedOn)},${money(r.amountCents)},${quoted(r.description)},${money(r.balanceCents)}`,
    );
  return `${lines.join("\n")}\n`;
}

/** ubank CSV: Date,Description,Amount,Balance. */
function ubankCsv(rows) {
  const lines = ["Date,Description,Amount,Balance"];
  for (const r of rows)
    lines.push(
      `${dmy(r.postedOn)},${quoted(r.description)},${money(r.amountCents)},${money(r.balanceCents)}`,
    );
  return `${lines.join("\n")}\n`;
}

/** Up CSV: Time,Settled Date,Description,Amount,Status. */
function upCsv(rows) {
  const lines = ["Time,Settled Date,Description,Amount,Status"];
  for (const r of rows)
    lines.push(
      `${r.postedOn}T09:00:00Z,${r.postedOn},${quoted(r.description)},${money(r.amountCents)},SETTLED`,
    );
  return `${lines.join("\n")}\n`;
}

/** FY2025 multi-bank CSV: Timestamp,Account,Amount,Description,Balance. */
function fy2025Csv(rows, accountLabel) {
  const lines = ["Timestamp,Account,Amount,Description,Balance"];
  for (const r of rows)
    lines.push(
      `${r.postedOn} 09:00:00,${accountLabel},${money(r.amountCents)},${quoted(r.description)},${money(r.balanceCents)}`,
    );
  return `${lines.join("\n")}\n`;
}

/* ------------------------------ the household ----------------------------- */

const riley = new Ledger("Riley Everyday");
const jordan = new Ledger("Jordan Everyday");
const joint = new Ledger("Joint Everyday");
const saver = new Ledger("House Saver");
const rileySaver = new Ledger("Riley Saver");
const jordanSaver = new Ledger("Jordan Saver");
const card = new Ledger("Rewards Visa");
const stash = new Ledger("Riley Personal");
card.creditStyle = true;

const RILEY_PAY = fortnights("2025-07-11"); // Fridays
const JORDAN_PAY = fortnights("2025-07-04"); // Fridays, a week ahead
const RILEY_NET = 321428; // $3,214.28 take-home a fortnight (~$83.6k p.a.)
const JORDAN_NET = 276542; // $2,765.42 a fortnight (~$71.9k p.a.)

/* pay */
for (const d of RILEY_PAY)
  riley.receive(d, RILEY_NET, "SOUTHERN CROSS LOGISTICS SALARY DIRECT CREDIT");
for (const d of JORDAN_PAY) jordan.receive(d, JORDAN_NET, "NORTH SHORE HEALTH PAYROLL SALARY");
riley.receive("2026-07-03", 850000, "ANNUAL VARIABLE AWARD");
jordan.receive("2026-10-02", 124560, "ATO TAX REFUND");

/* fortnightly bill contributions to the joint account */
for (const d of RILEY_PAY)
  transfer(
    addDays(d, 1),
    168000,
    riley,
    joint,
    "TRANSFER TO OKAFOR JOINT EVERYDAY",
    "TRANSFER FROM RILEY OKAFOR",
  );
for (const d of JORDAN_PAY)
  transfer(
    addDays(d, 1),
    152000,
    jordan,
    joint,
    "TRANSFER TO OKAFOR JOINT EVERYDAY",
    "TRANSFER FROM JORDAN OKAFOR",
  );

/* monthly savings into the household saver (shared deposit pool) */
for (const d of RILEY_PAY.filter((x) => dayOfMonth(x) <= 13))
  transfer(
    addDays(d, 1),
    30000,
    riley,
    saver,
    "TRANSFER TO HOUSE HOLDINGS SAVER",
    "TRANSFER FROM RILEY OKAFOR",
  );
for (const d of JORDAN_PAY.filter((x) => dayOfMonth(x) <= 13))
  transfer(
    addDays(d, 1),
    25000,
    jordan,
    saver,
    "TRANSFER TO HOUSE HOLDINGS SAVER",
    "TRANSFER FROM JORDAN OKAFOR",
  );
for (const d of onDayOfMonth(15))
  transfer(
    d,
    90000,
    joint,
    saver,
    "SURPLUS SWEEP TO HOUSE HOLDINGS SAVER",
    "TRANSFER FROM OKAFOR JOINT EVERYDAY",
  );

/* personal sweeps into each partner's private saver absorb the surplus */
for (const d of RILEY_PAY)
  transfer(d, 75000, riley, rileySaver, "TRANSFER TO RILEY SAVER", "TRANSFER FROM RILEY EVERYDAY");
for (const d of JORDAN_PAY)
  transfer(
    d,
    65000,
    jordan,
    jordanSaver,
    "TRANSFER TO JORDAN SAVER",
    "TRANSFER FROM JORDAN EVERYDAY",
  );

/* savers' interest on a falling RBA-ish path */
for (const ym of [...new Set(onDayOfMonth(28).map(monthISO))]) {
  const year = Number(ym.slice(0, 4));
  const month = Number(ym.slice(5, 7));
  saver.monthlyInterest.push({ ym, annualBasisPoints: year < 2026 ? 410 : month >= 7 ? 355 : 385 });
  rileySaver.monthlyInterest.push({
    ym,
    annualBasisPoints: year < 2026 ? 385 : month >= 7 ? 330 : 360,
  });
  jordanSaver.monthlyInterest.push({
    ym,
    annualBasisPoints: year < 2026 ? 385 : month >= 7 ? 330 : 360,
  });
}

/* Riley personal life */
for (const d of MONDAYS)
  riley.spend(
    d,
    cents(4.5, 7.9),
    pick(["GLORIA JEANS COFFEE SYDNEY", "ALLPRESS ESPRESSO SURRY HILLS"]),
  );
for (const d of WEDNESDAYS) riley.spend(d, cents(4.5, 7.5), "XO COFFEE ALEXANDRIA");
for (const d of FRIDAYS)
  if (rng() < 0.8)
    riley.spend(
      d,
      cents(28, 69),
      pick(["CHAT THAI BRIDGEHOUSE", "TONKOTSU RAMEN CBD", "MEZZA CHARCOAL BAR"]),
    );
for (const d of TUESDAYS)
  if (rng() < 0.55)
    riley.spend(d, cents(65, 110), pick(["BP WOOLLOOMOOLOO 24HR TOUCH", "ZENERGY SYDNEY CBD"]));
for (const d of onDayOfMonth(6)) riley.spend(d, 2400, "F45 TRAINING ALEXANDRIA");
for (const d of onDayOfMonth(9)) riley.spend(d, 1690, "DISNEY PLUS SUBSCRIPTION");
for (const d of RILEY_PAY) riley.spend(d, 5000, "OPAL PAYMENT TOP UP");
for (const d of RILEY_PAY) riley.spend(d, 10000, "ATM CBA 1231 PITT ST SYDNEY");
for (const d of monthlyOn(3, 15, 21))
  riley.spend(
    d,
    cents(35, 95),
    pick(["AMZN MKTP AU*4471XK2M", "KMART SYDNEY CENTRAL", "OFFICEWORKS SYDNEY"]),
  );

/* Jordan personal life */
for (const d of TUESDAYS)
  jordan.spend(
    d,
    cents(4.6, 7.2),
    pick(["JANUS COFFEE NORTH SYDNEY", "BANK BIRD COFFEE MILSONS POINT"]),
  );
for (const d of SATURDAYS)
  if (rng() < 0.75)
    jordan.spend(
      d,
      cents(32, 62),
      pick(["BILLS PADDINGTON BRUNCH", "GRANA CHEESEBARN NORTH SYDNEY"]),
    );
for (const d of THURSDAYS)
  if (rng() < 0.45) jordan.spend(d, cents(70, 105), "BP RUSHCUTTER BAY 24HRS");
for (const d of onDayOfMonth(4)) jordan.spend(d, 3200, "REBEL YMCA NORTH SYDNEY");
for (const d of monthlyOn(1, 22, 28)) jordan.spend(d, cents(38, 64), "CHEMIST WAREHOUSE CHATSWOOD");
for (const d of monthlyOn(4, 2, 9)) jordan.spend(d, cents(60, 150), "THE ICONIC AU");
for (const d of monthlyOn(0, 16, 23)) jordan.spend(d, cents(50, 90), "MECCA MAX CHATSWOOD");
for (const d of FRIDAYS)
  if (rng() < 0.5)
    jordan.spend(d, cents(24, 58), pick(["DOORDASH*MATCHA NORTH", "UBER EATS*GUZMAN YEGO"]));
for (const d of monthlyOn(6, 8, 14))
  jordan.spend(
    d,
    cents(45, 120),
    pick(["TARGET CHATSWOOD", "COTTON ON CHATSWOOD", "COUNTRY ROAD CHATSWOOD"]),
  );

/* joint household bills and life */
for (const d of onDayOfMonth(3)) joint.spend(d, 268412, "MACQUARIE HOMELIFT LOAN 3001 REPAYMENT");
for (const d of onDayOfMonth(3)) joint.spend(d, 25200, "BUP HEALTH FAMILY PREMIUM");
for (const d of onDayOfMonth(18)) joint.spend(d, cents(95, 178), "ORIGEN ENERGY DIRECT DEBIT");
for (const d of onDayOfMonth(7)) joint.spend(d, 8500, "AUSSIE BROADBAND DIRECT DEBIT");
for (const d of onDayOfMonth(7)) joint.spend(d, 4900, "OPTUS MOBILE POSTPAID 20188");
for (const [i, d] of onDayOfMonth(20).entries())
  if (i % 2 === 0) joint.spend(d, cents(60, 98), "AGL GAS BILL DIRECT DEBIT");
for (const d of onDayOfMonth(21))
  if ([3, 6, 9, 12].includes(Number(d.slice(5, 7))))
    joint.spend(d, cents(98, 135), "SYDNEY WATER BILL");
for (const d of onDayOfMonth(1))
  if ([3, 6, 9, 12].includes(Number(d.slice(5, 7))))
    joint.spend(d, cents(680, 760), "CITY OF SYDNEY RATES INSTALLMENT");
joint.spend("2026-07-14", 148900, "AUSTRALIAN UNITY HOME POLICY 88231");
for (const d of TUESDAYS)
  joint.spend(
    d,
    cents(85, 148),
    pick(["WOOLWORTHS METRO 1233 SYDNEY", "WOOLWORTHS 2210 ALEXANDRIA"]),
  );
for (const d of SATURDAYS)
  joint.spend(d, cents(76, 135), pick(["COLES PADDINGTON 2712", "COLES CHATSWOOD 3188"]));
for (const d of THURSDAYS) if (rng() < 0.5) joint.spend(d, cents(52, 89), "ALDI ALEXANDRIA");
for (const d of FRIDAYS)
  if (rng() < 0.55)
    joint.spend(
      d,
      cents(45, 110),
      pick(["GINDARIA MARGARET ST", "PETER PEXO NEWTOWN", "NOMAD BAR SURRY HILLS", "TAKOI CBD"]),
    );
{
  const merchants = [
    ["BUNNINGS SYDNEY SOUTH", 30, 180],
    ["BIG W ALEXANDRIA", 40, 90],
    ["JB HI-FI WORLD SQ", 40, 150],
    ["BWS ALEXANDRIA", 45, 95],
    ["OFFICEWORKS ALEXANDRIA", 35, 120],
    ["MEDICAL CLINIC GAP FEE", 60, 160],
  ];
  const days = monthlyOn(2, 10, 16);
  for (let i = 0; i < days.length; i++) {
    const [name, lo, hi] = merchants[i % merchants.length];
    joint.spend(days[i], cents(lo, hi), name);
  }
}
joint.spend("2026-01-03", cents(120, 140), "HARVEY NORMAN SYDNEY WHITEGOODS");

/* credit card: subs, treats, travel; paid in full from joint on the 5th */
for (const d of onDayOfMonth(12)) card.spend(d, 2299, "NETFLIX.COM AU");
for (const d of onDayOfMonth(12)) card.spend(d, 1799, "SPOTIFY AUSTRALIA FAMILY");
for (const d of monthlyOn(3, 2, 8)) card.spend(d, cents(25, 120), "AMZN MKTP AU*8K31PQ77");
for (const d of monthlyOn(5, 18, 24))
  card.spend(d, cents(32, 68), pick(["DOORDASH*SUMO SALAD", "UBER EATS*YUM CHA"]));
for (const d of monthlyOn(1, 22, 28)) card.spend(d, cents(80, 110), "BP HOURLY TOUCH 24 7");
for (const d of monthlyOn(4, 14, 20))
  card.spend(d, cents(40, 90), pick(["BWS CHATSWOOD", "BWS NORTH SYDNEY"]));
for (const d of monthlyOn(6, 24, 31))
  card.spend(
    d,
    cents(50, 220),
    pick(["MYER SYDNEY CBD", "ADIDAS OXFORD ST", "SKECHERS WESTFIELD"]),
  );
card.spend("2025-09-19", 58900, "QANTAS AIRLINES SYD MELB RETURN");
card.spend("2025-10-03", 118000, "PEPPERS MIDTOWN MELBOURNE 3N");
card.spend("2026-04-11", 43800, "QANTAS AIRLINES SYD BNE RETURN");
{
  const billedByMonth = new Map();
  for (const r of card.rows) {
    if (r.amountCents >= 0) continue;
    const ym = monthISO(r.postedOn);
    billedByMonth.set(ym, (billedByMonth.get(ym) ?? 0) - r.amountCents);
  }
  for (const d of onDayOfMonth(5)) {
    const prev = new Date(parseISO(d));
    prev.setUTCMonth(prev.getUTCMonth() - 1);
    const billed = billedByMonth.get(toISO(prev).slice(0, 7)) ?? 0;
    if (billed > 0)
      transfer(
        d,
        billed,
        joint,
        card,
        "CREDIT CARD REPAYMENT VISA 4242",
        "VISA PAYMENT RECEIVED FROM CBA 4242",
      );
  }
}

/* Riley's private everyday (privacy demo): small stash, lotto, hobby spends */
for (const d of onDayOfMonth(1))
  transfer(d, 22000, riley, stash, "TRANSFER TO RILEY PERSONAL", "TRANSFER FROM RILEY EVERYDAY");
for (const d of RILEY_PAY) stash.spend(d, 2100, "THE LOT X2 LOTTO ENTRY");
for (const d of monthlyOn(5, 9, 15))
  stash.spend(d, cents(15, 80), pick(["EBAY AU", "GOODGAMES STORE SYDNEY"]));
for (const d of monthlyOn(0, 17, 23)) stash.spend(d, cents(30, 90), "GAME STOCK SYDNEY CBD");

/* ------------------------------- emit files ------------------------------- */

const files = [
  ["riley-everyday-commbank.csv", commbankCsv(riley.finalize(200_000)), "commbank_csv"],
  ["jordan-everyday-ubank.csv", ubankCsv(jordan.finalize(180_000)), "ubank_csv"],
  ["joint-everyday-commbank.csv", commbankCsv(joint.finalize(300_000)), "commbank_csv"],
  ["household-saver-commbank.csv", commbankCsv(saver.finalize(1200_000)), "commbank_csv"],
  ["riley-saver-ubank.csv", ubankCsv(rileySaver.finalize(80_000)), "ubank_csv"],
  ["jordan-saver-ubank.csv", ubankCsv(jordanSaver.finalize(60_000)), "ubank_csv"],
  ["rewards-visa-fy2025.csv", fy2025Csv(card.finalize(0), "Rewards Visa"), "fy2025_multibank_csv"],
  ["riley-private-up.csv", upCsv(stash.finalize(30_000)), "up_csv"],
];

mkdirSync(OUT_DIR, { recursive: true });
console.log(`window ${START}..${END}`);
for (const [name, text, format] of files) {
  writeFileSync(join(OUT_DIR, name), text, "utf8");
  console.log(`${name} (${format}): ${text.trim().split("\n").length - 1} rows`);
}
const maxOwed = Math.min(...card.final.map((r) => r.balanceCents));
console.log(
  `card: closes owing ${money(-card.final[card.final.length - 1].balanceCents)}; max owed ${money(-maxOwed)} (declare a limit above this)`,
);
for (const l of [riley, jordan, joint, saver, rileySaver, jordanSaver, stash]) {
  const min = Math.min(...l.final.map((r) => r.balanceCents));
  console.log(
    `${l.name}: opening ${money(l.opening)}, min ${money(min)}, closing ${money(l.final[l.final.length - 1].balanceCents)}`,
  );
}
