import { fireEvent, render, screen, within } from "@testing-library/react";
import { TestProviders } from "@/test/providers";
import { historyFixture } from "./fixtures";
import { HistoryChart } from "./HistoryChart";
import type { HistoryPoint } from "./api";

afterEach(() => localStorage.removeItem("finpanel.hideAmounts"));

function renderChart(points: HistoryPoint[] = historyFixture()) {
  return render(
    <HistoryChart points={points} currency="EUR" asOf="2026-11-10" />,
    { wrapper: TestProviders },
  );
}

test("every point is a row of the table read instead of the drawing", async () => {
  renderChart();
  const region = await screen.findByRole("region", { name: "History" });
  const table = within(region).getByRole("table", {
    name: "Net worth at each month end",
  });
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent),
  ).toEqual(["Month end", "Total", "Liquid", "State"]);
  const rows = within(table)
    .getAllByRole("row")
    .slice(1)
    .map((r) => [...r.querySelectorAll("th, td")].map((c) => c.textContent));
  expect(rows).toEqual([
    ["31 Aug 2026", "€401,000.00", "€90,000.00", "Closed"],
    ["30 Sept 2026", "€405,500.00", "€95,250.00", "Closed"],
    ["31 Oct 2026", "€410,245.67", "€99,115.93", "Not closed"],
    ["10 Nov 2026", "€412,345.67", "€98,765.43", "Today"],
  ]);
  // The drawing itself is hidden from assistive tech.
  expect(region.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
});

test("Total and Liquid are named in the legend", async () => {
  renderChart();
  const region = await screen.findByRole("region", { name: "History" });
  expect(within(region).getAllByText("Total").length).toBeGreaterThan(0);
  expect(within(region).getAllByText("Liquid").length).toBeGreaterThan(0);
});

test("the segment into today is dashed: today's figure is still moving", async () => {
  renderChart();
  const region = await screen.findByRole("region", { name: "History" });
  const dashed = region.querySelectorAll('[stroke-dasharray="4 3"]');
  // One per line, Total and Liquid.
  expect(dashed).toHaveLength(2);
});

test("a closed month end is a filled dot, the others hollow", async () => {
  renderChart();
  const region = await screen.findByRole("region", { name: "History" });
  const total = region.querySelectorAll('[data-series="total"] circle');
  expect([...total].map((c) => c.getAttribute("data-closed"))).toEqual([
    "true",
    "true",
    "false",
    "false",
  ]);
});

test("hovering a slot shows its day, state and both figures", async () => {
  renderChart();
  const region = await screen.findByRole("region", { name: "History" });
  const plot = region.querySelector('[data-testid="history-plot"]')!;
  // The fallback width is 720px: four slots of 180px; 400px is the third.
  fireEvent.pointerMove(plot, {
    clientX: 400,
    clientY: 50,
    pointerType: "mouse",
  });
  const tip = await screen.findByTestId("history-tip");
  expect(tip).toHaveTextContent("31 Oct 2026 · Not closed");
  expect(tip).toHaveTextContent("Total€410,245.67");
  expect(tip).toHaveTextContent("Liquid€99,115.93");
  fireEvent.pointerMove(plot, {
    clientX: 700,
    clientY: 50,
    pointerType: "mouse",
  });
  expect(screen.getByTestId("history-tip")).toHaveTextContent(/^Today/);
  fireEvent.pointerLeave(plot, { pointerType: "mouse" });
  expect(screen.queryByTestId("history-tip")).not.toBeInTheDocument();
});

test("under Hide amounts the tooltip hides its figures", async () => {
  localStorage.setItem("finpanel.hideAmounts", "true");
  renderChart();
  const region = await screen.findByRole("region", { name: "History" });
  const plot = region.querySelector('[data-testid="history-plot"]')!;
  fireEvent.pointerMove(plot, {
    clientX: 10,
    clientY: 50,
    pointerType: "mouse",
  });
  const tip = await screen.findByTestId("history-tip");
  expect(tip).not.toHaveTextContent("€");
  expect(tip).toHaveTextContent("Totalhidden");
});

test("with today alone there is no plot, only when the first point comes", async () => {
  renderChart([historyFixture().at(-1)!]);
  const region = await screen.findByRole("region", { name: "History" });
  expect(within(region).getByText("First point on 30 Nov")).toBeInTheDocument();
  expect(region.querySelector("svg")).toBeNull();
  expect(within(region).queryByText("Liquid")).not.toBeInTheDocument();
});

/** The y axis's labels, top to bottom. */
const axisLabels = (region: HTMLElement) =>
  [...region.querySelectorAll(".w-14 > span")].map((s) => s.textContent);

test("the axis says k for thousands and M for millions, never the locale's words", async () => {
  renderChart();
  const region = await screen.findByRole("region", { name: "History" });
  const labels = axisLabels(region);
  expect(labels.length).toBeGreaterThan(1);
  for (const label of labels) expect(label).toMatch(/^€(0|\d+(\.\d+)?k)$/);
});

test("a long currency's label overflows to the left rather than being cut", async () => {
  render(
    <HistoryChart
      points={historyFixture().map((p) => ({
        ...p,
        total: `-${p.total}`,
        liquid: `-${p.liquid}`,
      }))}
      currency="CHF"
      asOf="2026-11-10"
    />,
    { wrapper: TestProviders },
  );
  const region = await screen.findByRole("region", { name: "History" });
  const labels = [...region.querySelectorAll(".w-14 > span")];
  expect(labels.map((s) => s.textContent)).toContain("−CHF\u00a0400k");
  for (const label of labels) {
    // Right-aligned on one line, out of the flow: a wide label runs into the card's padding.
    expect(label).toHaveClass("absolute", "right-0", "whitespace-nowrap");
    expect(label.parentElement).not.toHaveClass("overflow-hidden");
    expect(label.parentElement).not.toHaveClass("truncate");
  }
});

