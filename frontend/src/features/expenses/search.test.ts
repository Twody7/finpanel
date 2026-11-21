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

test("a uuid category is kept; anything else drops out", () => {
  const id = "0192f3a4-5b6c-7d8e-9f01-23456789abcd";
  expect(validateExpensesSearch({ category: id }).category).toBe(id);
  expect(validateExpensesSearch({ category: "food" }).category).toBe(undefined);
  expect(validateExpensesSearch({ category: 7 }).category).toBe(undefined);
  expect(validateExpensesSearch({}).category).toBe(undefined);
});
