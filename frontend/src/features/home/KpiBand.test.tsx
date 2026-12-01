import { render, screen, within } from "@testing-library/react";
import type { Account } from "@/features/accounts/useAccounts";
import { overviewFixture } from "@/features/investments/fixtures";
import { netWorthFixture } from "@/features/networth/fixtures";
import type { NetWorth } from "@/features/networth/api";
import { currentFixture, everydayFixture } from "@/features/plan/fixtures";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { KpiBand } from "./KpiBand";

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

/**
 * The band with Net worth (`null`: without it) and `m` other money cells: Cash, then
 * everyday, investments, plan.
 */
function band(m: 1 | 2 | 3 | 4, netWorth: NetWorth | null = netWorthFixture()) {
  server.use(
    http.get("/api/v1/plan/current", () =>
      HttpResponse.json(currentFixture({ status: "ready" })),
    ),
  );
  return render(
    <TestProviders>
      <KpiBand
        accounts={[account]}
        month="2026-11"
        netWorth={netWorth ?? undefined}
        everyday={m >= 2 ? everydayFixture() : undefined}
        investments={m >= 3 ? overviewFixture() : undefined}
        plan={m >= 4}
      />
    </TestProviders>,
  );
}

const cells = (container: HTMLElement) => [
  ...container.querySelector("dl")!.children,
];

/** The class list of an element, split, so a test can compare it whole. */
const classes = (el: Element) => el.className.split(/\s+/).filter(Boolean);

describe("Net worth leads the band", () => {
  test("it is the first cell, its label links to the Net worth page", () => {
    band(1);
    const b = screen.getByRole("region", { name: /this month at a glance/i });
    const terms = within(b)
      .getAllByRole("term")
      .map((t) => t.textContent);
    expect(terms.slice(0, 3)).toEqual([
      "Net worth",
      "Liquid",
      "Cash available",
    ]);
    expect(within(b).getByRole("link", { name: "Net worth" })).toHaveAttribute(
      "href",
      "/net-worth",
    );
  });

  test("it takes the lead's size; Cash available becomes a normal cell", () => {
    const { container } = band(2);
    const [nw, cash] = cells(container);
    const total = within(nw as HTMLElement).getAllByRole("definition")[0]!;
    expect(total).toHaveClass("[@container(min-width:18rem)]:text-3xl");
    const cashValue = within(cash as HTMLElement).getAllByRole(
      "definition",
    )[0]!;
    expect(cashValue).not.toHaveClass("text-3xl");
    expect(cashValue).toHaveClass("text-2xl");
  });

  test("without Net worth, Cash available keeps the lead", () => {
    const { container } = band(2, null);
    const [cash] = cells(container);
    expect(screen.queryByText("Net worth")).not.toBeInTheDocument();
    expect(
      within(cash as HTMLElement).getAllByRole("definition")[0],
    ).toHaveClass("text-3xl");
  });

  test("with nothing counted yet there is no Net worth cell", () => {
    const { container } = band(
      2,
      netWorthFixture({ has_data: false, since_month_end: null }),
    );
    expect(screen.queryByText("Net worth")).not.toBeInTheDocument();
    expect(cells(container)).toHaveLength(5);
    expect(
      within(cells(container)[0] as HTMLElement).getAllByRole("definition")[0],
    ).toHaveClass("text-3xl");
  });
});