test("Total is the blue lead line over its area, Liquid teal, painted area, Liquid, Total", async () => {
  renderChart();
  const region = await screen.findByRole("region", { name: "History" });
  const svg = region.querySelector("svg")!;
  const area = svg.querySelector('[data-testid="history-area"]')!;
  expect(area).toHaveClass("fill-chart-1/10", "dark:fill-chart-1/15");
  const liquid = svg.querySelector('[data-series="liquid"]')!;
  const total = svg.querySelector('[data-series="total"]')!;
  expect(liquid).toHaveClass("stroke-chart-4");
  expect(total).toHaveClass("stroke-chart-1");
  // Paint order: the area under everything, Total over Liquid.
  expect(
    area.compareDocumentPosition(liquid) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    liquid.compareDocumentPosition(total) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // The lead figure's line is the heavier one.
  expect(total.querySelector("path")).toHaveAttribute("stroke-width", "2.5");
  expect(liquid.querySelector("path")).toHaveAttribute("stroke-width", "2");
  // Closed dots take their series' fill; open ones are hollow.
  expect(total.querySelector('circle[data-closed="true"]')).toHaveClass(
    "fill-chart-1",
  );
  expect(liquid.querySelector('circle[data-closed="true"]')).toHaveClass(
    "fill-chart-4",
  );
  expect(total.querySelector('circle[data-closed="false"]')).toHaveClass(
    "fill-surface",
  );
});

test("the legend's swatches carry the lines' colours, its text stays muted", async () => {
  renderChart();
  const region = await screen.findByRole("region", { name: "History" });
  // No tooltip yet: these are the legend's.
  const swatches = [...region.querySelectorAll("span.h-0\\.5")];
  expect(swatches[0]!.closest(".text-text-muted")).not.toBeNull();
  expect(swatches.map((s) => s.className.match(/bg-chart-\d/)?.[0])).toEqual([
    "bg-chart-1",
    "bg-chart-4",
  ]);
});

test("the area under Total closes to the zero line, below zero too", async () => {
  const points = historyFixture().map((p) => ({
    ...p,
    total: `-${p.total}`,
  }));
  renderChart(points);
  const region = await screen.findByRole("region", { name: "History" });
  const d = region
    .querySelector('[data-testid="history-area"]')!
    .getAttribute("d")!;
  const at = [...d.matchAll(/[ML]([\d.-]+),([\d.-]+)/g)].map((m) => [
    Number(m[1]),
    Number(m[2]),
  ]);
  const [first, zeroEnd, zeroStart] = [at[0]!, at.at(-2)!, at.at(-1)!];
  // Back along the zero line to where it started, then closed.
  expect(zeroEnd[1]).toBe(zeroStart[1]);
  expect(zeroStart[0]).toBe(first[0]);
  expect(d.trim().endsWith("Z")).toBe(true);
  // Every Total is below zero, so the zero line is above every point of the line.
  for (const [, y] of at.slice(0, -2)) expect(y).toBeGreaterThan(zeroEnd[1]!);
});

test("the area is under the hover line, so the fill never tints it", async () => {
  renderChart();
  const region = await screen.findByRole("region", { name: "History" });
  const plot = region.querySelector('[data-testid="history-plot"]')!;
  fireEvent.pointerMove(plot, {
    clientX: 400,
    clientY: 50,
    pointerType: "mouse",
  });
  await screen.findByTestId("history-tip");
  const area = region.querySelector('[data-testid="history-area"]')!;
  const cursor = region.querySelector('[data-testid="history-cursor"]')!;
  expect(
    area.compareDocumentPosition(cursor) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

test("the tooltip's swatches carry the lines' colours, Total first", async () => {
  renderChart();
  const region = await screen.findByRole("region", { name: "History" });
  const plot = region.querySelector('[data-testid="history-plot"]')!;
  fireEvent.pointerMove(plot, {
    clientX: 400,
    clientY: 50,
    pointerType: "mouse",
  });
  const tip = await screen.findByTestId("history-tip");
  const swatches = [...tip.querySelectorAll("span.h-0\\.5")];
  expect(swatches.map((s) => s.className.match(/bg-chart-\d/)?.[0])).toEqual([
    "bg-chart-1",
    "bg-chart-4",
  ]);
  expect(swatches[0]!.closest("dt")).toHaveClass("text-text-muted");
});

test("with every Total above zero, the area closes down to the zero line", async () => {
  renderChart();
  const region = await screen.findByRole("region", { name: "History" });
  const d = region
    .querySelector('[data-testid="history-area"]')!
    .getAttribute("d")!;
  const at = [...d.matchAll(/[ML]([\d.-]+),([\d.-]+)/g)].map((m) => [
    Number(m[1]),
    Number(m[2]),
  ]);
  // One point per month end and today, then back along the zero line.
  expect(at).toHaveLength(historyFixture().length + 2);
  const [first, zeroEnd, zeroStart] = [at[0]!, at.at(-2)!, at.at(-1)!];
  expect(zeroEnd[1]).toBe(zeroStart[1]);
  expect(zeroStart[0]).toBe(first[0]);
  expect(d.trim().endsWith("Z")).toBe(true);
  // The zero line is below every point of the line (a larger y).
  for (const [, y] of at.slice(0, -2)) expect(y).toBeLessThan(zeroEnd[1]!);
});
