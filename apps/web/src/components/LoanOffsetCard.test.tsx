// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../api.ts";
import { LoanOffsetCard } from "./LoanOffsetCard.tsx";

vi.mock("../api.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.ts")>()),
  fetchAccount: vi.fn(),
  fetchAccountBalance: vi.fn(),
  fetchInstitutions: vi.fn(),
  fetchLoanWhatIf: vi.fn(),
}));

afterEach(cleanup);
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.fetchAccount).mockResolvedValue({ id: "offset-1", institutionId: "i1" } as never);
  vi.mocked(api.fetchAccountBalance).mockResolvedValue(3_050_000); // $30,500.00 today
  vi.mocked(api.fetchInstitutions).mockResolvedValue([{ id: "i1", name: "CommBank" }]);
  vi.mocked(api.fetchLoanWhatIf).mockImplementation((_id, scenario) => {
    const cents = scenario.offsetCents ?? 0;
    // No offset: 29 months later and $9,944.70 dearer; a smaller one runs a little behind;
    // a bigger one buys 15 months and $65,156.34 back.
    const offset =
      cents === 0
        ? { payoffDate: "2047-04-15", monthsSooner: -29, interestSavedCents: -9_944_700 }
        : cents < 3_050_000
          ? { payoffDate: "2047-01-15", monthsSooner: -8, interestSavedCents: -2_000_000 }
          : { payoffDate: "2044-06-15", monthsSooner: 15, interestSavedCents: 6_515_634 };
    return Promise.resolve(answer(offset));
  });
});

function answer(offset: {
  payoffDate: string;
  monthsSooner: number;
  interestSavedCents: number;
}): api.LoanWhatIfAnswer {
  return {
    accountId: "loan-1",
    baseline: {
      payoffDate: "2045-09-15",
      monthsToPayoff: 230,
      interestStillToPayCents: 40_000_000,
    },
    extras: null,
    offset: {
      payoffDate: offset.payoffDate,
      monthsToPayoff: 200,
      interestStillToPayCents: 33_000_000,
      monthsSooner: offset.monthsSooner,
      interestSavedCents: offset.interestSavedCents,
    },
  };
}

function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <LoanOffsetCard accountId="loan-1" offsetAccountId="offset-1" />
    </QueryClientProvider>,
  );
}

/** Until the balance read lands the slider is disabled at zero; tests wait for it to wake. */
async function readySlider(): Promise<HTMLInputElement> {
  await vi.waitFor(() =>
    expect((screen.getByTestId("loan-offset-slider") as HTMLInputElement).disabled).toBe(false),
  );
  const slider = screen.getByTestId("loan-offset-slider") as HTMLInputElement;
  expect(slider.value).toBe("3050000");
  return slider;
}

describe("LoanOffsetCard", () => {
  it("names the offset and what today’s balance saves against no offset", async () => {
    renderCard();
    expect(screen.getByRole("heading", { name: "Your offset" })).toBeTruthy();
    expect(await screen.findByText("Offset · CommBank · $30,500.00 today")).toBeTruthy();
    await vi.waitFor(() =>
      expect(api.fetchLoanWhatIf).toHaveBeenCalledWith("loan-1", { offsetCents: 0 }),
    );
    expect(await screen.findByText("$99,447")).toBeTruthy();
    expect(screen.getByText("vs no offset, if the balance stays put")).toBeTruthy();
    expect(screen.getByText("2 yrs 5 mos")).toBeTruthy();
    expect(screen.getByText("off the end of the loan")).toBeTruthy();
    // Starting at today, the slider has not been asked and stays silent.
    expect(screen.getByTestId("loan-offset-caption").textContent).toBe("");
  });

  it("starts the slider at today with a $10,000-rounded max and a tick", async () => {
    renderCard();
    const slider = await readySlider();
    // 4 × $30,500.00 = $122,000 → up to $130,000.00; today sits at 23.46 % of the track.
    expect(slider.max).toBe("13000000");
    expect(slider.step).toBe("100");
    expect(screen.getByText("today")).toBeTruthy();
  });

  it("answers a bigger offset in the caption, politely", async () => {
    renderCard();
    const slider = await readySlider();
    fireEvent.change(slider, { target: { value: "6100000" } });
    await vi.waitFor(() =>
      expect(api.fetchLoanWhatIf).toHaveBeenCalledWith("loan-1", { offsetCents: 6_100_000 }),
    );
    await vi.waitFor(() => {
      const caption = screen.getByTestId("loan-offset-caption").textContent ?? "";
      expect(caption).toContain("At $61,000: paid off Jun 2044");
      expect(caption).toContain("15 months sooner, and another $65,156 of interest saved.");
    });
  });

  it("answers a smaller offset the other way round", async () => {
    renderCard();
    const slider = await readySlider();
    fireEvent.change(slider, { target: { value: "1000000" } });
    await vi.waitFor(() =>
      expect(api.fetchLoanWhatIf).toHaveBeenCalledWith("loan-1", { offsetCents: 1_000_000 }),
    );
    await vi.waitFor(() => {
      const caption = screen.getByTestId("loan-offset-caption").textContent ?? "";
      expect(caption).toContain("At $10,000: paid off Jan 2047");
      expect(caption).toContain("8 months later, and $20,000 more interest over the life.");
    });
    // The paired field followed the slider.
    expect((screen.getByLabelText("Offset balance to try") as HTMLInputElement).value).toBe(
      "10,000",
    );
  });

  it("types into the paired field and the same ask follows", async () => {
    renderCard();
    await readySlider();
    const field = screen.getByLabelText("Offset balance to try") as HTMLInputElement;
    expect(field.value).toBe("30,500");
    fireEvent.change(field, { target: { value: "60000" } });
    await vi.waitFor(() =>
      expect(api.fetchLoanWhatIf).toHaveBeenCalledWith("loan-1", { offsetCents: 6_000_000 }),
    );
  });

  it("disables the slider when the offset is empty", async () => {
    vi.mocked(api.fetchAccountBalance).mockResolvedValue(0);
    renderCard();
    const slider = (await screen.findByTestId("loan-offset-slider")) as HTMLInputElement;
    expect(slider.disabled).toBe(true);
    expect(await screen.findByText("Offset · CommBank · $0.00 today")).toBeTruthy();
  });
});