describe("the Net worth cell", () => {
  const cell = (container: HTMLElement) => cells(container)[0] as HTMLElement;

  test("Total, its change since the last month end, then Liquid", () => {
    const { container } = band(1);
    const c = cell(container);
    const terms = within(c)
      .getAllByRole("term")
      .map((t) => t.textContent);
    expect(terms).toEqual(["Net worth", "Liquid"]);
    const defs = within(c).getAllByRole("definition");
    expect(defs.map((d) => d.textContent)).toEqual([
      "€412,345.67",
      "+€2,100.00 Up 0.5% since 31 Oct",
      "€98,765.43",
    ]);
    // The % takes its own sign's tone, as the amount does.
    expect(
      within(c).getByText("0.5%").closest("span.text-success"),
    ).not.toBeNull();
    // The rise is green; the words around it stay muted.
    expect(
      within(c).getByText("+€2,100.00").closest("span.text-success"),
    ).not.toBeNull();
  });

  test("a fall is red with its minus sign, as on Investments; no change is muted", () => {
    const { container, unmount } = band(
      1,
      netWorthFixture({
        since_month_end: {
          base_day: "2026-10-31",
          total: "-75.5000",
          liquid: "0.0000",
          total_pct: "-0.12",
          liquid_pct: null,
        },
      }),
    );
    const fall = within(cell(container)).getByText("−€75.50");
    expect(fall.closest("span.text-danger")).not.toBeNull();
    expect(
      within(cell(container)).getByText("0.1%").closest("span.text-danger"),
    ).not.toBeNull();
    unmount();
    const again = band(
      1,
      netWorthFixture({
        since_month_end: {
          base_day: "2026-10-31",
          total: "0.0000",
          liquid: "0.0000",
          total_pct: "0.00",
          liquid_pct: "0.00",
        },
      }),
    );
    const none = within(cell(again.container)).getByText("€0.00");
    expect(none.closest("span.text-text-muted")).not.toBeNull();
  });

  test("with no month end to compare with, there is no change line", () => {
    const { container } = band(1, netWorthFixture({ since_month_end: null }));
    const defs = within(cell(container)).getAllByRole("definition");
    expect(defs.map((d) => d.textContent)).toEqual([
      "€412,345.67",
      "€98,765.43",
    ]);
  });

  test("a figure below zero keeps its minus sign and is red", () => {
    const { container } = band(
      1,
      netWorthFixture({ total: "-1200.0000", liquid: "-50.0000" }),
    );
    const c = cell(container);
    expect(
      within(c).getByText("−€1,200.00").closest(".text-danger"),
    ).not.toBeNull();
    expect(
      within(c).getByText("−€50.00").closest(".text-danger"),
    ).not.toBeNull();
  });

  test("a figure never breaks inside a number, and steps down a size in a narrow cell", () => {
    const { container } = band(4);
    const [total, , liquid] = within(cell(container)).getAllByRole(
      "definition",
    );
    expect(total).toHaveClass(
      "whitespace-nowrap",
      "text-2xl",
      "[@container(min-width:18rem)]:text-3xl",
    );
    expect(liquid).toHaveClass("whitespace-nowrap", "text-xl");
    expect(cell(container)).toHaveClass("[container-type:inline-size]");
  });

  test("what has no exchange rate is behind a warning ⓘ on the label", () => {
    const { container } = band(
      1,
      netWorthFixture({
        left_out: [{ name: "Beach hut", currency: "THB" }],
      }),
    );
    const c = cell(container);
    const tip = within(c).getByRole("button", { name: "1 left out" });
    expect(within(c).getAllByRole("term")[0]).toContainElement(tip);
    expect(c).toHaveTextContent(/No exchange rate:/);
    expect(c).toHaveTextContent(/Beach hut \(THB\)/);
  });

  test("Hide amounts keeps the percentage visible", () => {
    localStorage.setItem("finpanel.hideAmounts", "true");
    try {
      const { container } = band(1);
      const pct = within(cell(container)).getByText("0.5%");
      expect(pct.closest("[aria-hidden=true]")).toBeNull();
    } finally {
      localStorage.clear();
    }
  });

  test("Hide amounts blurs the Total, its change and Liquid", () => {
    localStorage.setItem("finpanel.hideAmounts", "true");
    try {
      const { container } = band(1);
      const c = cell(container);
      for (const figure of ["€412,345.67", "+€2,100.00", "€98,765.43"])
        expect(within(c).getByText(figure)).toHaveAttribute(
          "aria-hidden",
          "true",
        );
    } finally {
      localStorage.clear();
    }
  });

  test("a new Total gets one soft highlight", () => {
    const { container, rerender } = band(1);
    const value = () =>
      within(cell(container)).getAllByRole("definition")[0]!.firstElementChild!;
    expect(value()).not.toHaveClass("motion-safe:animate-value-flash");
    rerender(
      <TestProviders>
        <KpiBand
          accounts={[account]}
          month="2026-11"
          netWorth={netWorthFixture({ total: "412400.0000" })}
        />
      </TestProviders>,
    );
    expect(value()).toHaveClass("motion-safe:animate-value-flash");
  });
});

