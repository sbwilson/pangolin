// The per-FY values card under Settings › Household (story 15.2, AD-10): the hand-entered HEM
// living-cost benchmark and CGT estimate rate. Nothing is fetched from outside and no figure is
// computed here — the card stores two numbers the home buying planner will later read. Values
// are household-wide: both partners see the same ones. An unset FY renders blank until the
// first entry.

import { fyOf } from "@pangolin/shared/period";
import { Temporal } from "@pangolin/shared/temporal";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { type FyConfigData, type FyConfigKey, fetchFyConfig, updateFyConfig } from "../api.ts";
import { centsToText, parseCents } from "../lib/money.ts";
import { useSignedIn } from "../session.tsx";
import { Button } from "./ui/button.tsx";
import { INPUT_CLASS_RING_DISABLED } from "./ui/input-class.ts";
import { NativeSelect } from "./ui/select.tsx";

/** The FY's values, cached per FY so switching years refetches. */
export const fyConfigKey = (fy: number) => ["fy-config", fy] as const;

/**
 * The FY selector offers any FY (frozen decision): every year from the first seeded FY down to
 * three ahead of the current one. The seeded span starts at FY2020, the rolling window reaches
 * `current + 3`, so the list is their union — a later clock never drops a seeded year. The web
 * may not import `tools/seed`, so the seeded floor is mirrored here.
 */
const FIRST_SEEDED_FY = 2020;
const LAST_SEEDED_FY = 2027;

function fyChoices(current: number): number[] {
  const first = Math.min(FIRST_SEEDED_FY, current - 10);
  const last = Math.max(LAST_SEEDED_FY, current + 3);
  const out: number[] = [];
  for (let year = last; year >= first; year--) out.push(year);
  return out;
}

/** A decimal-string percent from 0 to 100, as the registry requires; `undefined` refuses it. */
function parsePercent(text: string): string | undefined {
  if (!/^\d+(?:\.\d+)?$/.test(text)) return undefined;
  return Number(text) <= 100 ? text : undefined;
}

