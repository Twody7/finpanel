import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { formatMoney } from "@/shared/format";
import { counts, page, summary, txn } from "../fixtures";
import { renderExpenses } from "../testing";

const RENT_RULE = {
  id: "r1",
  pattern: "bluebird lettings",
  label: "Flat rent",
  amount: null,
  action: "categorise",
  category_ids: ["c-rent"],
  month_shift: { months_earlier: 0, next_month_from_day: null },
  is_recurring: true,
  enabled: true,
  paused: false,
  matched_this_year: 1,
  matched_year: 2026,
  last_match: "2026-09-01",
  created_at: "2026-01-01T00:00:00Z",
};

const STREAMLY_RULE = {
  ...RENT_RULE,
  id: "r2",
  pattern: "streamly",
  label: null,
  amount: { value: "-9.9900", currency: "EUR" },
  category_ids: ["c-food"],
};

beforeEach(() => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({
            id: "t1",
            description: "Bluebird Lettings",
            amount: "-700.0000",
            classification: "categorised",
            category_id: "c-rent",
            triage_source: "rule",
            rule: {
              id: "r1",
              pattern: "bluebird lettings",
              label: "Flat rent",
            },
          }),
        ]),
      ),
    ),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ rule: 1, all: 1 })),
    ),
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(summary({ booked: 1, sorted: 1 })),
    ),
    http.get("/api/v1/rules", () =>
      HttpResponse.json([RENT_RULE, STREAMLY_RULE]),
    ),
  );
});

test("a rule's name stands in for its pattern where a row names it", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const box = within(grid).getByRole("combobox", {
    name: /Category for Bluebird Lettings/,
  });
  expect(box).toHaveAccessibleDescription("Set by rule “Flat rent”");
  await user.click(
    within(grid).getByRole("button", {
      name: "More actions for Bluebird Lettings",
    }),
  );
  expect(
    await screen.findByRole("menuitem", { name: "Edit rule “Flat rent”" }),
  ).toBeInTheDocument();
});

test("rule mode's title names the rule", async () => {
  renderExpenses("/expenses?month=2026-09&rule=r1&year=2026");
  expect(
    await screen.findByText("1 entry matched by “Flat rent” in 2026"),
  ).toBeInTheDocument();
});

test("rule mode's title of an unnamed rule with an amount carries the amount", async () => {
  renderExpenses("/expenses?month=2026-09&rule=r2&year=2026");
  const amount = formatMoney("-9.9900", "EUR", "en-GB", {
    signDisplay: "exceptZero",
  });
  expect(
    await screen.findByText(
      `1 entry matched by “streamly” at ${amount} in 2026`,
    ),
  ).toBeInTheDocument();
});