describe("the band's spans with Net worth", () => {
  test("one other money cell: one row from xl", () => {
    const { container } = band(1);
    expect(classes(container.querySelector("dl")!)).toEqual(
      expect.arrayContaining([
        "lg:grid-cols-6",
        "xl:grid-cols-[1.4fr_repeat(4,minmax(0,1fr))]",
      ]),
    );
    const [nw, cash, spent, income, net] = cells(container);
    expect(nw).toHaveClass("col-span-2", "lg:col-span-3", "xl:col-span-1");
    expect(cash).toHaveClass(
      "col-span-2",
      "sm:col-span-1",
      "lg:col-span-3",
      "xl:col-span-1",
    );
    expect(spent).toHaveClass(
      "col-span-2",
      "sm:col-span-1",
      "lg:col-span-2",
      "xl:col-span-1",
    );
    for (const pair of [income, net])
      expect(pair).toHaveClass("lg:col-span-2", "xl:col-span-1");
    // One row: from 32rem of cell, Liquid sits beside the Total at every width.
    const liquidTerm = within(nw as HTMLElement).getByText("Liquid");
    expect(liquidTerm).toHaveClass("[@container(min-width:32rem)]:col-start-2");
  });

  test.each([
    [2, ["lg:col-span-6", "lg:col-span-6"]],
    [3, ["lg:col-span-4", "lg:col-span-4", "lg:col-span-4"]],
    [4, ["lg:col-span-3", "lg:col-span-3", "lg:col-span-3", "lg:col-span-3"]],
  ] as const)(
    "%i other money cells: Net worth is a tall lead from xl, the rest beside it",
    async (m, money) => {
      const { container } = band(m);
      // The plan's cell holds placeholders until its read settles.
      if (m === 4) await screen.findByRole("link", { name: /plan$/i });
      const grid = container.querySelector("dl")!;
      expect(grid).toHaveClass(
        "lg:grid-cols-12",
        "xl:grid-cols-[4.2fr_repeat(12,minmax(0,1fr))]",
        // Narrower from 3xl: the lead's figures stay stacked, the cells beside it gain.
        "3xl:grid-cols-[2.6fr_repeat(12,minmax(0,1fr))]",
      );
      const all = cells(container);
      // Spanning both rows from xl, the lead keeps Total, its change and Liquid stacked:
      // Liquid moves beside the Total only below xl (a full row on a tablet).
      const liquidTerm = within(all[0] as HTMLElement).getByText("Liquid");
      expect(liquidTerm).toHaveClass(
        "max-xl:[@container(min-width:32rem)]:col-start-2",
      );
      expect(liquidTerm).not.toHaveClass(
        "[@container(min-width:32rem)]:col-start-2",
      );
      expect(all).toHaveLength(1 + m + 3);
      expect(all[0]).toHaveClass(
        "col-span-2",
        "lg:col-span-12",
        "xl:col-span-1",
        "xl:row-span-2",
      );
      money.forEach((span, i) => {
        const c = all[1 + i]!;
        expect(c).toHaveClass("col-span-2", span);
        // Paired on a tablet, but an odd last one goes across the row.
        if (m === 3 && i === 2) expect(c).not.toHaveClass("sm:col-span-1");
        else expect(c).toHaveClass("sm:col-span-1");
        expect(classes(c).some((k) => k.startsWith("3xl:"))).toBe(false);
      });
      const [spent, income, net] = all.slice(1 + m);
      expect(spent).toHaveClass("col-span-2", "lg:col-span-4");
      for (const pair of [income, net])
        expect(pair).toHaveClass("lg:col-span-4");
    },
  );
});
