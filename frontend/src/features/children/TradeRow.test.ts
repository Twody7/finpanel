import { expect, test, vi } from "vitest";
import { dayLabel } from "./TradeRow";

test("this year drops the year, another year keeps it", () => {
  const now = new Date(Date.UTC(2026, 5, 15));
  expect(dayLabel("2026-10-23", "en-GB", now)).toBe("23 Oct");
  expect(dayLabel("2025-10-23", "en-GB", now)).toBe("23 Oct 25");
});

test("the year is judged in UTC, as the day is formatted, whatever the local zone", () => {
  // 1 Jan 00:30 UTC is still 31 Dec in a zone behind UTC: the local year would say 2025.
  const now = new Date(Date.UTC(2026, 0, 1, 0, 30));
  vi.spyOn(now, "getFullYear").mockReturnValue(2025);
  expect(dayLabel("2026-01-01", "en-GB", now)).toBe("1 Jan");
  expect(dayLabel("2025-12-31", "en-GB", now)).toBe("31 Dec 25");
});
