import { render, screen, within } from "@testing-library/react";
import type { Account } from "@/features/accounts/useAccounts";
import { overviewFixture } from "@/features/investments/fixtures";
import { netWorthFixture } from "@/features/networth/fixtures";
import type { NetWorth } from "@/features/networth/api";
import { everydayFixture } from "@/features/plan/fixtures";
import { TestProviders } from "@/test/providers";
import { MoneyNow } from "./MoneyNow";

// Invented figures only.
const account = {
  id: "a1",
  kind: "bank",
  connection_id: "c1",
  aspsp_name: "Mock ASPSP",
  display_name: "Current account",
  provider_name: null,
  product: null,
  iban_tail: "4821",
  currency: "EUR",
  manual_kind: null,
  in_expenses: true,
  sync_interval_hours: 6,
  history_days: 90,
  last_synced_at: new Date().toISOString(),
  last_sync_status: "ok",
  last_sync_error: null,
  archived_at: null,
  transaction_count: 12,
  balance: {
    amount: "2480.1500",
    currency: "EUR",
    balance_type: "CLBD",
    reference_date: "2026-09-14",
    source: "provider",
    captured_at: new Date().toISOString(),
  },
} as unknown as Account;

function money({
  netWorth = netWorthFixture(),
  everyday = true,
  investments = true,
}: {
  netWorth?: NetWorth | null;
  everyday?: boolean;
  investments?: boolean;
} = {}) {
  const ui = (nw: NetWorth | null) => (
    <TestProviders>
      <MoneyNow
        accounts={[account]}
        everyday={
          everyday
            ? everydayFixture({ account_ids: ["a1"] })
            : everydayFixture({ accounts: 0, account_ids: [], total: "0" })
        }
        investments={investments ? overviewFixture() : undefined}
        netWorth={nw ?? undefined}
        planLink
      />
    </TestProviders>
  );
  const view = render(ui(netWorth));
  return { ...view, again: (nw: NetWorth) => view.rerender(ui(nw)) };
}

/** The wealth card's group whose <dt> reads `label`. */
const cell = (label: string) =>
  screen
    .getAllByRole("term")
    .find((t) => t.textContent?.startsWith(label))!
    .closest("dl > div") as HTMLElement;

describe("the wealth card", () => {
  test("Liquid, then Net worth, then Cash available and the investments, Liquid's parts", () => {
    money();
    expect(screen.getAllByRole("term").map((t) => t.textContent)).toEqual([
      "Everyday money",
      "Liquid",
      "Net worth",
      "Cash available",
      "Investments",
    ]);
    // Liquid is the larger of the two, stepping down a size in a narrow cell.
    expect(within(cell("Liquid")).getAllByRole("definition")[0]).toHaveClass(
      "whitespace-nowrap",
      "text-2xl",
      "[@container(min-width:18rem)]:text-3xl",
    );
    expect(
      within(cell("Net worth")).getAllByRole("definition")[0],
    ).not.toHaveClass("[@container(min-width:18rem)]:text-3xl");
    expect(
      within(cell("Cash available")).getAllByRole("definition")[0],
    ).toHaveClass("text-xl");
    for (const label of ["Liquid", "Net worth"])
      expect(
        within(cell(label)).getByRole("link", { name: label }),
      ).toHaveAttribute("href", "/net-worth");
  });

  test("each figure says its change since the last month end; what it counts is on its page", () => {
    money();
    expect(
      within(cell("Liquid"))
        .getAllByRole("definition")
        .map((d) => d.textContent),
    ).toEqual(["€98,765.43", "−€350.50 Down 0.4% since 31 Oct"]);
    expect(
      within(cell("Net worth"))
        .getAllByRole("definition")
        .map((d) => d.textContent),
    ).toEqual(["€412,345.67", "+€2,100.00 Up 0.5% since 31 Oct"]);
    // A fall is red, a rise green, the % alike (Ruling 44, extended to net worth).
    expect(
      within(cell("Liquid")).getByText("−€350.50").closest(".text-danger"),
    ).not.toBeNull();
    expect(
      within(cell("Net worth"))
        .getByText("+€2,100.00")
        .closest(".text-success"),
    ).not.toBeNull();
  });

  test("with no month end to compare with, there is no change line", () => {
    money({ netWorth: netWorthFixture({ since_month_end: null }) });
    expect(
      within(cell("Liquid"))
        .getAllByRole("definition")
        .map((d) => d.textContent),
    ).toEqual(["€98,765.43"]);
  });

  test("a figure below zero keeps its minus sign and is red", () => {
    money({
      netWorth: netWorthFixture({ total: "-1200.0000", liquid: "-50.0000" }),
    });
    expect(
      screen.getByText("−€1,200.00").closest(".text-danger"),
    ).not.toBeNull();
    expect(screen.getByText("−€50.00").closest(".text-danger")).not.toBeNull();
  });

  test("what has no exchange rate is behind a warning ⓘ on Liquid's label", () => {
    money({
      netWorth: netWorthFixture({
        left_out: [{ name: "Beach hut", currency: "THB" }],
      }),
    });
    const tip = screen.getByRole("button", { name: "1 left out" });
    expect(within(cell("Liquid")).getAllByRole("term")[0]).toContainElement(
      tip,
    );
  });

  test("Hide amounts blurs every figure and change, but not the percentages", () => {
    localStorage.setItem("finpanel.hideAmounts", "true");
    try {
      money();
      for (const figure of [
        "€98,765.43",
        "−€350.50",
        "€412,345.67",
        "+€2,100.00",
      ])
        expect(screen.getByText(figure)).toHaveAttribute("aria-hidden", "true");
      expect(screen.getByText("0.5%").closest("[aria-hidden=true]")).toBeNull();
    } finally {
      localStorage.clear();
    }
  });

  test("a new figure gets one soft highlight", () => {
    const { again } = money();
    const value = () =>
      within(cell("Liquid")).getAllByRole("definition")[0]!.firstElementChild!;
    expect(value()).not.toHaveClass("motion-safe:animate-value-flash");
    again(netWorthFixture({ liquid: "98800.0000" }));
    expect(value()).toHaveClass("motion-safe:animate-value-flash");
  });

  test("each figure carries its page's icon, decorative, before its label", () => {
    money();
    for (const label of [
      "Everyday money",
      "Liquid",
      "Net worth",
      "Cash available",
      "Investments",
    ]) {
      const term = screen
        .getAllByRole("term")
        .find((t) => t.textContent?.startsWith(label))!;
      const tile = term.querySelector("svg")!.closest("span")!;
      expect(tile).toHaveAttribute("aria-hidden", "true");
      expect(tile).toHaveClass("bg-brand-bars");
    }
  });

  test("two cells share a row; a cell alone on its row takes all of it", () => {
    const ALONE = "[@container(min-width:36rem)]:col-span-2";
    const { unmount } = money();
    for (const label of ["Liquid", "Net worth", "Cash available"])
      expect(cell(label)).not.toHaveClass(ALONE);
    unmount();
    // No everyday account: Cash available is the large figure, the investments alone.
    money({ everyday: false });
    expect(cell("Investments")).toHaveClass(ALONE);
    expect(cell("Liquid")).not.toHaveClass(ALONE);
  });

  test("with nothing counted and nothing beside it, the large figure stands alone", () => {
    money({ netWorth: null, everyday: false, investments: false });
    expect(screen.getAllByRole("term").map((t) => t.textContent)).toEqual([
      "Cash available",
    ]);
  });
});
