// The shared "Who owns it" editor (story 14.9): the same Ownership split input the account
// sheet uses, standing on its own on Property detail ("Who owns it") and Loan detail ("Who owns
// this loan"). It saves through `updateAccount(accountId, { owners })` — the one use case for
// ownership edits — and then clears the queries that show shares. Owners are locked while the
// account is private, exactly as in the sheet.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { type AccountView, type Me, updateAccount } from "../api.ts";
import { parseCents } from "../lib/money.ts";

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : "Something went wrong";

interface Candidate {
  readonly personId: string;
  readonly name: string;
}

/** One owner row: whether they own it and their share as typed (a whole percentage). */
interface OwnerDraft {
  on: boolean;
  share: string;
}

type Drafts = Record<string, OwnerDraft>;

const SHARE_SUM_BP = 10_000;

/** Even shares across the owners switched on: one owner has all, two split it. */
function withEvenShares(drafts: Drafts): Drafts {
  const on = Object.entries(drafts).filter(([, d]) => d.on).length;
  const share = on === 1 ? "100" : on === 2 ? "50" : "";
  return Object.fromEntries(
    Object.entries(drafts).map(([id, d]) => [id, { on: d.on, share: d.on ? share : "" }]),
  );
}

export function OwnershipCard({
  account,
  me,
  title = "Who owns it",
}: {
  account: AccountView;
  me: Me;
  title?: string;
}) {
  const queryClient = useQueryClient();
  const candidates: Candidate[] = [
    { personId: me.personId, name: me.displayName },
    ...(me.partner === null
      ? []
      : [{ personId: me.partner.personId, name: me.partner.displayName }]),
  ];
  const initial = (): Drafts =>
    Object.fromEntries(
      candidates.map((c) => {
        const owned = account.owners.find((o) => o.personId === c.personId);
        return [
          c.personId,
          { on: owned !== undefined, share: owned ? `${owned.shareBp / 100}` : "" },
        ];
      }),
    );
  const [drafts, setDrafts] = useState<Drafts>(initial);
  const [notice, setNotice] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const locked = account.isPrivate;

  const setOwner = (personId: string, change: Partial<OwnerDraft>, even = false) => {
    setSaved(false);
    setDrafts((prev) => {
      const next = { ...prev, [personId]: { ...(prev[personId] as OwnerDraft), ...change } };
      return even ? withEvenShares(next) : next;
    });
  };

  /** The typed owners, or the line that says why the draft cannot be saved. */
  const picked = (): { personId: string; shareBp: number }[] | string => {
    const list: { personId: string; shareBp: number }[] = [];
    for (const c of candidates) {
      const draft = drafts[c.personId];
      if (draft?.on !== true) continue;
      const shareBp = parseCents(draft.share);
      if (shareBp === undefined || shareBp <= 0) {
        return "Enter each share as a percentage, like 60";
      }
      list.push({ personId: c.personId, shareBp });
    }
    if (list.length === 0) return "An account needs an owner";
    const sum = list.reduce((total, o) => total + o.shareBp, 0);
    return sum === SHARE_SUM_BP ? list : "The shares must add to 100%";
  };

  const save = useMutation({
    mutationFn: async () => {
      const owners = picked();
      if (typeof owners === "string") throw new Error(owners);
      return updateAccount(account.id, { owners });
    },
    onSuccess: () => {
      setNotice(null);
      setSaved(true);
      // Shares ride the account row, the property views and the card list.
      void queryClient.invalidateQueries({ queryKey: ["accounts", "one", account.id] });
      void queryClient.invalidateQueries({ queryKey: ["accounts", "property", account.id] });
      void queryClient.invalidateQueries({ queryKey: ["accounts", "list"] });
      void queryClient.invalidateQueries({ queryKey: ["properties"] });
    },
    onError: (error) => setNotice(messageOf(error)),
  });

  const draft = picked();
  const clean = typeof draft !== "string";
  const unchanged =
    clean &&
    JSON.stringify([...draft].sort((a, b) => a.personId.localeCompare(b.personId))) ===
      JSON.stringify([...account.owners].sort((a, b) => a.personId.localeCompare(b.personId)));

  return (
    <section
      aria-labelledby={`ownership-${account.id}`}
      className="mt-4 rounded-xl border bg-background px-4 py-3"
      data-testid="ownership-card"
    >
      <h4 id={`ownership-${account.id}`} className="m-0 text-sm font-semibold text-foreground">
        {title}
      </h4>
      {locked ? (
        <p className="m-0 mt-1 text-sm text-muted-foreground">
          A private account has one owner — make it shared to split it.
        </p>
      ) : (
        <form
          className="mt-2 flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          {candidates.map((c) => {
            const d = drafts[c.personId] as OwnerDraft;
            return (
              <div key={c.personId} className="flex flex-wrap items-center gap-3">
                <label className="flex min-w-40 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={d.on}
                    onChange={(event) => setOwner(c.personId, { on: event.target.checked }, true)}
                  />
                  {c.name}
                </label>
                {d.on ? (
                  <label
                    htmlFor={`ownership-share-${c.personId}`}
                    className="flex items-center gap-1.5 text-xs text-muted-foreground"
                  >
                    {`${c.name} share (%)`}
                    <input
                      id={`ownership-share-${c.personId}`}
                      type="text"
                      inputMode="decimal"
                      className="h-8 w-20 rounded-md border border-input bg-background px-2 text-right text-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      value={d.share}
                      onChange={(event) => setOwner(c.personId, { share: event.target.value })}
                    />
                  </label>
                ) : null}
              </div>
            );
          })}
          <div className="flex flex-wrap items-center gap-3">
            {!clean ? (
              <p className="m-0 text-xs text-destructive" role="status">
                {draft}
              </p>
            ) : null}
            <button
              type="button"
              className="text-xs text-primary underline"
              onClick={() => {
                setSaved(false);
                setDrafts(
                  Object.fromEntries(
                    candidates.map((c) => [
                      c.personId,
                      c.personId === me.personId
                        ? { on: true, share: "100" }
                        : { on: false, share: "" },
                    ]),
                  ),
                );
              }}
            >
              All to you
            </button>
            {candidates.length > 1 ? (
              <button
                type="button"
                className="text-xs text-primary underline"
                onClick={() => {
                  setSaved(false);
                  setDrafts(
                    Object.fromEntries(
                      candidates.map((c) => [c.personId, { on: true, share: "50" }]),
                    ),
                  );
                }}
              >
                50 / 50
              </button>
            ) : null}
            <button
              type="submit"
              className="ml-auto rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50"
              disabled={save.isPending || !clean || unchanged}
            >
              {save.isPending ? "Saving…" : "Save"}
            </button>
          </div>
          {saved ? (
            <p className="m-0 text-xs text-money-in" role="status">
              Ownership saved.
            </p>
          ) : null}
          {notice !== null ? (
            <p className="m-0 text-xs text-destructive" role="alert">
              {notice}
            </p>
          ) : null}
        </form>
      )}
    </section>
  );
}
