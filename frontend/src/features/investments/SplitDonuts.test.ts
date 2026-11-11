import { percentOf } from "@/shared/decimal";
import type { Line } from "./api";
import { lineFixture, overviewFixture } from "./fixtures";
import { SECTOR_ICON, type SectorKey, type SectorSlice } from "./sectors";
import {
  arcAngles,
  labelAt,
  pctLabel,
  sliceLabel,
} from "@/shared/charts/donutGeometry";
import { holdingSlices, kindSlices, sectorSlices } from "./SplitDonuts";
import { KIND_ICON } from "./units";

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

const coin = (
  symbol: string,
  value: string,
  coingecko_id: string | null,
  extra: Partial<Line> = {},
) =>
  held(symbol, value, {
    instrument: {
      ...lineFixture().instrument,
      id: `i-${symbol}`,
      kind: "crypto",
      symbol,
      name: `${symbol} Example`,
      coingecko_id,
    },
    ...extra,
  });

const SLOT_FILLS = [
  "fill-chart-6",
  "fill-chart-2",
  "fill-chart-3",
  "fill-chart-1",
  "fill-chart-4",
  "fill-chart-5",
];

test("each holding gets a slice, largest first, ties by name, coloured by slot", () => {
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
  // Colours by slot, in the validated order: amber, cyan, green.
  expect(slices.map((s) => s.fill)).toEqual(SLOT_FILLS.slice(0, 3));
  // Navy on the light fills; the surface colour on blue and indigo.
  expect(slices.map((s) => s.ink)).toEqual([
    "fill-brand-navy",
    "fill-brand-navy",
    "fill-brand-navy",
  ]);
});

test("Bitcoin and Ether by their CoinGecko id, every other coin as Altcoins", () => {
  const slices = holdingSlices(
    overviewOf(
      [
        coin("XBT", "300.00", "bitcoin"),
        coin("ETH", "200.00", "ethereum"),
        coin("SOL", "60.00", "solana"),
        coin("ADA", "40.00", "cardano"),
        // A wrapped coin is an altcoin, whatever it wraps.
        coin("WBTC", "30.00", "wrapped-bitcoin"),
        // A coin with no id is still a coin.
        coin("ODD", "10.00", null),
        // An exchange-traded product whose ticker is BTC is not Bitcoin.
        held("BTC", "360.00"),
      ],
      "1000.00",
    ),
  );
  expect(slices.map((s) => [s.key, s.value])).toEqual([
    ["i-BTC", "360.00"],
    ["bitcoin", "300.00"],
    ["ethereum", "200.00"],
    ["altcoins", "140.0000"],
  ]);
  const altcoins = slices[3]!;
  expect(altcoins.group).toBe("altcoins");
  expect(altcoins.count).toBe(4);
  expect(altcoins.symbols).toEqual(["SOL", "ADA", "WBTC", "ODD"]);
  expect(altcoins.instrument).toBeUndefined();
  expect(slices[1]!.instrument?.symbol).toBe("XBT");
  expect(slices.map((s) => s.fill)).toEqual(SLOT_FILLS.slice(0, 4));
});

test("one coin held in two listings is one slice, with the larger listing's logo", () => {
  const slices = holdingSlices(
    overviewOf(
      [
        coin("BTC", "100.00", "bitcoin"),
        coin("XBT", "250.00", "bitcoin", {
          instrument: {
            ...lineFixture().instrument,
            id: "i-XBT",
            kind: "crypto",
            symbol: "XBT",
            name: "Bitcoin",
            coingecko_id: "bitcoin",
          },
        }),
        held("GIX", "50.00"),
      ],
      "400.00",
    ),
  );
  expect(slices.map((s) => [s.name, s.value])).toEqual([
    ["Bitcoin", "350.0000"],
    ["GIX Example", "50.00"],
  ]);
  expect(slices[0]!.instrument?.id).toBe("i-XBT");
});

