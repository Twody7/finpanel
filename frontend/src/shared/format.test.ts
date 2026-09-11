import { formatDate, formatDuration } from "./format";

test("dates follow the household's locale, not the browser's", () => {
  const iso = "2026-09-07T15:04:00Z";
  const gb = formatDate(iso, "en-GB", { dateStyle: "short", timeZone: "UTC" });
  const us = formatDate(iso, "en-US", { dateStyle: "short", timeZone: "UTC" });
  expect(gb).toBe("07/09/2026");
  expect(us).toBe("9/7/26");
});

test("durations read as seconds below a minute and m:ss above", () => {
  // "143221 ms" is developer output.
  expect(formatDuration(1400)).toBe("1.4s");
  expect(formatDuration(900)).toBe("0.9s");
  expect(formatDuration(127_000)).toBe("2:07");
  expect(formatDuration(143_221)).toBe("2:23");
});
