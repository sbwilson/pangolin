// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../api.ts";
import { type AccountView, ApiError, type Me } from "../api.ts";
import { OwnershipCard } from "./OwnershipCard.tsx";

vi.mock("../api.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.ts")>()),
  updateAccount: vi.fn(),
}));

afterEach(cleanup);
beforeEach(() => vi.resetAllMocks());

const me: Me = {
  personId: "p-alex",
  displayName: "Alex",
  colour: "#000000",
  authAt: "2026-07-15T00:00:00Z",
  canInvite: false,
  demo: false,
  enrolment: "complete",
  needs: [],
  recoveryCodes: { issued: true, remaining: 10 },
  partner: { personId: "p-sam", displayName: "Sam" },
};

function propertyAccount(overrides: Partial<AccountView> = {}): AccountView {
  return {
    id: "prop-1",
    name: "Investment property",
    type: "property",
    currency: "AUD",
    isPrivate: false,
    institutionId: null,
    openedOn: null,
    closedOn: null,
    isSavings: false,
    lowBalanceThresholdCents: 0,
    owners: [{ personId: "p-alex", shareBp: 10000 }],
    pool: "shared",
    lastImport: null,
    ...overrides,
  };
}

function renderCard(account: AccountView) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <OwnershipCard account={account} me={me} />
    </QueryClientProvider>,
  );
}

describe("OwnershipCard", () => {
  it("saves a 60/40 split through updateAccount", async () => {
    vi.mocked(api.updateAccount).mockResolvedValue(propertyAccount());
    renderCard(propertyAccount());

    await userEvent.click(screen.getByRole("checkbox", { name: "Sam" }));
    await userEvent.clear(screen.getByLabelText("Sam share (%)"));
    await userEvent.type(screen.getByLabelText("Sam share (%)"), "40");
    await userEvent.clear(screen.getByLabelText("Alex share (%)"));
    await userEvent.type(screen.getByLabelText("Alex share (%)"), "60");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(api.updateAccount).toHaveBeenCalledWith("prop-1", {
        owners: [
          { personId: "p-alex", shareBp: 6000 },
          { personId: "p-sam", shareBp: 4000 },
        ],
      }),
    );
    expect(await screen.findByText("Ownership saved.")).toBeTruthy();
  });

  it("quick-sets all to you and 50/50", async () => {
    vi.mocked(api.updateAccount).mockResolvedValue(propertyAccount());
    renderCard(
      propertyAccount({
        owners: [
          { personId: "p-alex", shareBp: 6000 },
          { personId: "p-sam", shareBp: 4000 },
        ],
      }),
    );

    await userEvent.click(screen.getByRole("button", { name: "All to you" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.updateAccount).toHaveBeenCalledWith("prop-1", {
        owners: [{ personId: "p-alex", shareBp: 10000 }],
      }),
    );

    await userEvent.click(screen.getByRole("button", { name: "50 / 50" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.updateAccount).toHaveBeenLastCalledWith("prop-1", {
        owners: [
          { personId: "p-alex", shareBp: 5000 },
          { personId: "p-sam", shareBp: 5000 },
        ],
      }),
    );
  });

  it("refuses shares that do not add to 100% and says so", async () => {
    renderCard(
      propertyAccount({
        owners: [
          { personId: "p-alex", shareBp: 5000 },
          { personId: "p-sam", shareBp: 5000 },
        ],
      }),
    );
    await userEvent.clear(screen.getByLabelText("Alex share (%)"));
    await userEvent.type(screen.getByLabelText("Alex share (%)"), "60");
    expect(screen.getByText("The shares must add to 100%")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.updateAccount).not.toHaveBeenCalled();
  });

  it("is locked while the account is private", () => {
    renderCard(propertyAccount({ isPrivate: true }));
    expect(
      screen.getByText("A private account has one owner — make it shared to split it."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("shows the server's refusal", async () => {
    vi.mocked(api.updateAccount).mockRejectedValue(
      new ApiError(400, "bad_share", "Shares must add to 100%"),
    );
    renderCard(propertyAccount());
    await userEvent.click(screen.getByRole("button", { name: "50 / 50" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Shares must add to 100%")).toBeTruthy();
  });

  it("disables Save while the draft matches the saved owners", () => {
    renderCard(propertyAccount());
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
