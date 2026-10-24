import { clockTime, closeAge, weekDay } from "./units";

test("a time of day follows the household's convention, without a padded hour in 12-hour time", () => {
  const at = new Date(2026, 9, 26, 8, 10);
  expect(clockTime(at, "en-US")).toBe("8:10 AM");
  expect(clockTime(at, "en-GB")).toBe("08:10");
});

test("a close is as old as the days since it closed, never less than one", () => {
  const now = new Date(2026, 9, 23, 21, 0);
  expect(closeAge("2026-10-20", now)).toEqual({ unit: "days", count: 3 });
  expect(closeAge("2026-10-23", now)).toEqual({ unit: "days", count: 1 });
  expect(closeAge("2026-10-01", now)).toEqual({ unit: "weeks", count: 3 });
});

test("a calendar day names its weekday without slipping a day", () => {
  expect(weekDay("2026-10-20", "en-GB")).toBe("Tue 20 Oct");
});
