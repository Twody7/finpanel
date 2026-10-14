import { DATE_TIME, displayLocale, formatDate } from "@/shared/format";
import type { BackupSchedule } from "./useBackup";

// The worker's clock is UTC, so every backup time is shown in UTC and labelled so, with the
// device's own time beside it. `timeZone` undefined means the device's zone: components never
// pass one, tests always do.

const HOUR_MINUTE: Intl.DateTimeFormatOptions = {
  hour: "2-digit",
  minute: "2-digit",
};
const DAY: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
};

const sameDay = (at: Date, locale: string, timeZone?: string) =>
  new Intl.DateTimeFormat(locale, { ...DAY, timeZone: "UTC" }).format(at) ===
  new Intl.DateTimeFormat(locale, { ...DAY, timeZone }).format(at);

/**
 * An instant as "14/07/2026, 03:00" in UTC and "04:00" on this device: the device's time
 * alone when it falls on the same date, the full date and time when it does not.
 * `locale` is the household's (typography).
 */
export function formatWhen(
  iso: string,
  locale: string,
  timeZone?: string,
): { utc: string; local: string } {
  const at = new Date(iso);
  return {
    utc: formatDate(iso, locale, { ...DATE_TIME, timeZone: "UTC" }),
    local: sameDay(at, locale, timeZone)
      ? new Intl.DateTimeFormat(locale, { ...HOUR_MINUTE, timeZone }).format(at)
      : formatDate(iso, locale, { ...DATE_TIME, timeZone }),
  };
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_MS = 24 * 3600 * 1000;

/**
 * The next run of a schedule at `hhmm` UTC after `now`: today's or tomorrow's for daily, the
 * coming Sunday's for weekly (the worker's weekly day).
 */
function nextSlot(
  schedule: "daily" | "weekly",
  hour: number,
  minute: number,
  now: Date,
): Date {
  const slot = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      hour,
      minute,
    ),
  );
  if (schedule === "weekly") {
    slot.setTime(slot.getTime() + ((7 - slot.getUTCDay()) % 7) * DAY_MS);
    if (slot <= now) slot.setTime(slot.getTime() + 7 * DAY_MS);
  } else if (slot <= now) {
    slot.setTime(slot.getTime() + DAY_MS);
  }
  return slot;
}

/**
 * A schedule's UTC time as this device's clock will show it at the next run, so the hint
 * follows daylight saving: `{local: "04:00"}` for daily, plus the device's weekday for weekly
 * (Sunday 23:30 UTC is a Monday in Tokyo). Null while Off, or while `hhmm` is not a time.
 * `locale` is the household's (digits), `language` the UI's (the weekday's name).
 */
export function deviceTime(
  schedule: BackupSchedule,
  hhmm: string,
  now: Date,
  locale: string,
  language: string,
  timeZone?: string,
): { local: string; day?: string } | null {
  const m = HHMM.exec(hhmm);
  if (schedule === "off" || !m) return null;
  const at = nextSlot(schedule, Number(m[1]), Number(m[2]), now);
  const local = new Intl.DateTimeFormat(locale, {
    ...HOUR_MINUTE,
    timeZone,
  }).format(at);
  if (schedule === "daily") return { local };
  const day = new Intl.DateTimeFormat(displayLocale(language, locale), {
    weekday: "long",
    timeZone,
  }).format(at);
  return { local, day };
}

/** A file size for reading, not arithmetic: kB below a megabyte, MB below a gigabyte, GB above. */
export function formatSize(bytes: number, locale: string): string {
  const [value, unit] =
    bytes >= 1e9
      ? [bytes / 1e9, "gigabyte"]
      : bytes >= 1e6
        ? [bytes / 1e6, "megabyte"]
        : [bytes / 1e3, "kilobyte"];
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    maximumFractionDigits: 1,
  }).format(value);
}
