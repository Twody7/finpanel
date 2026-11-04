import { render, screen, within } from "@testing-library/react";
import { CategoryDetails } from "./CategoryDetails";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { CATEGORIES, page, txn, year } from "@/features/expenses/fixtures";
import { currentMonth, yearOf } from "@/features/expenses/month";
import type { Rule } from "@/features/expenses/api";

const rent = CATEGORIES.find((c) => c.id === "c-rent")!;
const month = currentMonth();

/** The year summary with `total` against Rent in the running month. */
function yearWith(total: string, source: "live" | "imported" = "live") {
  const y = year({ year: yearOf(month) });
  return {
    ...y,
    months: y.months.map((m) =>
      m.month === month
        ? { ...m, source, categories: [{ category_id: "c-rent", total }] }
        : m,
    ),
  };
}

const rule = (o: Partial<Rule> = {}): Rule => ({
  id: "r1",
  pattern: "landlord",
  action: "categorise",
  category_ids: ["c-rent"],
  is_recurring: true,
  enabled: true,
  paused: false,
  matched_this_year: 9,
  matched_year: 2026,
  last_match: "2026-09-01",
  created_at: "2026-01-01T00:00:00Z",
  month_shift: { months_earlier: 0, next_month_from_day: null },
  schedule: { frequency: "monthly", due_month: null },
  ...o,
});

function show() {
  render(
    <TestProviders>
      <CategoryDetails category={rent} categories={CATEGORIES} />
    </TestProviders>,
  );
}

test("a used category says how much it holds, charts its months and lists its rules and latest entries", async () => {
  server.use(
    http.get("/api/v1/transactions", ({ request }) => {
      // Every month, this category only.
      const q = new URL(request.url).searchParams;
      expect(q.get("category_id")).toBe("c-rent");
      expect(q.get("month")).toBeNull();
      return HttpResponse.json(
        page(
          [
            txn({
              description: "Landlord",
              amount: "-800.0000",
              effective_date: "2026-09-01",
            }),
          ],
          { total: 12 },
        ),
      );
    }),
    http.get("/api/v1/expenses/year", () =>
      HttpResponse.json(yearWith("-800.0000")),
    ),
    http.get("/api/v1/rules", () =>
      HttpResponse.json([
        rule({ category_ids: ["c-rent", "c-food"] }),
        rule({ id: "r2", pattern: "old flat", enabled: false }),
        rule({
          id: "r3",
          pattern: "bluebird lettings",
          label: "Flat rent",
          enabled: false,
          matched_this_year: 0,
          matched_year: 2026,
        }),
      ]),
    ),
  );
  show();
  expect(
    await screen.findByText(/12 transactions · last on 1 Sept? 2026/),
  ).toBeInTheDocument();
  expect(screen.getByText(/spent in the last 12 months/i)).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Last 12 months" })).toBeVisible();
  // Rules: the running one first, its other options named; the one turned off says so.
  const rules = screen.getByRole("heading", { name: "Rules" }).parentElement!
    .parentElement!;
  const items = within(rules).getAllByRole("listitem");
  expect(items[0]).toHaveTextContent("“landlord”");
  expect(items[0]).toHaveTextContent("Matched 9 times this year");
  expect(items[0]).toHaveTextContent("Also offers 🍽️ Food");
  expect(items[1]).toHaveTextContent("“old flat”");
  expect(items[1]).toHaveTextContent("Off");
  // A named rule goes by its name.
  expect(items[2]).toHaveTextContent("“Flat rent”");
  expect(items[2]).not.toHaveTextContent("bluebird lettings");
  const latest = screen.getByRole("heading", {
    name: "Latest transactions",
  }).parentElement!;
  expect(latest).toHaveTextContent("Landlord");
  expect(latest).toHaveTextContent(/800/);
});

test("a brand-new category says so in each block, and has no latest list", async () => {
  show();
  expect(
    await screen.findByText("Nothing in this category yet."),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/monthly totals will show here once/i),
  ).toBeInTheDocument();
  expect(screen.getByText("No rule sets this category.")).toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "Latest transactions" }),
  ).toBeNull();
});

test("imported totals with no transactions behind them: the chart draws, the list explains", async () => {
  server.use(
    http.get("/api/v1/expenses/year", () =>
      HttpResponse.json(yearWith("-700.0000", "imported")),
    ),
  );
  show();
  expect(
    await screen.findByText(
      "No transactions yet · totals imported for 1 month",
    ),
  ).toBeInTheDocument();
  expect(screen.getByText("Imported")).toBeInTheDocument();
  expect(
    screen.getByText("No transactions yet. The chart shows imported totals."),
  ).toBeInTheDocument();
});
