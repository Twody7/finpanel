import { CATEGORIES, summary } from "@/features/expenses/fixtures";
import { categoryShares } from "./categoryShares";

const spend = (o: Parameters<typeof summary>[0] = {}) =>
  summary({
    spent: "1600.0000",
    categories: [
      { category_id: "c-food", total: "-400.0000" },
      { category_id: "c-rent", total: "-1000.0000" },
      { category_id: "c-health", total: "-200.0000" },
      { category_id: "c-salary", total: "2950.0000" },
    ],
    ...o,
  });

test("each category's share is of the month's spending, and its bar is that share", () => {
  const out = categoryShares(spend(), CATEGORIES);
  expect(out.rows.map((r) => [r.label, r.amount, r.share, r.width])).toEqual([
    ["Rent", "1000.0000", 0.625, 0.625],
    ["Food", "400.0000", 0.25, 0.25],
    ["Health", "200.0000", 0.125, 0.125],
  ]);
  // Income is not spending.
  expect(out.rows.some((r) => r.label === "Salary")).toBe(false);
  expect(out.toSort).toBeNull();
  expect(out.more).toBe(0);
});

test("unsorted outflow is a last 'to sort' row on the same scale, with no share of its own", () => {
  const out = categoryShares(
    spend({ unsorted: 3, unsorted_out_total: "400.0000" }),
    CATEGORIES,
  );
  expect(out.toSort).toEqual({ amount: "400.0000", width: 0.25 });
  // Shares stay shares of what is sorted into spending.
  expect(out.rows[0]!.share).toBe(0.625);
});

test("more unsorted than sorted: bars rescale so none overflows, shares do not", () => {
  const out = categoryShares(
    spend({ unsorted: 9, unsorted_out_total: "3200.0000" }),
    CATEGORIES,
  );
  expect(out.toSort!.width).toBe(1);
  expect(out.rows[0]!.width).toBeCloseTo(1000 / 3200);
  expect(out.rows[0]!.share).toBe(0.625);
});

test("at most five rows in all, the to-sort row counted among them", () => {
  const many = summary({
    spent: "600.0000",
    unsorted: 1,
    unsorted_out_total: "10.0000",
    categories: Array.from({ length: 6 }, (_, i) => ({
      category_id: `x${i}`,
      total: `-${100 + i}.0000`,
    })),
  });
  const cats = Array.from({ length: 6 }, (_, i) => ({
    ...CATEGORIES[0]!,
    id: `x${i}`,
    name: `Cat ${i}`,
  }));
  const out = categoryShares(many, cats);
  expect(out.rows).toHaveLength(4);
  expect(out.toSort).not.toBeNull();
  expect(out.more).toBe(2);
});
