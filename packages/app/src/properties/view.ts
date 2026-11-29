// The read models the Properties card and the Property detail page draw (story 14.9). Every
// money number comes from `propertyFigures` — this module composes it with visibility, the
// header facts and the viewer's ownership share; it never recomputes a figure and never
// touches the ledger. This use case answers `{ linked: false }` for "no visible property
// behind this account"; an invisible or never-existent ACCOUNT id is refused by the route
// with the standard account NotFound (byte-identical 404), same as getAccount/loan-schedule.
import type { Id } from "@pangolin/shared";
import { fyOf } from "@pangolin/shared/period";
import { Temporal } from "@pangolin/shared/temporal";
import type { UseCaseContext } from "../context.ts";
import type { PropertyRow } from "../ports/unit-of-work.ts";
import { type PropertyFigures, propertyFigures } from "./figures.ts";

/** One visible property, as the card and the detail header name it. */
export interface PropertySummary {
  readonly id: Id<"Property">;
  readonly name: string;
  readonly place: string | null;
  readonly kind: "investment" | "home";
  readonly weeklyRentCents: number | null;
  readonly valueAccountId: Id<"Account">;
  readonly loanAccountId: Id<"Account"> | null;
}

/**
 * What one account's `GET /api/accounts/:id/property` answers. `role` says which side of the
 * property the requested account is: its value account or its loan. An account that is
 * neither — or is linked through an account the viewer cannot see — answers `{ linked: false }`
 * exactly as a nonexistent id does.
 */
export type AccountProperty =
  | { readonly linked: false }
  | {
      readonly linked: true;
      readonly role: "value" | "loan";
      readonly property: PropertySummary;
      readonly figures: PropertyFigures;
      /** The viewer's share of the value account; null when they do not own it or own it wholly. */
      readonly viewerShareBp: number | null;
    };

function summaryOf(property: PropertyRow): PropertySummary {
  return {
    id: property.id,
    name: property.name,
    place: property.place,
    kind: property.kind,
    weeklyRentCents: property.weeklyRentCents,
    valueAccountId: property.valueAccountId,
    loanAccountId: property.loanAccountId,
  };
}

/** The viewer's share of an account, or null: `null` also covers a 100% owner (no share line). */
function viewerShareOf(
  ctx: UseCaseContext,
  owners: readonly { readonly personId: Id<"Person">; readonly shareBp: number }[],
): number | null {
  if (ctx.viewer.kind !== "person") return null;
  const personId = ctx.viewer.personId;
  const share = owners.find((o) => o.personId === personId)?.shareBp ?? null;
  return share === 10000 ? null : share;
}

/**
 * `properties.propertyForAccount`: the property behind an account — as its value account
 * (`role: "value"`, the Property detail page) or as its loan (`role: "loan"`, the "property
 * behind it" card on Loan detail). Visibility rides `properties.listVisible`: a property whose
 * value or loan account is hidden is not in the list, so it reads `{ linked: false }`. An
 * invisible or never-existent account id is the route's tier: the standard account 404.
 */
export function propertyForAccount(ctx: UseCaseContext, accountId: string): AccountProperty {
  return ctx.uow.read((repos) => {
    const properties = repos.properties.listVisible(ctx.viewer);
    const property =
      properties.find((p) => p.valueAccountId === accountId) ??
      properties.find((p) => p.loanAccountId === accountId);
    if (property === undefined) return { linked: false } as const;
    return {
      linked: true,
      role: property.valueAccountId === accountId ? ("value" as const) : ("loan" as const),
      property: summaryOf(property),
      figures: propertyFigures(ctx, property.id),
      viewerShareBp: viewerShareOf(ctx, repos.accounts.owners(property.valueAccountId)),
    };
  });
}

/** One row of the Accounts page's Properties card. */
export interface PropertyCard {
  readonly property: PropertySummary;
  /** The current valuation, and the snapshot month it reads; both null until one is entered. */
  readonly valueCents: number | null;
  readonly valueAsOfMonth: string | null;
  readonly loanName: string | null;
  /** Last month's rent in the figures; before any rent month, the declared weekly rent
   * converted to a month (× 52 ÷ 12) so the card's "rent/month" label stays honest. */
  readonly monthlyRentCents: number | null;
  /** This financial year's net cash; null when a gap month makes it unsummarizable. */
  readonly netCashCents: number | null;
  /** The months of this FY the window holds; the divisor of the per-month line. */
  readonly netCashMonths: number;
  readonly viewerShareBp: number | null;
}

/**
 * `properties.listPropertyCards`: one card row per visible property, in `listVisible` order,
 * folding that property's `propertyFigures`.
 */
export function listPropertyCards(ctx: UseCaseContext): PropertyCard[] {
  return ctx.uow.read((repos) => {
    const today = ctx.clock.today().toString();
    const thisFy = fyOf(Temporal.PlainDate.from(today)).label;
    return repos.properties.listVisible(ctx.viewer).map((property): PropertyCard => {
      const figures = propertyFigures(ctx, property.id);
      const loan =
        property.loanAccountId === null
          ? undefined
          : repos.accounts.findVisible(ctx.viewer, property.loanAccountId);
      const rentMonth = figures.months.find((m) => m.rentCents > 0);
      const fy = figures.fys.find((f) => f.fy === thisFy);
      const fyMonths = figures.months.filter(
        (m) => fyOf(Temporal.PlainDate.from(`${m.month}-01`)).label === thisFy,
      );
      return {
        property: summaryOf(property),
        valueCents: figures.valuation?.cents ?? null,
        valueAsOfMonth: figures.valuation?.asOfMonth ?? null,
        loanName: loan?.name ?? null,
        monthlyRentCents:
          rentMonth?.rentCents ??
          (property.weeklyRentCents === null
            ? null
            : Math.round((property.weeklyRentCents * 52) / 12)),
        netCashCents: fy?.netCashCents ?? null,
        netCashMonths: fyMonths.length,
        viewerShareBp: viewerShareOf(ctx, repos.accounts.owners(property.valueAccountId)),
      };
    });
  });
}
