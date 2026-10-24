import { act, renderHook } from "@testing-library/react";
import type { Line } from "./api";
import { lineFixture } from "./fixtures";
import {
  DEFAULT_ORDER,
  firstDirection,
  orderLines,
  ORDER_KEY,
  ORDER_OPTIONS,
  useHoldingOrder,
  type HoldingOrder,
} from "./holdingOrder";

/** An invented priced line: `units` at `base` each (the price in the base currency). */
const held = (
  name: string,
  units: string,
  base: string,
  value: string,
  extra: Partial<Line> = {},
) =>
  lineFixture({
    instrument: { ...lineFixture().instrument, id: `i-${name}`, name },
    units,
    price: {
      ...lineFixture().price!,
      // A dollar listing: its own figure is not what it is ordered by.
      amount: "999.0000000000",
      currency: "USD",
      base_amount: base,
    },
    value,
    ...extra,
  });

const lines = [
  held("Bravo", "10", "5", "50.00"),
  held("alpha", "2", "100", "200.00"),
  held("Charlie", "1", "30", "30.00"),
  // The tail: never priced, sold out, and only units still to come.
  held("Zulu waiting", "3", "0", "0", { price: null, value: null }),
  held("Echo sold", "0", "40", "0.00", { sold_out: true }),
  held("Delta later", "0", "0", "0", {
    price: null,
    value: null,
    upcoming: { units: "1.0000000000", day: "2026-10-25" },
  }),
];

const names = (order: HoldingOrder) =>
  orderLines(lines, order, "en").map((l) => l.instrument.name);

const TAIL = ["Delta later", "Zulu waiting", "Echo sold"];

test("the default is value, largest first", () => {
  expect(DEFAULT_ORDER).toEqual({ key: "value", dir: "desc" });
  expect(names(DEFAULT_ORDER)).toEqual(["alpha", "Bravo", "Charlie", ...TAIL]);
});

test("each key orders both ways, and the tail stays last in both", () => {
  expect(names({ key: "value", dir: "asc" })).toEqual([
    "Charlie",
    "Bravo",
    "alpha",
    ...TAIL,
  ]);
  // Names ignore case.
  expect(names({ key: "name", dir: "asc" })).toEqual([
    "alpha",
    "Bravo",
    "Charlie",
    ...TAIL,
  ]);
  expect(names({ key: "name", dir: "desc" })).toEqual([
    "Charlie",
    "Bravo",
    "alpha",
    ...TAIL,
  ]);
  expect(names({ key: "units", dir: "desc" })).toEqual([
    "Bravo",
    "alpha",
    "Charlie",
    ...TAIL,
  ]);
  expect(names({ key: "units", dir: "asc" })).toEqual([
    "Charlie",
    "alpha",
    "Bravo",
    ...TAIL,
  ]);
  // By the price in the household's currency, never the listing's own figure.
  expect(names({ key: "price", dir: "desc" })).toEqual([
    "alpha",
    "Charlie",
    "Bravo",
    ...TAIL,
  ]);
  expect(names({ key: "price", dir: "asc" })).toEqual([
    "Bravo",
    "Charlie",
    "alpha",
    ...TAIL,
  ]);
});

test("ties go by name, A to Z, whatever the direction", () => {
  const tied = [
    held("Two", "1", "10", "10.00"),
    held("One", "1", "10", "10.00"),
  ];
  for (const dir of ["asc", "desc"] as const) {
    expect(
      orderLines(tied, { key: "value", dir }, "en").map(
        (l) => l.instrument.name,
      ),
    ).toEqual(["One", "Two"]);
  }
});

test("names compare their numbers as numbers", () => {
  const funds = [
    held("Fund 10", "1", "1", "1.00"),
    held("Fund 9", "1", "1", "1.00"),
  ];
  expect(
    orderLines(funds, { key: "name", dir: "asc" }, "en").map(
      (l) => l.instrument.name,
    ),
  ).toEqual(["Fund 9", "Fund 10"]);
});

test("eight options, in the order the select lists them", () => {
  expect(ORDER_OPTIONS).toEqual([
    "value-desc",
    "value-asc",
    "name-asc",
    "name-desc",
    "units-desc",
    "units-asc",
    "price-desc",
    "price-asc",
  ]);
  expect(firstDirection("name")).toBe("asc");
  expect(firstDirection("units")).toBe("desc");
  expect(firstDirection("price")).toBe("desc");
  expect(firstDirection("value")).toBe("desc");
});

describe("useHoldingOrder", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  test("remembers the choice per browser", () => {
    const { result, unmount } = renderHook(() => useHoldingOrder());
    expect(result.current[0]).toEqual(DEFAULT_ORDER);
    act(() => result.current[1]({ key: "name", dir: "asc" }));
    expect(result.current[0]).toEqual({ key: "name", dir: "asc" });
    expect(localStorage.getItem(ORDER_KEY)).toBe("name-asc");
    unmount();
    expect(renderHook(() => useHoldingOrder()).result.current[0]).toEqual({
      key: "name",
      dir: "asc",
    });
  });

  test("an unknown stored value falls back to the default", () => {
    localStorage.setItem(ORDER_KEY, "colour-up");
    expect(renderHook(() => useHoldingOrder()).result.current[0]).toEqual(
      DEFAULT_ORDER,
    );
  });

  test("storage that throws still orders, until reload", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { result } = renderHook(() => useHoldingOrder());
    expect(result.current[0]).toEqual(DEFAULT_ORDER);
    act(() => result.current[1]({ key: "units", dir: "asc" }));
    expect(result.current[0]).toEqual({ key: "units", dir: "asc" });
  });
});
