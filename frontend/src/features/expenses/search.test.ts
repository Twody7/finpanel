import { isYear, validateExpensesSearch } from "./search";

test.each([
  [1999, false],
  [2000, true],
  [2026, true],
  [2100, true],
  [2101, false],
  ["2026", true],
  [2026.5, false],
  ["20261", false],
  ["", false],
  [null, false],
])("isYear(%j) is %s: the API's bounds, as a number or its digits", (v, ok) => {
  expect(isYear(v)).toBe(ok);
});

test("a year in the URL is kept as a number; one out of bounds drops out", () => {
  expect(validateExpensesSearch({ rule: "r1", year: "2026" })).toMatchObject({
    rule: "r1",
    year: 2026,
  });
  expect(validateExpensesSearch({ rule: "r1", year: 1999 }).year).toBe(
    undefined,
  );
});
