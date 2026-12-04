// @vitest-environment jsdom

import { fyOf } from "@pangolin/shared/period";
import { Temporal } from "@pangolin/shared/temporal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Session, SessionContext } from "../session.tsx";
import { FyConfigCard } from "./FyConfigCard.tsx";

const CURRENT_FY = Number(fyOf(Temporal.Now.plainDateISO()).label.slice(2));

const sessionValue = (demo: boolean): Session =>
  ({
    me: {
      personId: "p1",
      displayName: "Simon",
      colour: "#2C6681",
      authAt: "2026-10-18T00:00:00Z",
      canInvite: false,
      demo,
      enrolment: "complete" as const,
      needs: [],
      recoveryCodes: { issued: true, remaining: 10 },
      partner: { personId: "p2", displayName: "Taylor" },
    },
    signOut: vi.fn(),
    refresh: vi.fn(),
    signedIn: vi.fn(),
    signedUp: vi.fn(),
    token: "",
  }) as unknown as Session;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** A GET `/api/system/fy-config` answer for one key, per the route's shape. */
const fyValue = (value: unknown) => json({ fy: CURRENT_FY, key: "hem", value });

describe("FyConfigCard", () => {
  let original: typeof globalThis.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    original = globalThis.fetch;
    fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    cleanup();
    globalThis.fetch = original;
  });

  function renderIt(demo = false) {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <SessionContext.Provider value={sessionValue(demo)}>
          <FyConfigCard />
        </SessionContext.Provider>
      </QueryClientProvider>,
    );
    return client;
  }

  /** Serve the current FY from the seed: HEM $52,500 and the CGT estimate rate "39". */
  function seeded() {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const key = new URL(url, "http://test").searchParams.get("key");
      if (init?.method === "PATCH") {
        const body = JSON.parse(init.body as string);
        return json({ fy: body.fy, key: body.key, value: body.value });
      }
      return fyValue(key === "hem" ? 5250000 : "39");
    });
  }

  it("shows the FY's stored values, the HEM in dollars and the rate as a percent", async () => {
    seeded();
    renderIt();
    const hem = await screen.findByRole("textbox", { name: "HEM benchmark" });
    await waitFor(() => expect((hem as HTMLInputElement).value).toBe("52500.00"));
    const cgt = screen.getByRole("textbox", { name: "CGT estimate rate" });
    expect((cgt as HTMLInputElement).value).toBe("39");
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes(`fy=${CURRENT_FY}`))).toBe(
      true,
    );
  });

  it("renders unset values blank until the first entry", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      const key = new URL(url, "http://test").searchParams.get("key");
      return fyValue(key === "hem" ? null : null);
    });
    renderIt();
    const hem = await screen.findByRole("textbox", { name: "HEM benchmark" });
    expect((hem as HTMLInputElement).value).toBe("");
    expect(
      (screen.getByRole("textbox", { name: "CGT estimate rate" }) as HTMLInputElement).value,
    ).toBe("");
  });

  it("saves an edited HEM as integer cents and keeps the fields in step", async () => {
    const user = userEvent.setup();
    seeded();
    renderIt();
    const hem = await screen.findByRole("textbox", { name: "HEM benchmark" });
    // fireEvent.change, not user.type: keystroke typing raced with query re-renders.
    fireEvent.change(hem, { target: { value: "48000" } });
    await user.click(screen.getByRole("button", { name: "Save fiscal-year values" }));
    await waitFor(() => expect(screen.getByText("Fiscal-year values saved.")).toBeTruthy());
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(String(patch?.[0])).toContain("/api/system/fy-config");
    expect(JSON.parse(patch?.[1].body as string)).toEqual({
      fy: CURRENT_FY,
      key: "hem",
      value: 4800000,
    });
  });

  it("saves an edited CGT estimate rate as a decimal string", async () => {
    const user = userEvent.setup();
    seeded();
    renderIt();
    const cgt = await screen.findByRole("textbox", { name: "CGT estimate rate" });
    fireEvent.change(cgt, { target: { value: "39.5" } });
    await user.click(screen.getByRole("button", { name: "Save fiscal-year values" }));
    await waitFor(() => expect(screen.getByText("Fiscal-year values saved.")).toBeTruthy());
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(patch?.[1].body as string)).toEqual({
      fy: CURRENT_FY,
      key: "cgt_estimate_rate",
      value: "39.5",
    });
  });

  it("sends nothing when the fields still match the stored values", async () => {
    const user = userEvent.setup();
    seeded();
    renderIt();
    await screen.findByRole("textbox", { name: "HEM benchmark" });
    await user.click(screen.getByRole("button", { name: "Save fiscal-year values" }));
    expect(fetchMock.mock.calls.every(([, init]) => init?.method !== "PATCH")).toBe(true);
  });

  it.each([
    ["a CGT rate over 100", "CGT estimate rate", "101", /0 to 100/],
    ["a CGT rate of letters", "CGT estimate rate", "abc", /0 to 100/],
    ["a negative HEM", "HEM benchmark", "-5", /positive dollar amount/],
    ["a HEM of letters", "HEM benchmark", "abc", /positive dollar amount/],
  ])("refuses %s inline and sends nothing", async (_what, field, text, message) => {
    const user = userEvent.setup();
    seeded();
    renderIt();
    const input = await screen.findByRole("textbox", { name: field });
    fireEvent.change(input, { target: { value: text } });
    await user.click(screen.getByRole("button", { name: "Save fiscal-year values" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(message);
    expect(fetchMock.mock.calls.every(([, init]) => init?.method !== "PATCH")).toBe(true);
  });

  it("shows the server's refusal inline", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        return json({ error: { code: "Validation", message: 'Invalid value for "hem"' } }, 400);
      }
      return fyValue(null);
    });
    renderIt();
    const hem = await screen.findByRole("textbox", { name: "HEM benchmark" });
    fireEvent.change(hem, { target: { value: "48000.50" } });
    await user.click(screen.getByRole("button", { name: "Save fiscal-year values" }));
    expect((await screen.findByRole("alert")).textContent).toContain('Invalid value for "hem"');
  });

  it("switches to the chosen FY and reads that year's values", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(async (url: string) => {
      const parsed = new URL(url, "http://test");
      const fy = Number(parsed.searchParams.get("fy"));
      return json({
        fy,
        key: parsed.searchParams.get("key"),
        value: fy === CURRENT_FY ? 5250000 : null,
      });
    });
    renderIt();
    const hem = await screen.findByRole("textbox", { name: "HEM benchmark" });
    await waitFor(() => expect((hem as HTMLInputElement).value).toBe("52500.00"));
    const select = screen.getByRole("combobox", { name: "Financial year" });
    const other = String(CURRENT_FY + 1);
    await user.selectOptions(select, other);
    await waitFor(() => expect((hem as HTMLInputElement).value).toBe(""));
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes(`fy=${other}`))).toBe(true);
  });

  it("defaults the selector to the current FY", async () => {
    seeded();
    renderIt();
    await screen.findByRole("textbox", { name: "HEM benchmark" });
    const select = screen.getByRole("combobox", { name: "Financial year" }) as HTMLSelectElement;
    expect(select.value).toBe(String(CURRENT_FY));
  });

  it("still offers FY2020, the first seeded year, whatever the clock", async () => {
    seeded();
    renderIt();
    await screen.findByRole("textbox", { name: "HEM benchmark" });
    const select = screen.getByRole("combobox", {
      name: "Financial year",
    }) as HTMLSelectElement;
    // The whole seeded span stays offered, not just a rolling window off the current year.
    for (const year of [2020, 2027]) {
      expect(screen.getByRole("option", { name: `FY${year}` })).toBeTruthy();
    }
    expect(select.value).toBe(String(CURRENT_FY));
  });

  it("is read-only in demo mode", async () => {
    seeded();
    renderIt(true);
    const hem = await screen.findByRole("textbox", { name: "HEM benchmark" });
    expect((hem as HTMLInputElement).disabled).toBe(true);
    expect(
      (screen.getByRole("textbox", { name: "CGT estimate rate" }) as HTMLInputElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Save fiscal-year values" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });
});
