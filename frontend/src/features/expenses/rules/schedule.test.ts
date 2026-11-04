import { describe, expect, it } from "vitest";
import i18n from "@/shared/i18n";
import {
  dueMonths,
  formatSchedule,
  scheduleParts,
  toSchedule,
} from "./schedule";

const t = i18n.t.bind(i18n);

describe("dueMonths", () => {
  it("lists the quarterly cycle from January, across the year boundary", () => {
    expect(dueMonths({ frequency: "quarterly", due_month: 11 })).toEqual([
      2, 5, 8, 11,
    ]);
  });
  it("is the one month for a yearly bill, and every month for monthly", () => {
    expect(dueMonths({ frequency: "yearly", due_month: 3 })).toEqual([3]);
    expect(dueMonths({ frequency: "monthly", due_month: null })).toHaveLength(
      12,
    );
  });
  it("is empty while a non-monthly bill has no month", () => {
    expect(dueMonths({ frequency: "yearly", due_month: null })).toEqual([]);
  });
});

describe("formatSchedule", () => {
  it("names each shape", () => {
    const m = { frequency: "monthly", due_month: null } as const;
    expect(formatSchedule(m, "en", t)).toBe("Every month");
    expect(
      formatSchedule({ frequency: "quarterly", due_month: 11 }, "en", t),
    ).toBe("Every 3 months · Feb, May, Aug, Nov");
    expect(formatSchedule({ frequency: "yearly", due_month: 3 }, "en", t)).toBe(
      "Every year · March",
    );
  });
  it("shortens a yearly month on request", () => {
    expect(
      formatSchedule({ frequency: "yearly", due_month: 3 }, "en", t, {
        short: true,
      }),
    ).toBe("Every year · Mar");
  });
});

describe("scheduleParts", () => {
  it("splits the frequency from the months, none for monthly", () => {
    expect(
      scheduleParts({ frequency: "monthly", due_month: null }, "en", t),
    ).toEqual({ frequency: "Every month", months: null });
    expect(
      scheduleParts({ frequency: "quarterly", due_month: 2 }, "en", t),
    ).toEqual({ frequency: "Every 3 months", months: "Feb, May, Aug, Nov" });
  });
});

describe("toSchedule", () => {
  it("is null for a non-monthly draft with no month", () => {
    expect(toSchedule({ frequency: "yearly", due_month: null })).toBeNull();
  });
  it("drops the month for monthly, keeps it otherwise", () => {
    expect(toSchedule({ frequency: "monthly", due_month: 4 })).toEqual({
      frequency: "monthly",
      due_month: null,
    });
    expect(toSchedule({ frequency: "yearly", due_month: 4 })).toEqual({
      frequency: "yearly",
      due_month: 4,
    });
  });
});
