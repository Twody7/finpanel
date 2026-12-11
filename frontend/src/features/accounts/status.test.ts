import { balanceDisplayedAt, retryPending } from "./status";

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

import { syncTone, visibleConnections } from "./status";
import type { Account, Connection } from "./useAccounts";

test("a disconnected account is neither paused nor failed, whatever its last sync said", () => {
  const a = {
    kind: "bank",
    connection_status: "revoked",
    last_synced_at: "2026-09-01T00:00:00Z",
    last_sync_status: "consent_expired",
  } as Account;
  expect(syncTone(a)).toBe("disconnected");
});

test("a revoked connection with no active accounts is not shown, others always are", () => {
  const conn = (id: string, status: string) => ({ id, status }) as Connection;
  const acct = (connection_id: string) => ({ connection_id }) as Account;
  const shown = visibleConnections(
    [conn("c1", "revoked"), conn("c2", "revoked"), conn("c3", "active")],
    [acct("c2")],
  );
  expect(shown.map((c) => c.id)).toEqual(["c2", "c3"]);
});

test("a retry is pending until its time is more than two minutes gone", () => {
  const now = new Date("2026-11-20T05:45:00Z");
  expect(retryPending(null, now)).toBe(false);
  expect(retryPending(undefined, now)).toBe(false);
  expect(retryPending("2026-11-20T05:55:00Z", now)).toBe(true);
  // Due now, or a moment ago: the worker is on it.
  expect(retryPending("2026-11-20T05:44:00Z", now)).toBe(true);
  // Long past: the try was cut short, and nothing says when the next one is.
  expect(retryPending("2026-11-20T05:42:59Z", now)).toBe(false);
});
