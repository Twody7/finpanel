import { labelStep, monthEnd, xLabels, yScale } from "./history";

describe("yScale", () => {
  test("always includes 0 and ends on a round step, in 4 or 5 ticks", () => {
    const s = yScale(["412345.6700", "98765.4300"]);
    expect(s.min).toBe("0.0000");
    expect(s.ticks.map(Number)).toEqual([0, 200000, 400000, 600000]);
    expect(s.max).toBe("600000.0000");
  });

  test("reaches below zero when a figure is negative", () => {
    const s = yScale(["-12000.0000", "30500.0000"]);
    expect(Number(s.min)).toBeLessThan(-12000);
    expect(s.ticks).toContain("0.0000");
    expect(Number(s.max)).toBeGreaterThanOrEqual(30500);
    expect(s.ticks.length).toBeGreaterThanOrEqual(4);
    expect(s.ticks.length).toBeLessThanOrEqual(6);
  });

  test("a step of 2.5 when it fits better than 5", () => {
    expect(yScale(["9000.0000"]).ticks.map(Number)).toEqual([
      0, 2500, 5000, 7500, 10000,
    ]);
  });

  test("nothing but zeros still draws a scale", () => {
    const s = yScale(["0.0000", "0.0000"]);
    expect(s.min).toBe("0.0000");
    expect(Number(s.max)).toBeGreaterThan(0);
  });
});

describe("labelStep", () => {
  test("the smallest of 1, 2, 3, 6 and 12 months keeping labels 48px apart", () => {
    expect(labelStep(60, 10)).toBe(1);
    expect(labelStep(30, 10)).toBe(2);
    expect(labelStep(20, 10)).toBe(3);
    expect(labelStep(10, 10)).toBe(6);
    expect(labelStep(5, 10)).toBe(12);
  });

  test("Januaries only from 37 points", () => {
    expect(labelStep(60, 37)).toBe(12);
  });
});

describe("xLabels", () => {
  const ends = (from: string, count: number) => {
    const out: string[] = [];
    let [y, m] = from.split("-").map(Number) as [number, number];
    for (let i = 0; i < count; i++) {
      out.push(monthEnd(`${y}-${String(m).padStart(2, "0")}-01`));
      m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
    }
    return out;
  };

  test("every month end, then Today; the first and January carry their year", () => {
    const days = [...ends("2025-11", 3), "2026-02-10"];
    expect(xLabels(days, 80)).toEqual([
      { index: 0, today: false, year: true },
      { index: 1, today: false, year: false },
      { index: 2, today: false, year: true },
      { index: 3, today: true, year: false },
    ]);
  });

  test("thinned to every third month, aligned on January", () => {
    const days = [...ends("2025-05", 12), "2026-05-10"];
    const labelled = xLabels(days, 20)
      .filter((l) => !l.today)
      .map((l) => days[l.index]!.slice(0, 7));
    // April is one slot (20px) before Today: dropped.
    expect(labelled).toEqual(["2025-07", "2025-10", "2026-01"]);
  });

  test("drops a month label within 48px of Today", () => {
    // Every other month: July and September; September is 30px before Today.
    const days = [...ends("2026-06", 4), "2026-10-10"];
    expect(xLabels(days, 30)).toEqual([
      { index: 1, today: false, year: true },
      { index: 4, today: true, year: false },
    ]);
  });
});

test("monthEnd is the month's last day", () => {
  expect(monthEnd("2026-11-10")).toBe("2026-11-30");
  expect(monthEnd("2028-02-03")).toBe("2028-02-29");
});
