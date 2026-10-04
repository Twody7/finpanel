import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { summary, year } from "../fixtures";
import { renderExpenses } from "../testing";

test("shows the month's bars, a hatched to-sort bar and the year table with imported months marked", async () => {
  const base = year();
  const y = {
    ...base,
    months: base.months.map((m, i) =>
      i === 0
        ? {
            ...m,
            source: "imported" as const,
            spent: "300.0000",
            categories: [{ category_id: "c-food", total: "-300.0000" }],
          }
        : m,
    ),
  };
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
    http.get("/api/v1/expenses/year", () => HttpResponse.json(y)),
  );
  renderExpenses("/expenses/overview?month=2026-09");
  const month = await screen.findByRole("region", { name: "September" });
  expect(within(month).getByText("Food")).toBeInTheDocument();
  expect(within(month).getByText("To sort (3)")).toBeInTheDocument();
  const table = screen.getByRole("table", { name: "2026 by category" });
  expect(
    within(table).getByRole("columnheader", { name: /Jan.*Imported/ }),
  ).toBeInTheDocument();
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

  test("the to-sort bar is hatched and the refund is a text row", async () => {
    serve();
    renderExpenses("/expenses/overview?month=2026-09");
    const month = await screen.findByRole("region", { name: "September" });
    const row = within(month).getByText("To sort (3)").closest("div")!;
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

  test("the current month reads 'so far' and an imported month is marked in the chart", async () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-09-15T12:00:00Z"),
    });
    const base = year();
    serve({
      ...base,
      months: base.months.map((m, i) =>
        i === 0 ? { ...m, source: "imported" as const, spent: "10.0000" } : m,
      ),
    });
    renderExpenses("/expenses/overview?month=2026-09");
    const chart = await screen.findByRole("img", { name: "2026 by month" });
    expect(within(chart).getByText("so far")).toBeInTheDocument();
    // The imported axis suffix is gone: hatching, legend and table badges say "imported".
    expect(within(chart).getByText("Jan")).toBeInTheDocument();
    expect(within(chart).queryByText(/·/)).toBeNull();
    const legend = chart.closest("section")!;
    expect(within(legend).getByText("Imported")).toBeInTheDocument();
  });

  test("year card has its own heading, an income tick, and a to-sort legend entry", async () => {
    const base = year();
    serve({
      ...base,
      months: base.months.map((m, i) =>
        i === 1
          ? {
              ...m,
              source: "live" as const,
              spent: "100.0000",
              income: "2950.0000",
              unsorted_out_total: "60.0000",
              categories: [{ category_id: "c-food", total: "-100.0000" }],
            }
          : m,
      ),
    });
    renderExpenses("/expenses/overview?month=2026-09");
    const heading = await screen.findByRole("heading", {
      name: "Spending in 2026",
    });
    const card = heading.closest("section")!;
    expect(within(card).getAllByTestId("income-tick")).toHaveLength(1);
    expect(within(card).getByText("To sort")).toBeInTheDocument();
    // Gridlines are labelled at the nice maximum and its half.
    expect(within(card).getByText("€3,000.00")).toBeInTheDocument();
    expect(within(card).getByText("€1,500.00")).toBeInTheDocument();
  });

  test("a category keeps one colour in the month card and the year legend", async () => {
    const base = year();
    serve({
      ...base,
      months: base.months.map((m, i) =>
        i === 0
          ? {
              ...m,
              source: "live" as const,
              spent: "300.0000",
              categories: [{ category_id: "c-food", total: "-300.0000" }],
            }
          : m,
      ),
    });
    renderExpenses("/expenses/overview?month=2026-09");
    const month = await screen.findByRole("region", { name: "September" });
    const bar = within(month)
      .getByText("Food")
      .closest("div")!
      .querySelector<HTMLElement>("[style*='background-color']");
    expect(bar?.style.backgroundColor).toBe("rgb(var(--chart-1))");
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

  test("totals blur, axis labels blur and the hover text says hidden; bars stay", async () => {
    const base = year();
    server.use(
      http.get("/api/v1/expenses/summary", () =>
        HttpResponse.json(
          summary({
            booked: 4,
            categories: [{ category_id: "c-food", total: "-412.5000" }],
          }),
        ),
      ),
      http.get("/api/v1/expenses/year", () =>
        HttpResponse.json({
          ...base,
          months: base.months.map((m, i) =>
            i === 1
              ? {
                  ...m,
                  source: "live" as const,
                  spent: "100.0000",
                  income: "2950.0000",
                  categories: [{ category_id: "c-food", total: "-100.0000" }],
                }
              : m,
          ),
        }),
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

    const card = screen
      .getByRole("heading", { name: "Spending in 2026" })
      .closest("section")!;
    expect(within(card).getByText("€3,000.00")).toHaveAttribute("filter");
    const tips = [...card.querySelectorAll("rect > title")].map(
      (t) => t.textContent,
    );
    expect(tips).toContain("February: hidden\nIncome: hidden");
    expect(tips.join(" ")).not.toMatch(/€/);

    const table = screen.getByRole("table", { name: "2026 by category" });
    expect(within(table).getAllByText("€100.00")[0]).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });
});
