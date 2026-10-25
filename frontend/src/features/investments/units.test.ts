import {
  clockTime,
  closeAge,
  dayLabel,
  isLast30,
  symbolList,
  weekDay,
} from "./units";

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

test("a tip names at most five symbols, then how many more", () => {
  const more = (list: string, count: number) => `${list} and ${count} more`;
  expect(symbolList(["BTC", "NVD"], more)).toBe("BTC, NVD");
  expect(symbolList(["A", "B", "C", "D", "E", "F", "G"], more)).toBe(
    "A, B, C, D, E and 2 more",
  );
});

test("Last 30 days: the base is 30 days back on finpanel's UTC day, else the history is shorter", () => {
  const now = new Date("2026-10-24T09:00:00Z");
  expect(isLast30("2026-09-24", now)).toBe(true);
  expect(isLast30("2026-09-20", now)).toBe(true);
  expect(isLast30("2026-09-25", now)).toBe(false);
  expect(isLast30("2026-10-23", now)).toBe(false);
});

test("a day in the readout is short, with its year only when it isn't this year's", () => {
  expect(dayLabel("2026-10-24", "en-GB", "2026-10-25")).toBe("24 Oct");
  expect(dayLabel("2025-10-24", "en-GB", "2026-10-25")).toBe("24 Oct 2025");
});
