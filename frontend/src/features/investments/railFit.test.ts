import { railSpace, rowsThatFit } from "./railFit";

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

describe("the space Recent activity may take", () => {
  test("beside the left column (from 1800px): the left's height less the split and the gap", () => {
    expect(
      railSpace({ layout: "beside", left: 1065, split: 535, gap: 24 }),
    ).toBe(506);
    // No split: the whole left column.
    expect(railSpace({ layout: "beside", left: 1065, split: 0, gap: 24 })).toBe(
      1065,
    );
  });

  test("beside the split (half and half below 1800px): the split's own height", () => {
    expect(
      railSpace({ layout: "halves", left: 1600, split: 535.6, gap: 24 }),
    ).toBe(535);
    // Nine rows of 44.5 and 126 of chrome fit beside a 535px split: no blank card.
    const space = railSpace({ layout: "halves", left: 0, split: 535, gap: 24 });
    expect(
      rowsThatFit({ space, chrome: 126, row: 44.5, min: 4, max: 20 }),
    ).toBe(9);
  });

  test("stacked (a phone), or nothing to sit beside: the minimum", () => {
    expect(
      railSpace({ layout: "stacked", left: 1600, split: 535, gap: 24 }),
    ).toBeUndefined();
    expect(
      railSpace({ layout: "halves", left: 1600, split: 0, gap: 24 }),
    ).toBeUndefined();
  });
});
