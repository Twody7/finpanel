import { rowsThatFit } from "./railFit";

// A card's own header, padding and See all history: what it takes besides its rows.
const chrome = 126;
const row = 44.5;

test("the rows that fit beside the left column, as measured at 1800 and 2560px", () => {
  // 1800: a 1065px left column, the split's halves stacked (535) and the 24px gap.
  expect(
    rowsThatFit({ space: 1065 - 535 - 24, chrome, row, min: 4, max: 20 }),
  ).toBe(8);
  // 2560: the halves side by side (310).
  expect(
    rowsThatFit({ space: 1065 - 310 - 24, chrome, row, min: 4, max: 20 }),
  ).toBe(13);
});

test("never a half row: one pixel short of a row leaves it out", () => {
  const six = chrome + 6 * row;
  expect(rowsThatFit({ space: six, chrome, row, min: 4, max: 20 })).toBe(6);
  expect(rowsThatFit({ space: six - 1, chrome, row, min: 4, max: 20 })).toBe(5);
  // A rounding hair short still counts as fitting.
  expect(rowsThatFit({ space: six - 0.3, chrome, row, min: 4, max: 20 })).toBe(
    6,
  );
});

test("a left column shorter than the split and four rows: four, the rail the taller one", () => {
  expect(rowsThatFit({ space: 90, chrome, row, min: 4, max: 20 })).toBe(4);
  expect(rowsThatFit({ space: -200, chrome, row, min: 4, max: 20 })).toBe(4);
});

test("never more than were fetched, nor more than there are", () => {
  expect(rowsThatFit({ space: 3000, chrome, row, min: 4, max: 20 })).toBe(20);
  expect(rowsThatFit({ space: 3000, chrome, row, min: 4, max: 6 })).toBe(6);
  expect(rowsThatFit({ space: 3000, chrome, row, min: 4, max: 2 })).toBe(2);
  expect(rowsThatFit({ space: 90, chrome, row, min: 4, max: 2 })).toBe(2);
});

test("nothing measured yet (no rail beside, or no layout): the minimum", () => {
  expect(rowsThatFit({ space: undefined, chrome, row, min: 4, max: 20 })).toBe(
    4,
  );
  expect(rowsThatFit({ space: 800, chrome: 0, row: 0, min: 4, max: 20 })).toBe(
    4,
  );
});
