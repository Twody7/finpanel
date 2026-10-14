import { deviceTime, formatSize, formatWhen } from "./time";

// Every call passes a zone: the device's own zone would make these depend on the machine.

test("a UTC instant reads in UTC, with the device's time beside it", () => {
  expect(formatWhen("2026-07-14T03:00:00Z", "en-GB", "Europe/Lisbon")).toEqual({
    utc: "14/07/2026, 03:00",
    local: "04:00",
  });
});

test("the device's time carries its own date when that date is not the UTC one", () => {
  expect(
    formatWhen("2026-07-14T23:30:00Z", "en-GB", "Pacific/Kiritimati"),
  ).toEqual({ utc: "14/07/2026, 23:30", local: "15/07/2026, 13:30" });
  expect(
    formatWhen("2026-07-14T00:30:00Z", "en-GB", "America/New_York"),
  ).toEqual({ utc: "14/07/2026, 00:30", local: "13/07/2026, 20:30" });
});

test("on a device in UTC the two times are the same", () => {
  expect(formatWhen("2026-10-13T03:00:41Z", "en-GB", "UTC")).toEqual({
    utc: "13/10/2026, 03:00",
    local: "03:00",
  });
});

const now = new Date("2026-10-14T10:00:00Z"); // a Wednesday

test("a daily time reads in the device's time at the next run", () => {
  expect(
    deviceTime("daily", "03:00", now, "en-GB", "en", "Europe/Lisbon"),
  ).toEqual({ local: "04:00" });
  // Lisbon is back on UTC from the last Sunday of October: the hint follows the clock change.
  const winter = new Date("2026-10-26T10:00:00Z");
  expect(
    deviceTime("daily", "03:00", winter, "en-GB", "en", "Europe/Lisbon"),
  ).toEqual({ local: "03:00" });
});

test("a weekly time also names the device's weekday, which can differ from Sunday", () => {
  expect(
    deviceTime("weekly", "23:30", now, "en-GB", "en", "Asia/Tokyo"),
  ).toEqual({ local: "08:30", day: "Monday" });
  expect(deviceTime("weekly", "03:00", now, "en-GB", "en", "UTC")).toEqual({
    local: "03:00",
    day: "Sunday",
  });
});

test("there is no device time while the schedule is off or the time is not a time", () => {
  expect(deviceTime("off", "03:00", now, "en-GB", "en", "UTC")).toBeNull();
  expect(deviceTime("daily", "", now, "en-GB", "en", "UTC")).toBeNull();
  expect(deviceTime("daily", "25:00", now, "en-GB", "en", "UTC")).toBeNull();
});

test("sizes read in kB, MB or GB", () => {
  expect(formatSize(48_213, "en-GB")).toBe("48.2 kB");
  expect(formatSize(3_450_000, "en-GB")).toBe("3.5 MB");
  expect(formatSize(2_000_000_000, "en-GB")).toBe("2 GB");
  expect(formatSize(48_213, "pt-PT")).toBe("48,2 kB");
});
