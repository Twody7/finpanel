import {
  abs,
  add,
  compare,
  fromScaled,
  percentOf,
  fromUnits,
  negate,
  ratio,
  sign,
  sum,
  toScaled,
  toUnits,
} from "./decimal";

test("decimal strings round-trip through exact minor units", () => {
  expect(toUnits("-42.1")).toBe(-421000n);
  expect(fromUnits(-421000n)).toBe("-42.1000");
  expect(fromUnits(5n)).toBe("0.0005");
  expect(fromUnits(-5n)).toBe("-0.0005");
});

test("arithmetic never goes through floating point", () => {
  expect(add("0.1", "0.2")).toBe("0.3000");
  expect(sum(["1.10", "2.20", "-0.30"])).toBe("3.0000");
  expect(negate("12.40")).toBe("-12.4000");
  expect(abs("-3")).toBe("3.0000");
  expect(sign("-0.0001")).toBe(-1);
  expect(sign("0.0000")).toBe(0);
  expect(compare("10", "9.9999")).toBe(1);
});

test("ratio is a dimensionless number for geometry", () => {
  expect(ratio("50", "200")).toBe(0.25);
  expect(ratio("1", "0")).toBe(0);
});

test("rejects things that are not decimals", () => {
  expect(() => toUnits("1e3")).toThrow();
  expect(() => toUnits("")).toThrow();
});

test("units keep ten decimals exactly, trailing zeros trimmed", () => {
  expect(toScaled("0.0000000001", 10)).toBe(1n);
  expect(toScaled("-1.5", 10)).toBe(-15_000_000_000n);
  expect(fromScaled(toScaled("12.0000000000", 10), 10)).toBe("12");
  expect(fromScaled(toScaled("0.1", 10) + toScaled("0.2", 10), 10)).toBe("0.3");
  expect(fromScaled(-64_000_000n, 10)).toBe("-0.0064");
});

test("a share in percent, exactly: no float on the way", () => {
  expect(percentOf("86786.00", "184650.00")).toBe("47.0002");
  expect(percentOf("1", "3")).toBe("33.3333");
  expect(percentOf("0.10", "0.30")).toBe("33.3333");
  expect(percentOf("5", "1000")).toBe("0.5000");
  expect(percentOf("1", "0")).toBe("0.0000");
});
