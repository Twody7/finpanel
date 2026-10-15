import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import userEvent from "@testing-library/user-event";
import { CATEGORIES, summary, year } from "../fixtures";
import { renderExpenses } from "../testing";

test("is about the month only: its bars and the comparison, no year charts", async () => {
  server.use(
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(
        summary({
          unsorted: 3,
          unsorted_out_total: "20.0000",
          categories: [{ category_id: "c-food", total: "-412.5000" }],
        }),
      ),
    ),
  );
  renderExpenses("/expenses/overview?month=2026-09");
  const month = await screen.findByRole("region", { name: "September" });
  expect(within(month).getByText("Food")).toBeInTheDocument();
  expect(within(month).getByText("To categorise (3)")).toBeInTheDocument();
  expect(
    screen.getByRole("heading", { name: /^Compared with/ }),
  ).toBeInTheDocument();
  // Each bar says its share of the month's spending: 412.50 of 432.50.
  expect(within(month).getByText("95%")).toBeInTheDocument();
  expect(
    screen.getByRole("region", { name: "Versus your usual" }),
  ).toBeInTheDocument();
  // The year's columns and table moved to the Dashboard, over the last 12 months.
  expect(screen.queryByRole("heading", { name: /^Spending in/ })).toBeNull();
  expect(screen.queryByRole("img", { name: /by month/ })).toBeNull();
  expect(screen.queryByRole("table", { name: /by category/ })).toBeNull();
});

describe("overview cases", () => {
  afterEach(() => vi.useRealTimers());

  function serve(y = year()) {
    server.use(
      http.get("/api/v1/expenses/summary", () =>
        HttpResponse.json(
          summary({
            unsorted: 3,
            unsorted_out_total: "20.0000",
            categories: [
              { category_id: "c-food", total: "-412.5000" },
              { category_id: "c-health", total: "12.0000" },
            ],
          }),
        ),
      ),
      http.get("/api/v1/expenses/year", () => HttpResponse.json(y)),
    );
  }

  test("the to-categorise bar is hatched and the refund is a text row", async () => {
    serve();
    renderExpenses("/expenses/overview?month=2026-09");
    const month = await screen.findByRole("region", { name: "September" });
    const row = within(month).getByText("To categorise (3)").closest("div")!;
    const bar = row.querySelector<HTMLElement>(
      "[style*='repeating-linear-gradient']",
    );
    expect(bar).not.toBeNull();
    const food = within(month).getByText("Food").closest("div")!;
    expect(
      food.querySelector("[style*='repeating-linear-gradient']"),
    ).toBeNull();
    expect(within(month).getByText("+€12.00 (refunds)")).toBeInTheDocument();
  });

  test("a category's colour comes from the last 12 months, as on the Dashboard", async () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-09-15T12:00:00Z"),
    });
    // Rent leads the last 12 months and Food spent nothing in them, so on an older month
    // Food stays grey even where it outspends Rent: one key for every page, not one per month.
    const base = year();
    const rent = {
      ...base,
      months: base.months.map((m, i) =>
        i === 3
          ? {
              ...m,
              source: "live" as const,
              spent: "800.0000",
              categories: [{ category_id: "c-rent", total: "-800.0000" }],
            }
          : m,
      ),
    };
    server.use(
      // Only the window's years have data: February 2024's own year has none.
      http.get("/api/v1/expenses/year", ({ request }) => {
        const y = Number(new URL(request.url).searchParams.get("year"));
        return HttpResponse.json(
          y === 2026 ? rent : year({ year: y, months: [] }),
        );
      }),
      http.get("/api/v1/expenses/summary", () =>
        HttpResponse.json(
          summary({
            categories: [
              { category_id: "c-food", total: "-412.5000" },
              { category_id: "c-rent", total: "-100.0000" },
            ],
          }),
        ),
      ),
    );
    renderExpenses("/expenses/overview?month=2024-02");
    const month = await screen.findByRole("region", { name: "February" });
    const fill = (name: string) =>
      within(month)
        .getByText(name)
        .closest("div")!
        .querySelector<HTMLElement>("[style*='background-color']")?.style
        .backgroundColor;
    expect(fill("Rent")).toBe("rgb(var(--chart-1))");
    expect(fill("Food")).toBe("rgb(var(--chart-other))");
  });
});

