import { lineFixture } from "./fixtures";
import { sellOrder } from "./ListingSearch";

const line = (name: string, value: string | null) =>
  lineFixture({
    instrument: { ...lineFixture().instrument, id: name, name, symbol: name },
    value,
  });

test("Sell's list: largest first, never-priced last, each by name, whatever order it starts in", () => {
  const lines = [
    line("Zeta", null),
    line("Small", "10.00"),
    line("Alpha", null),
    line("Big", "900.00"),
    line("Also big", "900.00"),
  ];
  const expected = ["Also big", "Big", "Small", "Alpha", "Zeta"];
  expect([...lines].sort(sellOrder).map((l) => l.instrument.name)).toEqual(
    expected,
  );
  expect(
    [...lines]
      .reverse()
      .sort(sellOrder)
      .map((l) => l.instrument.name),
  ).toEqual(expected);
  // A consistent order: swapping two lines flips the answer.
  for (const a of lines)
    for (const b of lines)
      expect(Math.sign(sellOrder(a, b)) + Math.sign(sellOrder(b, a))).toBe(0);
});
