import {
  addMonths,
  currentMonth,
  isMonth,
  maxMonth,
  monthLabel,
  todayIso,
  yearOf,
} from "./month";

test("month arithmetic", () => {
  expect(addMonths("2026-01", -1)).toBe("2025-12");
  expect(addMonths("2026-12", 1)).toBe("2027-01");
  expect(currentMonth(new Date(2026, 9, 2))).toBe("2026-10");
  expect(maxMonth("2026-10", null, "2026-11", undefined)).toBe("2026-11");
  expect(yearOf("2026-09")).toBe(2026);
});

test("validates months", () => {
  expect(isMonth("2026-09")).toBe(true);
  expect(isMonth("2026-13")).toBe(false);
  expect(isMonth(202609)).toBe(false);
});

test("labels use the given locale", () => {
  expect(monthLabel("2026-09", "en-PT")).toBe("September 2026");
  // CLDR abbreviates September as "Sept" for en-001 regions such as PT, "Sep" for en-US.
  expect(monthLabel("2026-09", "en-PT", "short")).toMatch(/^Sept? 2026$/);
});

test("today is the person's own local date", () => {
  expect(todayIso(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  expect(todayIso(new Date(2026, 11, 31, 0, 1))).toBe("2026-12-31");
});