export function FyConfigCard() {
  const { me } = useSignedIn();
  const client = useQueryClient();
  const [fy, setFy] = useState(() => Number(fyOf(Temporal.Now.plainDateISO()).label.slice(2)));
  const [hemText, setHemText] = useState("");
  const [cgtText, setCgtText] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Text typed this session outranks a late or refetched load; switching FY starts fresh.
  const edited = useRef(false);

  const values = useQuery({
    queryKey: fyConfigKey(fy),
    queryFn: () => fetchFyConfig(fy),
    retry: false,
  });

  // The loaded FY fills the fields; an unset value leaves its field blank.
  useEffect(() => {
    if (values.data === undefined || edited.current) return;
    setHemText(typeof values.data.hem === "number" ? centsToText(values.data.hem) : "");
    setCgtText(typeof values.data.cgtEstimateRate === "string" ? values.data.cgtEstimateRate : "");
    setError(null);
  }, [values.data]);

  const save = useMutation({
    mutationFn: async (patches: readonly { key: FyConfigKey; value: number | string }[]) => {
      for (const patch of patches) await updateFyConfig(fy, patch.key, patch.value);
      return patches;
    },
    onSuccess: (patches) => {
      const current: FyConfigData = values.data ?? { hem: null, cgtEstimateRate: null };
      let next = current;
      for (const patch of patches) {
        next =
          patch.key === "hem"
            ? { ...next, hem: patch.value as number }
            : { ...next, cgtEstimateRate: patch.value as string };
      }
      client.setQueryData(fyConfigKey(fy), next);
    },
    onError: (err: unknown) => {
      setError(err instanceof Error && err.message ? err.message : "Could not save.");
      // A later PATCH may have failed after an earlier one stored: re-read so the fields show
      // what the server holds rather than the pre-save values.
      edited.current = false;
      void client.invalidateQueries({ queryKey: fyConfigKey(fy) });
    },
  });

  const handleSave = (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);

    const hemEntered = hemText.trim() !== "";
    const cgtEntered = cgtText.trim() !== "";
    if (!hemEntered && !cgtEntered) {
      setError("Enter a value to save.");
      return;
    }

    const hemCents = hemEntered ? parseCents(hemText.trim()) : undefined;
    if (hemEntered && (hemCents === undefined || hemCents <= 0)) {
      setError("Enter the HEM benchmark as a positive dollar amount, e.g. 52500.");
      return;
    }
    const cgtPercent = cgtEntered ? parsePercent(cgtText.trim()) : undefined;
    if (cgtEntered && cgtPercent === undefined) {
      setError("Enter the CGT estimate rate as a percent from 0 to 100, e.g. 39.");
      return;
    }

    // Send only what differs from the stored values; blank fields stay untouched.
    const stored = values.data ?? { hem: null, cgtEstimateRate: null };
    const patches: { key: FyConfigKey; value: number | string }[] = [];
    if (hemEntered && hemCents !== stored.hem)
      patches.push({ key: "hem", value: hemCents as number });
    if (cgtEntered && cgtPercent !== stored.cgtEstimateRate) {
      patches.push({ key: "cgt_estimate_rate", value: cgtPercent as string });
    }
    if (patches.length === 0) return;
    save.mutate(patches);
  };

  const locked = me.demo;
  const inputClass = `${INPUT_CLASS_RING_DISABLED} max-w-45`;

  return (
    <form onSubmit={handleSave} className="space-y-3 border-t border-border pt-6">
      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Fiscal-year values
        </h3>
        <p className="text-xs text-muted-foreground mt-0.5">
          The HEM living-cost benchmark and the CGT estimate rate for one financial year. You enter
          these by hand — nothing is fetched — and they are the same for both of you.
        </p>
      </div>

      {locked ? (
        <p className="text-xs text-muted-foreground">
          Demo mode is read-only, so these values cannot be changed here.
        </p>
      ) : null}

      {values.isError ? (
        <p className="text-xs text-muted-foreground">
          These values are unavailable. Reload to try again.
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 max-w-2xl">
        <div>
          <label htmlFor="fy-config-fy" className="block text-xs font-medium text-foreground mb-1">
            Financial year
          </label>
          <NativeSelect
            id="fy-config-fy"
            aria-label="Financial year"
            value={String(fy)}
            disabled={save.isPending}
            onChange={(e) => {
              const year = Number(e.target.value);
              if (Number.isInteger(year)) {
                edited.current = false;
                // The saved banner belongs to the FY that was saved, not the one now shown.
                save.reset();
                setFy(year);
              }
            }}
          >
            {fyChoices(Number(fyOf(Temporal.Now.plainDateISO()).label.slice(2))).map((year) => (
              <option key={year} value={String(year)}>
                FY{year}
              </option>
            ))}
          </NativeSelect>
        </div>

        <div>
          <label htmlFor="fy-config-hem" className="block text-xs font-medium text-foreground mb-1">
            HEM benchmark ($)
          </label>
          <input
            id="fy-config-hem"
            aria-label="HEM benchmark"
            type="text"
            inputMode="decimal"
            placeholder="e.g. 52500"
            className={inputClass}
            value={hemText}
            disabled={locked || save.isPending}
            onChange={(e) => {
              edited.current = true;
              setHemText(e.target.value);
            }}
          />
        </div>

        <div>
          <label htmlFor="fy-config-cgt" className="block text-xs font-medium text-foreground mb-1">
            CGT estimate rate (%)
          </label>
          <input
            id="fy-config-cgt"
            aria-label="CGT estimate rate"
            type="text"
            inputMode="decimal"
            placeholder="e.g. 39"
            className={inputClass}
            value={cgtText}
            disabled={locked || save.isPending}
            onChange={(e) => {
              edited.current = true;
              setCgtText(e.target.value);
            }}
          />
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {save.isSuccess ? (
        <p className="text-sm text-green-600 dark:text-green-400">Fiscal-year values saved.</p>
      ) : null}

      <div>
        <Button type="submit" disabled={locked || save.isPending || values.isPending}>
          {save.isPending ? "Saving…" : "Save fiscal-year values"}
        </Button>
      </div>
    </form>
  );
}
