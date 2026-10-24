import type { Line } from "./api";
import { lineFixture, overviewFixture } from "./fixtures";
import { arcAngles, holdingSlices, kindSlices, pctLabel } from "./SplitDonuts";

/** A priced line of an invented listing worth `value`. */
const held = (symbol: string, value: string, extra: Partial<Line> = {}) =>
  lineFixture({
    instrument: {
      ...lineFixture().instrument,
      id: `i-${symbol}`,
      symbol,
      name: `${symbol} Example`,
    },
    value,
    ...extra,
  });

const overviewOf = (lines: Line[], worth: string) =>
  overviewFixture({
    worth,
    groups: [{ kind: "etf", value: worth, lines }],
  });

test("up to five holdings each get a slice, largest first, ties by name", () => {
  const slices = holdingSlices(
    overviewOf(
      [held("BBB", "200.00"), held("AAA", "200.00"), held("CCC", "600.00")],
      "1000.00",
    ),
  );
  expect(slices.map((s) => s.name)).toEqual([
    "CCC Example",
    "AAA Example",
    "BBB Example",
  ]);
  expect(slices.map((s) => s.pct)).toEqual(["60.0000", "20.0000", "20.0000"]);
  // Colours by slot, in the validated order: amber, cyan, blue.
  expect(slices.map((s) => s.fill)).toEqual([
    "fill-chart-6",
    "fill-chart-2",
    "fill-chart-1",
  ]);
});

test("from six, the five largest and one Other holding the rest", () => {
  const lines = ["A", "B", "C", "D", "E", "F", "G", "H"].map((s, i) =>
    held(s, `${(8 - i) * 10}.00`),
  );
  const slices = holdingSlices(overviewOf(lines, "360.00"));
  expect(slices).toHaveLength(6);
  const other = slices[5]!;
  expect(other.count).toBe(3);
  expect(other.value).toBe("60.0000");
  expect(other.fill).toBe("fill-chart-other");
  expect(other.instrument).toBeUndefined();
});

test("an Other of exactly one holding keeps that holding's name and logo, and Other's colour", () => {
  const lines = ["A", "B", "C", "D", "E", "F"].map((s, i) =>
    held(s, `${(6 - i) * 10}.00`),
  );
  const other = holdingSlices(overviewOf(lines, "210.00"))[5]!;
  expect(other.name).toBe("F Example");
  expect(other.instrument?.symbol).toBe("F");
  expect(other.count).toBe(1);
  expect(other.fill).toBe("fill-chart-other");
});

test("never-priced, sold-out and empty lines are not slices", () => {
  const slices = holdingSlices(
    overviewOf(
      [
        held("A", "100.00"),
        held("B", "50.00"),
        held("NOP", "0.00", { value: null, price: null }),
        held("OUT", "0.0000", { sold_out: true }),
        held("ZERO", "0.0000"),
      ],
      "150.00",
    ),
  );
  expect(slices.map((s) => s.name)).toEqual(["A Example", "B Example"]);
});

test("kinds keep their fixed order and colours, whatever their size", () => {
  const slices = kindSlices(
    overviewFixture({
      worth: "1000.00",
      split: [
        { kind: "crypto", value: "700.00", pct: "70.00" },
        { kind: "stock", value: "200.00", pct: "20.00" },
        { kind: "etf", value: "100.00", pct: "10.00" },
        { kind: "fund", value: "0.00", pct: "0.00" },
      ],
    }),
  );
  expect(slices.map((s) => [s.key, s.fill])).toEqual([
    ["etf", "fill-chart-1"],
    ["stock", "fill-chart-3"],
    ["crypto", "fill-chart-6"],
  ]);
});

test("a share under half a percent is small (<1%); the rest round to whole percents", () => {
  expect(pctLabel("0.4999", "en-GB")).toBe(null);
  expect(pctLabel("0.5000", "en-GB")).toBe("1%");
  expect(pctLabel("47.0002", "en-GB")).toBe("47%");
});

test("a tiny slice is drawn at least 1.2 degrees, and the circle still closes", () => {
  const angles = arcAngles(["999.00", "0.01"]);
  expect(angles[1]!.end - angles[1]!.start).toBeCloseTo(1.2, 5);
  expect(angles[0]!.start).toBe(0);
  expect(angles[1]!.end).toBeCloseTo(360, 5);
});