test("exactly one altcoin is that coin, by its own name, not Altcoins (1)", () => {
  const slices = holdingSlices(
    overviewOf(
      [coin("XBT", "300.00", "bitcoin"), coin("SOL", "100.00", "solana")],
      "400.00",
    ),
  );
  expect(slices.map((s) => [s.key, s.name, s.group])).toEqual([
    ["bitcoin", "XBT Example", undefined],
    ["i-SOL", "SOL Example", undefined],
  ]);
  expect(slices[1]!.instrument?.symbol).toBe("SOL");
});

test("over seven slices: the coins stay, the largest others fill six, the rest is Other", () => {
  const funds = ["A", "B", "C", "D", "E", "F", "G"].map((s, i) =>
    held(s, `${(20 - i) * 10}.00`),
  );
  const slices = holdingSlices(
    overviewOf(
      [
        ...funds,
        coin("XBT", "10.00", "bitcoin"),
        coin("ETH", "5.00", "ethereum"),
        coin("SOL", "2.00", "solana"),
        coin("ADA", "1.00", "cardano"),
      ],
      "1328.00",
    ),
  );
  expect(slices).toHaveLength(7);
  // The three largest funds, then the coins, however small; Other is always last.
  expect(slices.map((s) => s.key)).toEqual([
    "i-A",
    "i-B",
    "i-C",
    "bitcoin",
    "ethereum",
    "altcoins",
    "other",
  ]);
  const other = slices[6]!;
  expect(other.group).toBe("other");
  expect(other.count).toBe(4);
  expect(other.value).toBe("620.0000");
  expect(other.symbols).toEqual(["D", "E", "F", "G"]);
  expect(other.fill).toBe("fill-chart-other");
  expect(slices.map((s) => s.fill).slice(0, 6)).toEqual(SLOT_FILLS);
  expect(slices.map((s) => s.ink)).toEqual([
    "fill-brand-navy",
    "fill-brand-navy",
    "fill-brand-navy",
    "fill-surface dark:fill-text",
    "fill-brand-navy",
    "fill-surface dark:fill-text",
    "fill-brand-navy",
  ]);
});

test("seven slices fit: no Other", () => {
  const lines = ["A", "B", "C", "D", "E", "F", "G"].map((s, i) =>
    held(s, `${(7 - i) * 10}.00`),
  );
  const slices = holdingSlices(overviewOf(lines, "280.00"));
  expect(slices).toHaveLength(7);
  expect(slices.some((s) => s.group === "other")).toBe(false);
});

