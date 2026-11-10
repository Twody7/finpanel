import { railSpace, rowsThatFit } from "./railFit";

// A card's own header, padding and See all history: what it takes besides its rows.
const chrome = 126;
const row = 44.5;

test("the rows that fit beside the holdings, as measured at 1820px", () => {
  // The holdings card 877px tall: (877 − 126) / 44.5 = 16.9, sixteen whole rows.
  expect(rowsThatFit({ space: 877, chrome, row, min: 4, max: 20 })).toBe(16);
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

test("holdings shorter than four rows: four, Recent activity the taller one", () => {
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

describe("the space Recent activity may take", () => {
  test("beside the holdings (from 1800px): their height, so it ends level with them", () => {
    expect(railSpace({ beside: true, holdings: 877.6 })).toBe(877);
  });

  test("under the holdings (below 1800px): the card's minimum", () => {
    expect(railSpace({ beside: false, holdings: 877 })).toBeUndefined();
  });
});
