import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setHideAmounts } from "@/shared/privacy";
import { TestProviders } from "@/test/providers";
import type { UtilityOut } from "./api";
import { utilityFixture, yearMonths } from "./fixtures";
import { UsedChart } from "./UsedChart";

// Invented readings.
const THIS_YEAR = utilityFixture({
  months: yearMonths(2026, {
    "01": { consumption: "412.0000" },
    "02": { consumption: "1412.5000" },
    "03": { consumption: "312.0000" },
    "04": { consumption: "0.0000" },
  }),
});
const LAST_YEAR = utilityFixture({
  months: yearMonths(2025, {
    "01": { consumption: "390.0000" },
    "03": { consumption: "288.0000" },
    "06": { consumption: "120.0000" },
  }),
});

function show(
  opts: {
    utility?: UtilityOut;
    previousYear?: UtilityOut;
    month?: string;
    aligned?: boolean;
  } = {},
) {
  const { container } = render(
    <TestProviders>
      <UsedChart
        utility={opts.utility ?? THIS_YEAR}
        previousYear={"previousYear" in opts ? opts.previousYear : LAST_YEAR}
        year={2026}
        month={opts.month ?? "2026-03"}
        currentMonth="2026-10"
        aligned={opts.aligned ?? false}
      />
    </TestProviders>,
  );
  return { container, user: userEvent.setup() };
}

afterEach(() => setHideAmounts(false));

const bar = (c: HTMLElement, m: string) =>
  c.querySelector(`[data-bar="${m}"]`) as SVGElement | null;
const tick = (c: HTMLElement, m: string) =>
  c.querySelector(`[data-tick="${m}"]`) as SVGElement | null;
const slot = (c: HTMLElement, m: string) =>
  c.querySelector(`[data-slot="${m}"]`) as SVGElement;

test("one bar per month with a reading, a zero draws a stub, no reading draws nothing", () => {
  const { container } = show();
  expect(
    screen.getByRole("heading", { level: 2, name: "Used" }),
  ).toBeInTheDocument();
  expect(container.querySelectorAll("[data-bar]")).toHaveLength(4);
  for (const m of ["2026-01", "2026-02", "2026-03"])
    expect(bar(container, m)).toHaveAttribute("data-zero", "false");
  // Zero is a value: a 2px mark on the baseline.
  expect(bar(container, "2026-04")).toHaveAttribute("data-zero", "true");
  expect(bar(container, "2026-04")!.querySelector("rect")).toHaveAttribute(
    "height",
    "2",
  );
  expect(bar(container, "2026-05")).toBeNull();
  // Taller reading, taller bar, on one scale.
  const h = (m: string) =>
    Number(bar(container, m)!.querySelector("rect")!.getAttribute("height"));
  expect(h("2026-02")).toBeGreaterThan(h("2026-01"));
  expect(h("2026-01")).toBeGreaterThan(h("2026-03"));
  // The SVG is a picture only; the sr table carries the figures.
  expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
});

test("last year's value draws a tick, none when last year has no reading", () => {
  const { container } = show();
  expect(container.querySelectorAll("[data-tick]")).toHaveLength(3);
  expect(tick(container, "2026-01")).not.toBeNull();
  expect(tick(container, "2026-03")).not.toBeNull();
  // A month with only last year's reading: a tick over an empty slot.
  expect(tick(container, "2026-06")).not.toBeNull();
  expect(bar(container, "2026-06")).toBeNull();
  expect(tick(container, "2026-02")).toBeNull();
  expect(tick(container, "2026-01")).toHaveAttribute("height", "2");
  expect(tick(container, "2026-01")).toHaveClass("fill-text-muted");
});

test('legend "2026" and "2025" only when last year has readings', () => {
  show();
  const legend = screen.getByTestId("used-legend");
  expect(legend).toHaveTextContent("2026");
  expect(legend).toHaveTextContent("2025");
});

test("no legend when last year has no readings", () => {
  const { container } = show({
    previousYear: utilityFixture({ months: yearMonths(2025) }),
  });
  expect(screen.queryByTestId("used-legend")).toBeNull();
  expect(container.querySelectorAll("[data-tick]")).toHaveLength(0);
});

test("the wide tier puts the legend in the right-hand column", () => {
  show({ aligned: true });
  expect(screen.getByTestId("used-legend")).toHaveAttribute(
    "data-place",
    "column",
  );
});

test("tooltip names both years with the unit and no money", async () => {
  const { container, user } = show();
  await user.hover(slot(container, "2026-03"));
  const tip = screen.getByTestId("used-tip");
  expect(tip).toHaveTextContent("March");
  expect(tip).toHaveTextContent("2026312 kWh");
  expect(tip).toHaveTextContent("2025288 kWh");
  expect(tip).not.toHaveTextContent("€");
  // A year without a reading reads "—".
  await user.hover(slot(container, "2026-02"));
  expect(screen.getByTestId("used-tip")).toHaveTextContent("2025—");
  await user.unhover(slot(container, "2026-02"));
  expect(screen.queryByTestId("used-tip")).toBeNull();
});

test("Hide amounts changes nothing in the chart", async () => {
  setHideAmounts(true);
  const { container, user } = show();
  await user.hover(slot(container, "2026-03"));
  expect(screen.getByTestId("used-tip")).toHaveTextContent("312 kWh");
  expect(container.querySelectorAll("[class*='blur-']")).toHaveLength(0);
});

test("the summary's month is tinted", () => {
  const { container } = show({ month: "2026-02" });
  expect(slot(container, "2026-02")).toHaveClass("fill-surface-subtle");
  expect(slot(container, "2026-03")).not.toHaveClass("fill-surface-subtle");
});

test("clicking a bar does not change the month", async () => {
  const { container, user } = show();
  // Nothing in the chart is a control: the switcher and the table pick the month.
  expect(screen.queryByRole("button")).toBeNull();
  await user.click(slot(container, "2026-01"));
  expect(slot(container, "2026-03")).toHaveClass("fill-surface-subtle");
  expect(slot(container, "2026-01")).not.toHaveClass("fill-surface-subtle");
  // A tap shows the month's figures instead.
  expect(screen.getByTestId("used-tip")).toHaveTextContent("January");
});

test('sr-only table "Used each month, 2026 and 2025"', () => {
  show();
  const table = screen.getByRole("table", {
    name: "Used each month, 2026 and 2025",
  });
  const head = within(table).getAllByRole("columnheader");
  expect(head.map((h) => h.textContent)).toEqual(["Month", "2026", "2025"]);
  const march = within(table).getByRole("rowheader", {
    name: "March",
  }).parentElement!;
  expect(march).toHaveTextContent("March312 kWh288 kWh");
  const may = within(table).getByRole("rowheader", {
    name: "May",
  }).parentElement!;
  expect(may).toHaveTextContent("May——");
});

test('empty years show "Readings you type show here"', () => {
  const { container } = show({
    utility: utilityFixture({ months: yearMonths(2026) }),
    previousYear: undefined,
  });
  expect(screen.getByText("Readings you type show here")).toBeInTheDocument();
  expect(container.querySelector("svg")).toBeNull();
  expect(screen.queryByTestId("used-legend")).toBeNull();
});
