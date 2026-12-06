import { trackerHref } from "./api";
import type { Tracker } from "./api";

const tracker = (
  id: string,
  sort_order: number,
  archived_at: string | null = null,
) => ({ id, name: id, sort_order, archived_at }) as Tracker;
const all = [
  tracker("t2", 2),
  tracker("t1", 1),
  tracker("t3", 0, "2026-01-01T00:00:00Z"),
];

test("a missing tracker's page goes to the first active one by order", () => {
  expect(trackerHref(all, null)).toBe("/trackers/t1");
});

test("the last-viewed tracker wins while it is active", () => {
  expect(trackerHref(all, "t2")).toBe("/trackers/t2");
});

test("an archived last-viewed tracker is ignored, and none active gives nothing", () => {
  expect(trackerHref(all, "t3")).toBe("/trackers/t1");
  expect(trackerHref([all[2]!], null)).toBeNull();
});
