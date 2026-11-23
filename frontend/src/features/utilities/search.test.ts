import { utilityFixture, yearMonths } from "./fixtures";
import { defaultMonth } from "./month";
import { validateUtilitiesSearch } from "./search";

test("keeps a valid year and month, drops anything else", () => {
  expect(validateUtilitiesSearch({ year: "2025", month: "2025-03" })).toEqual({
    year: 2025,
    month: "2025-03",
  });
  expect(validateUtilitiesSearch({ year: 2026 })).toEqual({
    year: 2026,
    month: undefined,
  });
  expect(validateUtilitiesSearch({ year: "26", month: "2025-13" })).toEqual({
    year: undefined,
    month: undefined,
  });
});

test("the default month is the latest with a reading", () => {
  const u = utilityFixture({
    months: yearMonths(2026, {
      "02": { consumption: "10.0000" },
      "05": { consumption: "0.0000" },
      "07": { paid: "12.0000", paid_source: "expenses_live" },
    }),
  });
  expect(defaultMonth(u, 2026, "2026-10")).toBe("2026-05");
});

test("else the latest with a Paid", () => {
  const u = utilityFixture({
    months: yearMonths(2026, {
      "03": { paid: "12.0000", paid_source: "sheet" },
      "07": { paid: "-2.0000", paid_source: "expenses_live" },
    }),
  });
  expect(defaultMonth(u, 2026, "2026-10")).toBe("2026-07");
});

test("else the current month, or December of a past year", () => {
  expect(defaultMonth(utilityFixture(), 2026, "2026-10")).toBe("2026-10");
  const past = utilityFixture({ months: yearMonths(2025) });
  expect(defaultMonth(past, 2025, "2026-10")).toBe("2025-12");
});
