import { describe, expect, it } from "vitest";
import { hiddenLabel, redact, scrubJson } from "./redact.ts";
import { systemViewer } from "./system-viewer.ts";

const viewer = systemViewer("cli:test");

describe("redact", () => {
  it("formats the placeholder from a date or a timestamp", () => {
    expect(hiddenLabel("2027-03-12")).toBe("Hidden until 12 Mar 2027");
    expect(hiddenLabel("2027-12-01T00:00:00.000Z")).toBe("Hidden until 1 Dec 2027");
  });

  it("renders only rows the projection flagged, and keeps notes", () => {
    const rows = [
      {
        nameHidden: true,
        nameHiddenUntil: "2027-03-12",
        descriptionRaw: null,
        payeeName: null,
        notes: "keep",
      },
      {
        nameHidden: false,
        nameHiddenUntil: null,
        descriptionRaw: "real",
        payeeName: null,
        notes: null,
      },
      { kind: "job.dead", entityRef: "x" },
    ];
    const [hidden, plain, other] = redact(viewer, rows);
    expect(hidden).toMatchObject({
      descriptionRaw: "Hidden until 12 Mar 2027",
      payeeName: "Hidden until 12 Mar 2027",
      notes: "keep",
    });
    expect(plain).toEqual(rows[1]);
    expect(other).toEqual(rows[2]);
  });

  it("writes the label into the audit JSON's name keys that are present, adding none", () => {
    const label = "Hidden until 12 Mar 2027";
    const before = JSON.stringify({ descriptionRaw: null, payeeId: null, notes: "keep" });
    const after = JSON.stringify({ transferGroupId: null, notes: "keep" });
    const [row] = redact(viewer, [
      { entity: "transaction", hiddenUntil: "2027-03-12", before, after },
    ]);
    expect(JSON.parse(row?.before ?? "")).toEqual({
      descriptionRaw: label,
      payeeId: label,
      notes: "keep",
    });
    expect(JSON.parse(row?.after ?? "")).toEqual({ transferGroupId: null, notes: "keep" });
  });

  it("fails closed on audit JSON it cannot read: the label, never the input", () => {
    const label = "Hidden until 12 Mar 2027";
    for (const bad of [
      '{"descriptionRaw":"Surprise"',
      "Surprise",
      '["Surprise"]',
      '"Surprise"',
      "42",
      7,
    ]) {
      expect(scrubJson(bad, label)).toBe(label);
    }
    expect(scrubJson(null, label)).toBeNull();
    const [row] = redact(viewer, [
      {
        entity: "transaction",
        hiddenUntil: "2027-03-12",
        before: "not json Surprise",
        after: null,
      },
    ]);
    expect(row).toMatchObject({ before: label, after: null });
  });

  it("drops the property link of a split whose property the viewer may not see, nothing else", () => {
    const rows = [
      { id: "s1", amountCents: -100, propertyId: "prop-1", propertyIdHidden: true, memo: "keep" },
      { id: "s2", amountCents: -200, propertyId: "prop-2", propertyIdHidden: false },
      { id: "s3", amountCents: -300, propertyId: null },
    ];
    const [hidden, unflagged, plain] = redact(viewer, rows);
    expect(hidden).not.toHaveProperty("propertyId");
    expect(hidden).not.toHaveProperty("propertyIdHidden");
    expect(hidden).toMatchObject({ id: "s1", amountCents: -100, memo: "keep" });
    expect(unflagged).toEqual(rows[1]);
    expect(plain).toEqual(rows[2]);
  });

  it("throws without a viewer", () => {
    expect(() => redact(undefined, [])).toThrow(TypeError);
  });
});
