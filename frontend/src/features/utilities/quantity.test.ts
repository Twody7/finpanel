import {
  formatQuantity,
  formatQuantityAt,
  parseQuantity,
  readingDecimals,
  sameQuantity,
} from "./quantity";

test("parses comma decimals", () => {
  expect(parseQuantity("12,5", ",")).toEqual({ ok: true, value: "12.5" });
  expect(parseQuantity("12.5", ".")).toEqual({ ok: true, value: "12.5" });
  // The other mark alone, not three digits after it, is a decimal typed the other way.
  expect(parseQuantity("12.5", ",")).toEqual({ ok: true, value: "12.5" });
  expect(parseQuantity(" 0,25 ", ",")).toEqual({ ok: true, value: "0.25" });
  expect(parseQuantity(",5", ",")).toEqual({ ok: true, value: "0.5" });
  expect(parseQuantity("0", ",")).toEqual({ ok: true, value: "0" });
  expect(parseQuantity("007", ".")).toEqual({ ok: true, value: "7" });
  expect(parseQuantity("312.0", ".")).toEqual({ ok: true, value: "312" });
});

test("accepts grouping", () => {
  expect(parseQuantity("1.412,5", ",")).toEqual({ ok: true, value: "1412.5" });
  expect(parseQuantity("1,412.5", ".")).toEqual({ ok: true, value: "1412.5" });
  expect(parseQuantity("1,412", ".")).toEqual({ ok: true, value: "1412" });
  expect(parseQuantity("1.412", ",")).toEqual({ ok: true, value: "1412" });
  expect(parseQuantity("1.234.567", ",")).toEqual({
    ok: true,
    value: "1234567",
  });
  expect(parseQuantity("1 412,5", ",")).toEqual({ ok: true, value: "1412.5" });
  expect(parseQuantity("1 412,5", ",")).toEqual({
    ok: true,
    value: "1412.5",
  });
  // A group that isn't three digits is no grouping.
  expect(parseQuantity("1.41,5", ",")).toEqual({ ok: false, error: "number" });
});

test("refuses five decimals", () => {
  expect(parseQuantity("0,12345", ",")).toEqual({
    ok: false,
    error: "decimals",
  });
  expect(parseQuantity("0.1234", ".")).toEqual({ ok: true, value: "0.1234" });
});

test("refuses negatives and words", () => {
  for (const text of ["-1", "−1", "-0,5", "abc", "12 kWh", "1,2,3", "1e3"])
    expect(parseQuantity(text, ",")).toEqual({ ok: false, error: "number" });
});

test("empty clears", () => {
  expect(parseQuantity("", ",")).toEqual({ ok: true, value: null });
  expect(parseQuantity("   ", ".")).toEqual({ ok: true, value: null });
});

test("formats with grouping and no trailing zeros", () => {
  expect(formatQuantity("1412.5000", "en-GB")).toBe("1,412.5");
  expect(formatQuantity("1412.5000", "pt-PT")).toBe("1412,5");
  expect(formatQuantity("21412.5000", "pt-PT")).toBe("21 412,5");
  expect(formatQuantity("312.0000", "en-GB")).toBe("312");
  expect(formatQuantity("0.0000", "en-GB")).toBe("0");
  expect(formatQuantity("0.1234", "en-GB")).toBe("0.1234");
});

test("a formatted value parses back to itself", () => {
  for (const [v, locale, sep] of [
    ["1412.5000", "en-GB", "."],
    ["21412.5", "pt-PT", ","],
    ["0.0001", "de-DE", ","],
  ] as const) {
    const parsed = parseQuantity(formatQuantity(v, locale), sep);
    expect(parsed.ok && sameQuantity(parsed.value, v)).toBe(true);
  }
});

test("sameQuantity compares decimals as written, not as floats", () => {
  expect(sameQuantity("312", "312.0000")).toBe(true);
  expect(sameQuantity(null, null)).toBe(true);
  expect(sameQuantity("0", null)).toBe(false);
  expect(sameQuantity("0.1", "0.1000")).toBe(true);
  expect(sameQuantity("0.1", "0.1001")).toBe(false);
});

test("readingDecimals: the most decimals a reading carries, trailing zeros not counted", () => {
  expect(readingDecimals([])).toBe(0);
  expect(readingDecimals([null, "312.0000", "288"])).toBe(0);
  expect(readingDecimals(["240.5000", null, "251.25"])).toBe(2);
  expect(readingDecimals(["0.0001"])).toBe(4);
  expect(readingDecimals(["1.123456"])).toBe(4);
});

test("formatQuantityAt rounds to the given decimals and keeps them", () => {
  expect(formatQuantityAt("245.9909", "en-GB", 1)).toBe("246.0");
  expect(formatQuantityAt("245.9909", "en-GB", 0)).toBe("246");
  expect(formatQuantityAt("2705.9", "en-GB", 1)).toBe("2,705.9");
  expect(formatQuantityAt("256.325", "en-GB", 2)).toBe("256.33");
  expect(formatQuantityAt("1412.5", "pt-PT", 1)).toBe("1412,5");
});