test("net figures in the comparison take the net colour; differences stay plain", async () => {
  server.use(
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(
        summary({
          spent: "412.5000",
          net: "-412.5000",
          booked: 4,
          categories: [{ category_id: "c-food", total: "-412.5000" }],
        }),
      ),
    ),
    http.get("/api/v1/expenses/year", () => HttpResponse.json(year())),
  );
  renderExpenses("/expenses/overview?month=2026-09");
  const net = await screen.findByRole("rowheader", { name: "Net" });
  const cells = within(net.closest("tr")!).getAllByRole("cell");
  expect(cells[0]).toHaveClass("text-danger");
  expect(cells[1]).toHaveClass("text-danger");
  expect(cells[2]).not.toHaveClass("text-danger");
});

describe("with Hide amounts on", () => {
  beforeEach(() => localStorage.setItem("finpanel.hideAmounts", "true"));
  afterEach(() => localStorage.removeItem("finpanel.hideAmounts"));

  test("the month's totals blur; its bars stay", async () => {
    server.use(
      http.get("/api/v1/expenses/summary", () =>
        HttpResponse.json(
          summary({
            booked: 4,
            categories: [{ category_id: "c-food", total: "-412.5000" }],
          }),
        ),
      ),
    );
    renderExpenses("/expenses/overview?month=2026-09");
    const month = await screen.findByRole("region", { name: "September" });
    expect(within(month).getByText("€412.50")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    // The bar itself still shows the proportion.
    expect(
      within(month)
        .getByText("Food")
        .closest("div")!
        .querySelector("[style*='background-color']"),
    ).not.toBeNull();
  });
});

test("versus your usual: this month's spending against the average of the months before", async () => {
  const months = year().months.map((m, i) =>
    i >= 5 && i <= 7
      ? {
          ...m,
          source: "live" as const,
          categories: [{ category_id: "c-food", total: "-300.0000" }],
        }
      : m,
  );
  server.use(
    // Only 2026 has these months; the year before has none.
    http.get("/api/v1/expenses/year", ({ request }) =>
      new URL(request.url).searchParams.get("year") === "2026"
        ? HttpResponse.json(year({ months }))
        : HttpResponse.json(year({ year: 2025, months: [] })),
    ),
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(
        summary({
          categories: [{ category_id: "c-food", total: "-420.0000" }],
        }),
      ),
    ),
  );
  renderExpenses("/expenses/overview?month=2026-09");
  const usual = await screen.findByRole("region", {
    name: "Versus your usual",
  });
  await waitFor(() =>
    expect(within(usual).getByText("Food")).toBeInTheDocument(),
  );
  expect(usual).toHaveTextContent(/\+€?120[.,]00/);
  // The usual is printed beside the difference: the line has a value.
  expect(usual).toHaveTextContent(/vs €?300[.,]00\s?€? usual/);
  expect(usual).toHaveTextContent("Line: average of the 3 months before");
});

test("versus your usual: showing every category is a bordered button that says it is open", async () => {
  // Ten spending categories: more than the eight the card shows at first.
  const extra = Array.from({ length: 6 }, (_, i) => ({
    ...CATEGORIES[0]!,
    id: `c-extra-${i}`,
    name: `Extra ${i}`,
    sort_order: 10 + i,
  }));
  const spent = [...CATEGORIES, ...extra]
    .filter((c) => c.kind === "expense" && !c.archived_at)
    .map((c, i) => ({ category_id: c.id, total: `-${100 + i * 10}.0000` }));
  const months = year().months.map((m, i) =>
    i >= 5 && i <= 7 ? { ...m, source: "live" as const, categories: [] } : m,
  );
  server.use(
    http.get("/api/v1/categories", () =>
      HttpResponse.json([...CATEGORIES, ...extra]),
    ),
    http.get("/api/v1/expenses/year", ({ request }) =>
      new URL(request.url).searchParams.get("year") === "2026"
        ? HttpResponse.json(year({ months }))
        : HttpResponse.json(year({ year: 2025, months: [] })),
    ),
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(summary({ categories: spent })),
    ),
  );
  renderExpenses("/expenses/overview?month=2026-09");
  const usual = await screen.findByRole("region", {
    name: "Versus your usual",
  });
  const toggle = await within(usual).findByRole("button", {
    name: `Show all ${spent.length} categories`,
  });
  expect(toggle).toHaveClass("border-border-strong");
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  // Food's change is the smallest, so it waits behind the button.
  expect(within(usual).queryByText("Food")).toBeNull();
  await userEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(toggle).toHaveAccessibleName("Show the biggest changes only");
  expect(within(usual).getByText("Food")).toBeInTheDocument();
});
