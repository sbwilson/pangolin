import { describe, expect, it } from "vitest";
import {
  FY_CONFIG_KEYS,
  type FyConfigKey,
  isFyConfigKey,
  parseFyConfigValue,
} from "./fy-config.ts";

describe("the fy_config key registry", () => {
  it("declares exactly this epic's two keys, each owned by the home buying planner", () => {
    expect(Object.keys(FY_CONFIG_KEYS)).toEqual(["hem", "cgt_estimate_rate"]);
    for (const key of Object.keys(FY_CONFIG_KEYS) as (keyof typeof FY_CONFIG_KEYS)[]) {
      expect(FY_CONFIG_KEYS[key].owner).toBe("epic-home-buying-planner");
    }
  });

  it("refuses a key outside the registry", () => {
    expect(isFyConfigKey("rent_index")).toBe(false);
    expect(isFyConfigKey("household")).toBe(false);
    expect(isFyConfigKey("")).toBe(false);
  });

  it("accepts registered keys", () => {
    expect(isFyConfigKey("hem")).toBe(true);
    expect(isFyConfigKey("cgt_estimate_rate")).toBe(true);
  });
});

describe("the hem schema: positive integer cents", () => {
  const schema = FY_CONFIG_KEYS.hem.schema;

  it.each([
    [5250000, 5250000],
    [1, 1],
    [4600000, 4600000],
  ])("accepts %j as %j cents", (input, wanted) => {
    expect(schema.safeParse(input).data).toBe(wanted);
  });

  it.each([
    ["a non-integer", 42000.5],
    ["a string", "abc"],
    ["a cents string", "46000"],
    ["zero", 0],
    ["a negative", -1],
    ["a boolean", true],
    ["null", null],
    ["undefined", undefined],
    ["NaN", Number.NaN],
    ["beyond safe integers", 2 ** 53],
  ])("refuses %s", (_what, input) => {
    expect(schema.safeParse(input).success).toBe(false);
  });
});

describe("the cgt_estimate_rate schema: decimal-string percent 0–100", () => {
  const schema = FY_CONFIG_KEYS.cgt_estimate_rate.schema;

  it.each(["39", "0", "100", "39.5", "0.05", "99.99"])("accepts %j", (input) => {
    expect(schema.safeParse(input).data).toBe(input);
  });

  it.each([
    ["a float, not a string", 39],
    ["empty", ""],
    ["101", "101"],
    ["beyond 100", "100.001"],
    ["a negative", "-1"],
    ["a sign", "+39"],
    ["a bare dot", "."],
    ["a trailing dot", "39."],
    ["a leading dot", ".5"],
    ["a space", " 39"],
    ["exponent text", "1e2"],
    ["the word abc", "abc"],
    ["null", null],
  ])("refuses %s", (_what, input) => {
    expect(schema.safeParse(input).success).toBe(false);
  });
});

describe("parseFyConfigValue", () => {
  it("reads a stored hem as integer cents", () => {
    expect(parseFyConfigValue("hem", "5250000")).toBe(5250000);
  });

  it("reads a stored CGT estimate rate as a decimal string", () => {
    expect(parseFyConfigValue("cgt_estimate_rate", '"39"')).toBe("39");
  });

  it.each<[string, FyConfigKey, string]>([
    ["hem with a non-integer", "hem", "42000.50"],
    ["hem with a string", "hem", '"abc"'],
    ["hem with a negative", "hem", "-1"],
    ["hem with a percent string", "hem", '"52500"'],
    ["the CGT rate with a float", "cgt_estimate_rate", "39"],
    ["the CGT rate with an empty string", "cgt_estimate_rate", '""'],
    ["the CGT rate with 101", "cgt_estimate_rate", '"101"'],
  ])("throws on %s (a stored value its schema refuses)", (_what, key, rawJson) => {
    expect(() => parseFyConfigValue(key, rawJson)).toThrow(TypeError);
  });

  it("throws on stored text that is not JSON", () => {
    expect(() => parseFyConfigValue("hem", "not json")).toThrow(TypeError);
  });
});
