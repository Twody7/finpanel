import type { Category } from "@/features/categories/useCategories";
import { breakdownLines } from "./CategoryBreakdown";
import { figures } from "./fixtures";
import type { TrackerFigures } from "./api";

// Invented names and amounts only.

const cat = (
  id: string,
  name: string,
  kind: "expense" | "income" = "expense",
  archived = false,
): Category => ({
  id,
  name,
  emoji: "🧱",
  kind,
  is_utility: false,
  unit: null,
  sort_order: 0,
  archived_at: archived ? "2026-01-01T00:00:00Z" : null,
  tracker_id: "tr-cabin",
  in_use: true,
});

const CATS = [
  cat("c-bricks", "Bricks"),
  cat("c-labour", "Labour"),
  cat("c-glass", "Glass"),
  cat("c-tiles", "Tiles"),
  cat("c-paint", "Paint", "expense", true),
  cat("c-rent", "Rent out", "income"),
];

type Line = TrackerFigures["by_category"][number];
const line = (
  category_id: string | null,
  amount: string,
  o: Partial<Line> = {},
): Line => ({
  category_id,
  side: "out",
  amount,
  other_currency: 0,
  ...o,
});
const out = (by_category: Line[]) =>
  figures({ kind: "out", follow_by: "total", by_category });

describe("breakdownLines", () => {
  test("keeps the server's order: largest first, No category last whatever its size", () => {
    const lines = breakdownLines(
      out([
        line("c-bricks", "300.0000"),
        line("c-labour", "100.0000"),
        line(null, "500.0000"),
      ]),
      CATS,
    );
    expect(lines.map((l) => l.categoryId)).toEqual([
      "c-bricks",
      "c-labour",
      null,
    ]);
    expect(lines.map((l) => l.share)).toEqual([33, 11, 56]);
    // The largest positive line of the card fills its track, whichever it is.
    expect(lines.map((l) => l.bar)).toEqual([0.6, 0.2, 1]);
    expect(lines[0]).toMatchObject({ name: "Bricks", emoji: "🧱" });
    expect(lines[2]).toMatchObject({ name: null, emoji: null });
  });

  test("a negative line has no bar and no share; a zero line a stub and 0%", () => {
    const lines = breakdownLines(
      out([
        line("c-bricks", "400.0000"),
        line("c-labour", "0.0000"),
        line("c-glass", "-50.0000"),
      ]),
      CATS,
    );
    expect(lines.map((l) => [l.share, l.bar])).toEqual([
      [114, 1],
      [0, 0],
      [null, null],
    ]);
  });

  test("a line only in other currencies says so, after the base lines and before No category", () => {
    const lines = breakdownLines(
      out([
        line("c-bricks", "400.0000"),
        line("c-tiles", "0.0000", { other_currency: 2 }),
        line(null, "100.0000"),
      ]),
      CATS,
    );
    expect(lines.map((l) => l.categoryId)).toEqual([
      "c-bricks",
      "c-tiles",
      null,
    ]);
    expect(lines[1]).toMatchObject({ otherOnly: true, share: null, bar: null });
    expect(lines[0]).toMatchObject({ otherOnly: false, share: 80 });
  });

  test("each share is its own whole percent, half up, whatever the side adds up to", () => {
    // 95% + 2.5% + 2.5%: shown as 95 + 3 + 3, never nudged to make 100.
    const lines = breakdownLines(
      out([
        line("c-bricks", "950.0000"),
        line("c-labour", "25.0000"),
        line("c-glass", "25.0000"),
      ]),
      CATS,
    );
    expect(lines.map((l) => l.share)).toEqual([95, 3, 3]);
  });

  test("a line just over half a percent reads 1%, even beside lines rounded up", () => {
    // 66.6% + 32.88% + 0.52%: 67 + 33 + 1, with No category's 0.52% the least rounded up.
    const lines = breakdownLines(
      out([
        line("c-bricks", "6660.0000"),
        line("c-labour", "3288.0000"),
        line(null, "52.0000"),
      ]),
      CATS,
    );
    expect(lines.map((l) => l.share)).toEqual([67, 33, 1]);
  });

  test("under half a percent reads as less than one, however small", () => {
    const lines = breakdownLines(
      out([
        line("c-bricks", "99960.0000"),
        line("c-labour", "40.0000"),
        // A hundred-thousandth of a percent: cut to 0.0000 in four-place units.
        line("c-glass", "0.0001"),
      ]),
      CATS,
    );
    expect(lines.map((l) => l.share)).toEqual([100, "lt1", "lt1"]);
  });

  test("a category it can't name is left out, its amount still in the side's total", () => {
    const lines = breakdownLines(
      out([line("c-bricks", "300.0000"), line("c-gone", "100.0000")]),
      CATS,
    );
    expect(lines.map((l) => [l.categoryId, l.share])).toEqual([
      ["c-bricks", 75],
    ]);
  });

  test("a side whose total is zero or less has no shares, but keeps its bars", () => {
    const lines = breakdownLines(
      out([line("c-bricks", "40.0000"), line("c-glass", "-90.0000")]),
      CATS,
    );
    expect(lines.map((l) => [l.share, l.bar])).toEqual([
      [null, 1],
      [null, null],
    ]);
  });

  test("both sides share one bar scale, each its own shares", () => {
    const lines = breakdownLines(
      figures({
        kind: "both",
        follow_by: "total",
        by_category: [
          line("c-rent", "1000.0000", { side: "in" }),
          line("c-bricks", "300.0000"),
          line("c-labour", "200.0000"),
        ],
      }),
      CATS,
    );
    expect(lines.map((l) => [l.side, l.share, l.bar])).toEqual([
      ["in", 100, 1],
      ["out", 60, 0.3],
      ["out", 40, 0.2],
    ]);
  });

  test("an archived category is named as archived", () => {
    const [paint] = breakdownLines(out([line("c-paint", "10.0000")]), CATS);
    expect(paint).toMatchObject({ name: "Paint", archived: true });
  });
});
