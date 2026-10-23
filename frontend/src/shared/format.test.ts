import {
  displayLocale,
  formatDate,
  formatDuration,
  formatMoney,
  formatRelative,
  formatUnits,
} from "./format";

test("dates follow the household's locale, not the browser's", () => {
  const iso = "2026-09-07T15:04:00Z";
  const gb = formatDate(iso, "en-GB", { dateStyle: "short", timeZone: "UTC" });
  const us = formatDate(iso, "en-US", { dateStyle: "short", timeZone: "UTC" });
  expect(gb).toBe("07/09/2026");
  expect(us).toBe("9/7/26");
});

test("formatDate's default is numeric, never spelling a month, across locales that would otherwise word it", () => {
  // dateStyle: "medium" is the trap this default replaces: numeric in pt-PT/de-DE but
  // word-bearing in en-GB, es-ES, fr-FR and pt-BR. The safety property is that the pt-PT
  // output this household already sees is unchanged (verified byte-identical to the old
  // {dateStyle:"medium",timeStyle:"short"} default in node before this change was made).
  const iso = "2027-03-23T22:03:00Z";
  // The test runner's system timezone is Europe/Lisbon, WET (UTC+0) on this date (before the
  // last Sunday of March), so the bare default with no timeZone override matches the UTC
  // instant above byte-for-byte — this exercises the actual default parameter, not a copy.
  expect(formatDate(iso, "pt-PT")).toBe("23/03/2027, 22:03");
  const numericOpts: Intl.DateTimeFormatOptions = {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  };
  expect(formatDate(iso, "pt-PT", numericOpts)).toBe("23/03/2027, 22:03");
  // es-ES/fr-FR/pt-BR used to spell the month here; now they don't.
  expect(formatDate(iso, "es-ES", numericOpts)).not.toMatch(/mar/i);
  expect(formatDate(iso, "fr-FR", numericOpts)).not.toMatch(/mars/i);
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
  // A true minus sign (U+2212), not the keyboard hyphen: with tabular figures the hyphen
  // reads short and detached from the number.
  expect(formatMoney("-12.3400", "EUR", "en-GB")).toBe("\u2212€12.34");
  expect(formatMoney("-12.3400", "EUR", "pt-PT")).toBe("\u221212,34\u00a0€");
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

test("formatMoney can opt in to an explicit plus sign", () => {
  expect(formatMoney("12.5", "EUR", "pt-PT", { signDisplay: "always" })).toBe(
    "+12,50\u00a0€",
  );
});

test("formatUnits keeps every decimal and trims trailing zeros", () => {
  expect(formatUnits("0.0004650900", "en-GB")).toBe("0.00046509");
  expect(formatUnits("1737726.0000000000", "en-GB")).toBe("1,737,726");
  // Typography is the household's; the sign is a true minus, or an explicit plus on request.
  expect(formatUnits("1234.5000000000", "pt-PT")).toBe("1234,5");
  expect(formatUnits("-2.0000000000", "en-GB")).toBe("\u22122");
  expect(formatUnits("2", "en-GB", { signDisplay: "exceptZero" })).toBe("+2");
  // A cap rounds the shown figure, by the decimal string, never through a float.
  expect(formatUnits("0.12345678901", "en-GB", { maxDecimals: 4 })).toBe(
    "0.1235",
  );
});
