import { describe, expect, it } from "vitest";
import i18n from "@/shared/i18n";
import {
  dueMonths,
  formatSchedule,
  sameSchedule,
  scheduleError,
  scheduleParts,
  switchFrequency,
  toDraft,
  toSchedule,
  type Schedule,
  type ScheduleDraft,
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
    expect(
      toSchedule({ frequency: "yearly", due_month: null, months: [] }),
    ).toBeNull();
  });
  it("drops the month for monthly, keeps it otherwise", () => {
    expect(
      toSchedule({ frequency: "monthly", due_month: 4, months: [] }),
    ).toEqual({
      frequency: "monthly",
      due_month: null,
    });
    expect(
      toSchedule({ frequency: "yearly", due_month: 4, months: [] }),
    ).toEqual({
      frequency: "yearly",
      due_month: 4,
    });
  });
});

const draft = (d: Partial<ScheduleDraft>): ScheduleDraft => ({
  frequency: "custom",
  due_month: null,
  months: [],
  ...d,
});

describe("custom months", () => {
  it("are due in the months ticked, in calendar order, with short names", () => {
    const s: Schedule = {
      frequency: "custom",
      due_month: null,
      months: [1, 4, 9],
    };
    expect(dueMonths(s)).toEqual([1, 4, 9]);
    expect(formatSchedule(s, "en", t)).toBe("Custom · Jan, Apr, Sep");
    expect(scheduleParts(s, "en", t)).toEqual({
      frequency: "Custom",
      months: "Jan, Apr, Sep",
    });
  });

  it("send the months ticked, sorted; none ticked is not a schedule yet", () => {
    expect(toSchedule(draft({ months: [9, 1] }))).toEqual({
      frequency: "custom",
      due_month: null,
      months: [1, 9],
    });
    expect(toSchedule(draft({}))).toBeNull();
  });

  it("all twelve ticked is every month", () => {
    const all = Array.from({ length: 12 }, (_, i) => i + 1);
    expect(toSchedule(draft({ months: all }))).toEqual({
      frequency: "monthly",
      due_month: null,
    });
  });

  it("a saved custom schedule opens with its months", () => {
    expect(
      toDraft({ frequency: "custom", due_month: null, months: [2, 6] }),
    ).toEqual(draft({ months: [2, 6] }));
    expect(toDraft({ frequency: "yearly", due_month: 3 })).toEqual(
      draft({ frequency: "yearly", due_month: 3 }),
    );
  });

  it("each asks for its own missing pick", () => {
    expect(scheduleError(draft({}), t)).toBe("Pick at least one month.");
    expect(scheduleError(draft({ frequency: "yearly" }), t)).toBe(
      "Pick the month it's due.",
    );
  });
});

describe("switchFrequency", () => {
  it("to custom starts from the cycle or month already picked", () => {
    expect(
      switchFrequency(
        draft({ frequency: "quarterly", due_month: 2 }),
        "custom",
      ),
    ).toEqual(draft({ due_month: 2, months: [2, 5, 8, 11] }));
    expect(
      switchFrequency(draft({ frequency: "yearly", due_month: 3 }), "custom"),
    ).toEqual(draft({ due_month: 3, months: [3] }));
    expect(
      switchFrequency(draft({ frequency: "yearly" }), "custom").months,
    ).toEqual([]);
  });

  it("to custom keeps months already ticked", () => {
    expect(
      switchFrequency(
        draft({ frequency: "monthly", due_month: 2, months: [6] }),
        "custom",
      ).months,
    ).toEqual([6]);
  });

  it("from custom picks a month only when one alone is ticked", () => {
    expect(switchFrequency(draft({ months: [6] }), "yearly")).toEqual(
      draft({ frequency: "yearly", due_month: 6, months: [6] }),
    );
    expect(
      switchFrequency(draft({ months: [1, 6] }), "yearly").due_month,
    ).toBeNull();
    expect(
      switchFrequency(draft({ due_month: 3, months: [1, 6] }), "quarterly")
        .due_month,
    ).toBe(3);
  });
});

describe("sameSchedule", () => {
  it("treats a field left out like null", () => {
    expect(
      sameSchedule(
        { frequency: "yearly", due_month: 3 },
        { frequency: "yearly", due_month: 3, months: null },
      ),
    ).toBe(true);
    expect(
      sameSchedule(
        { frequency: "custom", due_month: null, months: [1, 4] },
        { frequency: "custom", due_month: null, months: [1, 5] },
      ),
    ).toBe(false);
  });
});
