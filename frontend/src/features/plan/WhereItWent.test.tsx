import { render, screen, within } from "@testing-library/react";
import { TestProviders } from "@/test/providers";
import type { Plan, Transfer } from "./api";
import { planFixture } from "./fixtures";
import { WhereItWent } from "./WhereItWent";

const line = (over: Partial<Transfer>): Transfer => ({
  id: "t",
  account_id: "a",
  display_name: "Account",
  role: "savings",
  kind: "bank",
  share: "50.00",
  amount: "0.00",
  state: "todo",
  matched: null,
  can_record_balance: false,
  ...over,
});

const closed = (
  close: Partial<Plan["close"]>,
  transfers: Transfer[] = [],
): Plan =>
  planFixture({
    month: "2026-09",
    status: "closed",
    plannable: false,
    transfers,
    close: {
      ...planFixture().close,
      closed_at: "2026-10-02T09:00:00Z",
      spent: "2900.00",
      income: "4200.00",
      net: "1300.00",
      ...close,
    },
  });

function show(plan: Plan, confirmed = true) {
  render(
    <TestProviders>
      <WhereItWent plan={plan} month="2026-09" confirmed={confirmed} />
    </TestProviders>,
  );
  return screen.getByRole("list", { name: /where the money went/i });
}

/** Each legend item as "label · amount · percent". */
const items = (legend: HTMLElement) =>
  within(legend)
    .getAllByRole("listitem")
    .map((li) =>
      Array.from(li.querySelectorAll("[data-part]"))
        .map((x) => x.textContent)
        .join(" · "),
    );

test("moved transfers count by role: matched at what the entry moved, skipped and to-do not at all", async () => {
  const legend = show(
    closed({}, [
      line({
        id: "t1",
        role: "savings",
        amount: "700.00",
        state: "matched",
        matched: {
          id: "x",
          account_name: "Joint",
          description: "To savings",
          amount: "-702.00",
          effective_date: "2026-09-03",
        },
      }),
      line({ id: "t2", role: "investing", amount: "400.00", state: "manual" }),
      line({ id: "t3", role: "investing", amount: "200.00", state: "skipped" }),
      line({ id: "t4", role: null, amount: "50.00", state: "manual" }),
      line({ id: "t5", role: "savings", amount: "90.00", state: "todo" }),
    ]),
  );
  expect(items(legend)).toEqual([
    "Expenses · €2,900.00 · 69%",
    "Savings · €702.00 · 17%",
    "Investing · €400.00 · 10%",
    "Other transfers · €50.00 · 1%",
    "Left over · €148.00 · 4%",
  ]);
  for (const part of legend.querySelectorAll(
    '[data-part="amount"], [data-part="percent"]',
  )) {
    expect(part).toHaveClass("whitespace-nowrap");
  }
  expect(screen.getByText("Of the €4,200.00 that came in")).toBeInTheDocument();
  expect(
    screen.getByText(
      "2 planned transfers weren’t done, so they aren’t counted.",
    ),
  ).toBeInTheDocument();
});

test("a planned destination shows even when nothing moved to it", async () => {
  const legend = show(
    closed({}, [
      line({ id: "t1", role: "savings", amount: "700.00", state: "skipped" }),
    ]),
  );
  expect(items(legend)).toEqual([
    "Expenses · €2,900.00 · 69%",
    "Savings · €0.00 · 0%",
    "Left over · €1,300.00 · 31%",
  ]);
  expect(
    screen.getByText("1 planned transfer wasn’t done, so it isn’t counted."),
  ).toBeInTheDocument();
});

test("without a confirmed plan only expenses and what was left over", async () => {
  // The live preview's lines are not transfers that happened.
  const legend = show(
    closed({}, [line({ id: null, amount: "650.00" })]),
    false,
  );
  expect(items(legend)).toEqual([
    "Expenses · €2,900.00 · 69%",
    "Left over · €1,300.00 · 31%",
  ]);
  expect(
    screen.getByText(
      "No plan was confirmed for September, so money moved to savings or investing counts as left over.",
    ),
  ).toBeInTheDocument();
});

test("an overspent month says by how much and has nothing left over", async () => {
  const legend = show(
    closed({ spent: "3000.00", income: "2800.00", net: "-200.00" }, [
      line({ id: "t1", role: "savings", amount: "100.00", state: "manual" }),
    ]),
  );
  expect(items(legend)).toEqual([
    "Expenses · €3,000.00 · 97%",
    "Savings · €100.00 · 3%",
  ]);
  expect(
    screen.getByText(
      "Spending and transfers came to €300.00 more than the month’s income.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText(/that came in/i)).toBeNull();
});

test("a month with nothing in or out says so instead of drawing a bar", async () => {
  render(
    <TestProviders>
      <WhereItWent
        plan={closed({ spent: "0.00", income: "0.00", net: "0.00" })}
        month="2026-09"
        confirmed={false}
      />
    </TestProviders>,
  );
  expect(
    screen.getByRole("heading", { name: /where the money went/i }),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Nothing came in or went out in September."),
  ).toBeInTheDocument();
  expect(screen.queryByRole("list")).toBeNull();
});

test("no snapshot, no section", async () => {
  render(
    <TestProviders>
      <WhereItWent
        plan={closed({ spent: null, income: null, net: null })}
        month="2026-09"
        confirmed={false}
      />
    </TestProviders>,
  );
  expect(screen.queryByText(/where the money went/i)).toBeNull();
});

test("Hide amounts blurs the amounts but keeps the percents", async () => {
  localStorage.setItem("finpanel.hideAmounts", "true");
  try {
    const legend = show(closed({}), false);
    const expenses = within(legend).getAllByRole("listitem")[0]!;
    expect(within(expenses).getByText("€2,900.00")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(within(expenses).getByText("69%")).not.toHaveAttribute(
      "aria-hidden",
    );
    expect(within(expenses).getByText("hidden")).toBeInTheDocument();
  } finally {
    localStorage.removeItem("finpanel.hideAmounts");
  }
});
