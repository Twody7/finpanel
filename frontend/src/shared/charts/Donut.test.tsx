import { render, screen } from "@testing-library/react";
import { Donut, type DonutSlice } from "./Donut";

const slices: DonutSlice[] = [
  {
    key: "a",
    value: "60.00",
    pct: "60",
    fill: "fill-chart-1",
    swatch: "bg-chart-1",
    ink: "fill-surface",
  },
  {
    key: "b",
    value: "40.00",
    pct: "40",
    fill: "fill-chart-2",
    swatch: "bg-chart-2",
    ink: "fill-brand-navy",
  },
];

function renderDonut(figures: number) {
  render(
    <Donut
      slices={slices}
      locale="en-GB"
      nameOf={(s) => s.key}
      markOf={() => null}
      figures={(s) => Array.from({ length: figures }, () => s.pct)}
    />,
  );
  const legend = screen.getByRole("list");
  return { legend, plot: legend.parentElement! };
}

test("with one figure a row, the legend goes beside the donut from 22rem of the card", () => {
  const { legend, plot } = renderDonut(1);
  expect(plot).toHaveClass("[@container_split_(min-width:22rem)]:flex-row");
  expect(legend).toHaveClass("[@container_split_(min-width:22rem)]:w-fit");
  expect(legend.className).not.toMatch(/30rem/);
});

test("with two figures a row, the legend needs 30rem of the card to go beside", () => {
  const { legend, plot } = renderDonut(2);
  expect(plot).toHaveClass("[@container_split_(min-width:30rem)]:flex-row");
  expect(legend).toHaveClass("[@container_split_(min-width:30rem)]:w-fit");
  expect(plot.className).not.toMatch(/22rem/);
  expect(legend.className).not.toMatch(/22rem\)\]/);
});
