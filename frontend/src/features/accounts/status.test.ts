import { balanceDisplayedAt } from "./status";

test("a bank account shows when its balance was last confirmed, not when it last changed", () => {
  const recent = "2026-09-14T11:56:00Z";
  const old = "2026-09-01T00:00:00Z";
  expect(
    balanceDisplayedAt(
      { kind: "bank", last_synced_at: recent },
      { captured_at: old },
    ),
  ).toBe(recent);
});

test("a manual account shows when its balance was set, even if it also carries a last_synced_at", () => {
  // Manual accounts aren't synced by a bank, but nothing stops `last_synced_at` from being
  // set (or later becoming non-null) independently - `captured_at` must win regardless, or
  // this is indistinguishable from the bank branch by accident.
  const capturedAt = "2026-09-12T00:00:00Z";
  const unrelatedSyncedAt = "2026-09-14T11:56:00Z";
  expect(
    balanceDisplayedAt(
      { kind: "manual", last_synced_at: unrelatedSyncedAt },
      { captured_at: capturedAt },
    ),
  ).toBe(capturedAt);
});

test("a bank account with no last_synced_at falls back to when the balance was captured", () => {
  const capturedAt = "2026-09-12T00:00:00Z";
  expect(
    balanceDisplayedAt(
      { kind: "bank", last_synced_at: null },
      { captured_at: capturedAt },
    ),
  ).toBe(capturedAt);
});
