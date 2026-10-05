import { txn } from "../fixtures";
import { ruleMonth, withRuleMonth } from "./countsIn";

// The same cases as the server's `test_rule_month`: the two must agree.
test.each([
  [0, null, "2026-07-12", null],
  [2, null, "2026-07-12", "2026-05"],
  [2, null, "2026-02-10", "2025-12"],
  [12, null, "2026-01-31", "2025-01"],
  [0, 25, "2026-09-29", "2026-10"],
  [0, 25, "2026-09-24", null],
  [0, 25, "2026-12-28", "2027-01"],
  [0, 31, "2026-09-30", null],
  [0, 31, "2026-10-31", "2026-11"],
] as const)(
  "a rule %i months earlier, from day %s, puts %s in %s",
  (months_earlier, next_month_from_day, booked, expected) => {
    expect(ruleMonth({ months_earlier, next_month_from_day }, booked)).toBe(
      expected,
    );
  },
);

test("no shift at all is the entry's own month", () => {
  expect(ruleMonth(null, "2026-07-12")).toBeNull();
  expect(ruleMonth(undefined, "2026-07-12")).toBeNull();
});

const booked = txn({ id: "a", effective_date: "2026-07-12" });

test("a rule's shift gives the row the rule's month, counted elsewhere in its booked list", () => {
  expect(withRuleMonth(booked, { months_earlier: 2 }, "2026-07")).toMatchObject(
    {
      counts_in_month: "2026-05",
      counts_in_source: "rule",
      counted_elsewhere: true,
    },
  );
});

test("no rule's month any more: back to the booked month", () => {
  const ruled = {
    ...booked,
    counts_in_month: "2026-05",
    counts_in_source: "rule" as const,
    counted_elsewhere: false,
  };
  expect(withRuleMonth(ruled, null, "2026-05")).toMatchObject({
    counts_in_month: "2026-07",
    counts_in_source: null,
    counted_elsewhere: true,
  });
});

test("a person's month always stays", () => {
  const pinned = {
    ...booked,
    counts_in_month: "2026-06",
    counts_in_source: "manual" as const,
  };
  expect(withRuleMonth(pinned, { months_earlier: 2 }, "2026-07")).toBe(pinned);
  expect(withRuleMonth(pinned, null, "2026-07")).toBe(pinned);
});
