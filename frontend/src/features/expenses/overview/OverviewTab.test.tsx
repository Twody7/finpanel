import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { summary, year } from "../fixtures";
import { renderExpenses } from "../testing";

test("shows the month's bars, a hatched uncategorised bar and the year table with imported months marked", async () => {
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
  expect(within(month).getByText("Uncategorised (3)")).toBeInTheDocument();
  const table = screen.getByRole("table", { name: "2026 by category" });
  expect(
    within(table).getByRole("columnheader", { name: /Jan.*Imported/ }),
  ).toBeInTheDocument();
});
