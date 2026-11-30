import { render, screen, within } from "@testing-library/react";
import { TestProviders } from "@/test/providers";
import { TrackerChart } from "./TrackerChart";
import { figures, monthSlots } from "./fixtures";
import type { TrackerFigures } from "./api";

function renderChart(
  f: TrackerFigures,
  o: { currentMonth?: string; name?: string } = {},
) {
  const { container } = render(
    <TestProviders>
      <TrackerChart
        figures={f}
        name={o.name ?? "Pottery stall"}
        currency="EUR"
        currentMonth={o.currentMonth ?? "2026-11"}
      />
    </TestProviders>,
  );
  return container;
}

const slots = (c: HTMLElement) => c.querySelectorAll("[data-slot]");
const svgOf = (c: HTMLElement) =>
  within(c.querySelector("svg") as unknown as HTMLElement);

test("a year draws its twelve months", () => {
  const c = renderChart(
    figures({ period: "2025", series: monthSlots("2025-01", 12) }),
  );
  expect(slots(c)).toHaveLength(12);
  expect(svgOf(c).getByText("Jan")).toBeInTheDocument();
  expect(screen.getByRole("table", { hidden: true })).toHaveAccessibleName(
    "Pottery stall, 2025, by month",
  );
});

test("all time over 24 months draws one slot per month, the year under the first and each January", () => {
  const c = renderChart(
    figures({ period: "all", series: monthSlots("2024-03", 24) }),
  );
  expect(slots(c)).toHaveLength(24);
  const svg = svgOf(c);
  // The first slot (Mar 2024) and January 2025 carry their year.
  expect(svg.getByText("2024")).toBeInTheDocument();
  expect(svg.getByText("2025")).toBeInTheDocument();
  expect(svg.queryByText("2026")).toBeInTheDocument();
});

test("a first slot's year that would run into the next January's is left out", () => {
  // Dec 2024 to Nov 2026: Dec's "2024" and Jan's "2025" sit one 30px slot apart.
  const c = renderChart(
    figures({ period: "all", series: monthSlots("2024-12", 24) }),
    { currentMonth: "2026-11" },
  );
  const svg = svgOf(c);
  expect(svg.queryByText("2024")).not.toBeInTheDocument();
  expect(svg.getByText("2025")).toBeInTheDocument();
  expect(svg.getByText("2026")).toBeInTheDocument();
  expect(svg.getByText("so far")).toBeInTheDocument();
});

test("the running month's 'so far' wins over a January's year beside it", () => {
  // The running month is February: January's year would run into its "so far".
  const c = renderChart(
    figures({ period: "all", series: monthSlots("2024-03", 24) }),
    { currentMonth: "2026-02" },
  );
  const svg = svgOf(c);
  expect(svg.getByText("so far")).toBeInTheDocument();
  expect(svg.queryByText("2026")).not.toBeInTheDocument();
  expect(svg.getByText("2024")).toBeInTheDocument();
  expect(svg.getByText("2025")).toBeInTheDocument();
});

test("over 24 months the server's yearly slots draw one per year", () => {
  const c = renderChart(
    figures({
      period: "all",
      granularity: "year",
      series: [
        { slot: "2023", money_in: "100.0000", money_out: "40.0000" },
        { slot: "2024", money_in: "200.0000", money_out: "60.0000" },
        { slot: "2025", money_in: "300.0000", money_out: "80.0000" },
      ],
    }),
  );
  expect(slots(c)).toHaveLength(3);
  expect(screen.getByRole("table", { hidden: true })).toHaveAccessibleName(
    "Pottery stall, All time, by year",
  );
});

test("money in and out pair up in each slot, in their own colours", () => {
  const c = renderChart(figures());
  const ins = c.querySelectorAll('[data-bar][data-side="in"]');
  const outs = c.querySelectorAll('[data-bar][data-side="out"]');
  expect(ins).toHaveLength(2);
  expect(outs).toHaveLength(2);
  expect(ins[0]!.querySelector("path")).toHaveClass("fill-chart-3");
  expect(outs[0]!.querySelector("path")).toHaveClass("fill-chart-1");
});

test("a one-sided tracker draws its one series", () => {
  const c = renderChart(
    figures({
      kind: "out",
      spent: "311.5400",
      money_in: undefined,
      money_out: undefined,
      result: undefined,
    }),
  );
  expect(c.querySelectorAll('[data-bar][data-side="in"]')).toHaveLength(0);
  expect(c.querySelectorAll('[data-bar][data-side="out"]')).toHaveLength(2);
  const table = screen.getByRole("table", { hidden: true });
  expect(
    within(table)
      .getAllByRole("columnheader", { hidden: true })
      .map((h) => h.textContent),
  ).toEqual(["Month", "Spent"]);
});

test("a negative month hangs below a zero line", () => {
  const c = renderChart(
    figures({
      kind: "out",
      series: [
        { slot: "2024-03", money_in: "0.0000", money_out: "120.0000" },
        { slot: "2024-04", money_in: "0.0000", money_out: "-30.0000" },
      ],
    }),
  );
  const zero = c.querySelector("[data-zero-line]");
  expect(zero).not.toBeNull();
  const zeroY = Number(zero!.getAttribute("y1"));
  const negative = c.querySelector('[data-bar="2024-04"]')!;
  expect(negative).toHaveAttribute("data-negative", "true");
  const top = Number(negative.getAttribute("data-top"));
  expect(top).toBeGreaterThanOrEqual(zeroY);
});

test("no zero line while every figure is above zero", () => {
  const c = renderChart(figures());
  expect(c.querySelector("[data-zero-line]")).toBeNull();
});

test("the running month's bars are faded and its label says so far", () => {
  const c = renderChart(
    figures({ period: "2025", series: monthSlots("2025-01", 12) }),
    { currentMonth: "2025-04" },
  );
  const running = c.querySelectorAll('[data-bar^="2025-04"]');
  expect(running.length).toBeGreaterThan(0);
  running.forEach((b) => expect(b).toHaveClass("opacity-60"));
  c.querySelectorAll('[data-bar^="2025-03"]').forEach((b) =>
    expect(b).not.toHaveClass("opacity-60"),
  );
  expect(svgOf(c).getByText("so far")).toBeInTheDocument();
});

test("a period with nothing to draw says so at the plot's height", () => {
  renderChart(
    figures({
      period: "2025",
      money_in: "0.0000",
      money_out: "0.0000",
      result: "0.0000",
      series: monthSlots("2025-01", 12).map((s) => ({
        ...s,
        money_in: "0.0000",
        money_out: "0.0000",
      })),
    }),
  );
  expect(screen.getByText("Nothing categorised in 2025")).toBeInTheDocument();
  expect(screen.queryByRole("table", { hidden: true })).not.toBeInTheDocument();
});