test("eight slices: six named and an Other of two, never an Other of one", () => {
  const lines = ["A", "B", "C", "D", "E", "F", "G", "H"].map((s, i) =>
    held(s, `${(8 - i) * 10}.00`),
  );
  const slices = holdingSlices(overviewOf(lines, "360.00"));
  expect(slices).toHaveLength(7);
  expect(slices[6]!.count).toBe(2);
  expect(slices[6]!.value).toBe("30.0000");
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

test("slice labels show from 9%, and only there", () => {
  expect(sliceLabel("8.9999", "en-GB")).toBe(null);
  expect(sliceLabel("9.0000", "en-GB")).toBe("9%");
  expect(sliceLabel("47.0002", "en-GB")).toBe("47%");
});

test("a label sits on its arc's middle, halfway through the ring", () => {
  const diagonal = labelAt(0, 90);
  expect(diagonal.x).toBeCloseTo(50 + 38 * Math.SQRT1_2, 5);
  expect(diagonal.y).toBeCloseTo(50 - 38 * Math.SQRT1_2, 5);
  const bottom = labelAt(90, 270);
  expect(bottom.x).toBeCloseTo(50, 5);
  expect(bottom.y).toBeCloseTo(88, 5);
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
  expect(slices.map((s) => [s.key, s.fill, s.ink])).toEqual([
    ["etf", "fill-chart-1", "fill-surface dark:fill-text"],
    ["stock", "fill-chart-3", "fill-brand-navy"],
    ["crypto", "fill-chart-6", "fill-brand-navy"],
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

describe("By sector (charts UX spec §2)", () => {
  const slice = (sector: SectorKey, value: string, ids: string[] = []) => ({
    sector,
    value,
    pct: percentOf(value, "1000.00"),
    instrument_ids: ids,
  });
  const withSectors = (by_sector: SectorSlice[]) =>
    overviewFixture({ worth: "1000.00", by_sector });

  test("named sectors largest first, ties by name, coloured by rank, each with its icon on its tint", () => {
    const slices = sectorSlices(
      withSectors([
        slice("energy", "200.00"),
        slice("technology", "500.00"),
        slice("crypto", "200.00"),
        slice("utilities", "100.00"),
      ]),
    );
    expect(slices.map((s) => [s.key, s.fill, s.tint])).toEqual([
      ["technology", "fill-chart-6", "bg-chart-6/20"],
      ["crypto", "fill-chart-2", "bg-chart-2/20"],
      ["energy", "fill-chart-3", "bg-chart-3/20"],
      ["utilities", "fill-chart-1", "bg-chart-1/20"],
    ]);
    expect(slices[0]!.icon).toBe(SECTOR_ICON.technology);
    expect(slices[0]!.pct).toBe("50.0000");
  });

  test("ties follow the names given", () => {
    const names: Record<string, string> = { energy: "Z", crypto: "A" };
    const slices = sectorSlices(
      withSectors([slice("energy", "500.00"), slice("crypto", "500.00")]),
      (key) => names[key]!,
    );
    expect(slices.map((s) => s.key)).toEqual(["crypto", "energy"]);
  });

  test("over seven: six named and Other of the rest, neutral, always of two or more", () => {
    const keys: SectorKey[] = [
      "technology",
      "health_care",
      "financials",
      "consumer_discretionary",
      "consumer_staples",
      "communication_services",
      "industrials",
      "energy",
    ];
    const eight = keys.map((k, i) => slice(k, `${(10 - i) * 10}.00`));
    const slices = sectorSlices(withSectors(eight));
    expect(slices.map((s) => s.key)).toEqual([...keys.slice(0, 6), "other"]);
    const other = slices[6]!;
    expect(other).toMatchObject({
      group: "other",
      count: 2,
      value: "70.0000",
      pct: "7.0000",
      fill: "fill-chart-other",
      sectors: ["industrials", "energy"],
    });
    expect(other.tint).toBeUndefined();
    // Seven fit: one leftover sector is shown by name.
    expect(
      sectorSlices(withSectors(eight.slice(0, 7))).map((s) => s.key),
    ).toEqual(keys.slice(0, 7));
  });

  test("Unknown is always last, grey, naming its holdings; with it, five named at most", () => {
    const keys: SectorKey[] = [
      "technology",
      "health_care",
      "financials",
      "consumer_discretionary",
      "consumer_staples",
      "communication_services",
      "industrials",
    ];
    const slices = sectorSlices(
      withSectors([
        slice("unknown", "500.00", ["i-a", "i-b"]),
        ...keys.map((k, i) => slice(k, `${(10 - i) * 10}.00`)),
      ]),
    );
    expect(slices.map((s) => s.key)).toEqual([
      ...keys.slice(0, 5),
      "other",
      "unknown",
    ]);
    const unknown = slices[6]!;
    expect(unknown).toMatchObject({
      fill: "fill-border-strong",
      swatch: "bg-border-strong",
      ink: "fill-text",
      instrumentIds: ["i-a", "i-b"],
      icon: SECTOR_ICON.unknown,
    });
    expect(unknown.tint).toBeUndefined();
    expect(slices[5]!.count).toBe(2);
  });

  test("empty sectors are no slices; no sectors at all, none", () => {
    expect(
      sectorSlices(
        withSectors([slice("energy", "0.00"), slice("crypto", "10.00")]),
      ).map((s) => s.key),
    ).toEqual(["crypto"]);
    expect(sectorSlices(overviewFixture())).toEqual([]);
  });
});

test("kinds carry their icon on their tint", () => {
  const slices = kindSlices(overviewFixture());
  expect(slices.map((s) => [s.key, s.icon, s.tint])).toEqual([
    ["etf", KIND_ICON.etf, "bg-chart-1/20"],
    ["crypto", KIND_ICON.crypto, "bg-chart-6/20"],
  ]);
});
