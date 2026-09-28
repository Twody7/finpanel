import {
  displayLocale,
  formatDate,
  formatDuration,
  formatMoney,
  formatRelative,
} from "./format";

test("dates follow the household's locale, not the browser's", () => {
  const iso = "2026-09-07T15:04:00Z";
  const gb = formatDate(iso, "en-GB", { dateStyle: "short", timeZone: "UTC" });
  const us = formatDate(iso, "en-US", { dateStyle: "short", timeZone: "UTC" });
  expect(gb).toBe("07/09/2026");
  expect(us).toBe("9/7/26");
});

test("displayLocale composes the UI language with the household's region", () => {
  // The composed case: a long date needs English vocabulary in the household's own
  // (day-first, British) order. Verified in node: en-PT renders "23 March 2027".
  expect(displayLocale("en", "pt-PT")).toBe("en-PT");
});

test("displayLocale falls back to the bare language when the household locale has no region or fails to parse", () => {
  expect(displayLocale("en", "not a locale!!")).toBe("en");
  expect(displayLocale("en", "")).toBe("en");
});

test("durations read as seconds below a minute and m:ss above", () => {
  // "143221 ms" is developer output.
  expect(formatDuration(1400)).toBe("1.4s");
  expect(formatDuration(900)).toBe("0.9s");
  expect(formatDuration(127_000)).toBe("2:07");
  expect(formatDuration(143_221)).toBe("2:23");
});

test("money is formatted from the server's decimal string without losing precision", () => {
  // The API serves Numeric(18,4) as a string; routing it through parseFloat is how
  // cents go missing, so Intl gets the string directly.
  expect(formatMoney("1234.5600", "EUR", "en-GB")).toBe("€1,234.56");
  expect(formatMoney("-12.3400", "EUR", "en-GB")).toBe("-€12.34");
});

test("relative times read the way a person would say them", () => {
  const now = new Date("2026-09-14T12:00:00Z");
  expect(formatRelative("2026-09-14T11:56:00Z", "en-GB", now)).toBe(
    "4 minutes ago",
  );
  expect(formatRelative("2026-09-11T12:00:00Z", "en-GB", now)).toBe(
    "3 days ago",
  );
});
