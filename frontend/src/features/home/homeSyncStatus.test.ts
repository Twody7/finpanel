import type { Account } from "@/features/accounts/useAccounts";
import type { SyncRowState } from "@/features/accounts/useSyncTracking";
import { homeSyncStatus, type SyncSource } from "./homeSyncStatus";

const NOW = Date.parse("2026-10-15T12:00:00Z");
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const bank = (over: Partial<Account> = {}) =>
  ({
    id: "a1",
    kind: "bank",
    connection_id: "c1",
    connection_status: "active",
    display_name: "Joint",
    archived_at: null,
    sync_interval_hours: 6,
    last_synced_at: ago(10 * MIN),
    last_sync_status: "ok",
    ...over,
  }) as Account;

const manual = (over: Partial<Account> = {}) =>
  bank({
    id: "m1",
    kind: "manual",
    connection_id: null,
    connection_status: null,
    display_name: "Wallet",
    last_synced_at: null,
    last_sync_status: null,
    ...over,
  });

const idle: SyncSource = {
  busy: false,
  state: () => undefined,
  failed: () => null,
};
const tracking = (
  states: Record<string, SyncRowState>,
  over: Partial<SyncSource> = {},
): SyncSource => ({ ...idle, state: (id) => states[id], ...over });

test("no row when nothing the figure depends on can sync: no account, manual only, disconnected", () => {
  expect(homeSyncStatus([], idle, NOW)).toBeNull();
  expect(homeSyncStatus([manual()], idle, NOW)).toBeNull();
  expect(
    homeSyncStatus([bank({ connection_status: "revoked" })], idle, NOW),
  ).toBeNull();
  expect(
    homeSyncStatus([bank({ archived_at: ago(HOUR) })], idle, NOW),
  ).toBeNull();
});

test("fresh: the oldest sync among the bank accounts, manual ones left out", () => {
  const status = homeSyncStatus(
    [
      bank({ last_synced_at: ago(5 * MIN) }),
      bank({ id: "a2", last_synced_at: ago(40 * MIN) }),
      manual(),
    ],
    idle,
    NOW,
  );
  expect(status).toMatchObject({
    kind: "fresh",
    at: ago(40 * MIN),
    blocked: false,
  });
});

test("no sync yet when any of them has never synced", () => {
  expect(
    homeSyncStatus(
      [bank(), bank({ id: "a2", last_synced_at: null })],
      idle,
      NOW,
    ),
  ).toMatchObject({ kind: "none", at: null });
});

test("stale only past that account's interval plus 90 minutes", () => {
  // The scheduler checks hourly, so a healthy account syncs every interval + up to an hour.
  const edge = 6 * HOUR + 90 * MIN;
  expect(
    homeSyncStatus([bank({ last_synced_at: ago(edge) })], idle, NOW)?.kind,
  ).toBe("fresh");
  expect(
    homeSyncStatus([bank({ last_synced_at: ago(edge + 1) })], idle, NOW)?.kind,
  ).toBe("stale");
  // Each account by its own interval: a 1-hour account 3 hours old is overdue, a 6-hour one
  // 4 hours old is not; the time shown is the overdue one's, which explains the warning.
  expect(
    homeSyncStatus(
      [
        bank({ last_synced_at: ago(4 * HOUR) }),
        bank({
          id: "a2",
          sync_interval_hours: 1,
          last_synced_at: ago(3 * HOUR),
        }),
      ],
      idle,
      NOW,
    ),
  ).toMatchObject({ kind: "stale", at: ago(3 * HOUR) });
});

test("syncing wins over everything, from the batch or from a row still polling", () => {
  const accounts = [bank({ connection_status: "expired" })];
  expect(homeSyncStatus(accounts, { ...idle, busy: true }, NOW)?.kind).toBe(
    "syncing",
  );
  expect(
    homeSyncStatus([bank()], tracking({ a1: { phase: "polling" } }), NOW)?.kind,
  ).toBe("syncing");
});

test("just synced sums the new entries of the accounts that synced", () => {
  expect(
    homeSyncStatus(
      [bank(), bank({ id: "a2" })],
      tracking({
        a1: { phase: "done", created: 2 },
        a2: { phase: "done", created: 1 },
      }),
      NOW,
    ),
  ).toMatchObject({ kind: "justSynced", created: 3 });
});

test("an account whose run just succeeded is not held to the status it had before", () => {
  // The accounts list is refetched after the run: until then it still says rate-limited.
  expect(
    homeSyncStatus(
      [bank({ last_sync_status: "rate_limited" })],
      tracking({ a1: { phase: "done", created: 0 } }),
      NOW,
    ),
  ).toMatchObject({ kind: "justSynced", created: 0 });
});

test("reconnect names the accounts behind an ended consent; blocked only when all are", () => {
  const one = homeSyncStatus(
    [
      bank({ connection_status: "expired" }),
      bank({ id: "a2", display_name: "Daily" }),
    ],
    idle,
    NOW,
  );
  expect(one).toMatchObject({
    kind: "reconnect",
    names: ["Joint"],
    blocked: false,
  });
  expect(
    homeSyncStatus([bank({ connection_status: "expired" })], idle, NOW),
  ).toMatchObject({ kind: "reconnect", blocked: true });
});

test("rate-limited keeps the time; blocked only when every account waits", () => {
  const limited = { last_sync_status: "rate_limited" };
  expect(
    homeSyncStatus([bank(limited), bank({ id: "a2" })], idle, NOW),
  ).toMatchObject({ kind: "rateLimited", blocked: false, at: ago(10 * MIN) });
  expect(
    homeSyncStatus(
      [bank(limited), bank({ id: "a2", connection_status: "expired" })],
      idle,
      NOW,
    ),
  ).toMatchObject({ blocked: true });
});

test("failed: the bank's error, or a run that crashed; never blocks", () => {
  expect(
    homeSyncStatus(
      [
        bank({ last_sync_status: "error" }),
        bank({ id: "a2", display_name: "Daily" }),
      ],
      idle,
      NOW,
    ),
  ).toMatchObject({ kind: "failed", names: ["Joint"], blocked: false });
  expect(
    homeSyncStatus(
      [bank()],
      { ...idle, failed: (id) => (id === "a1" ? NOW - MIN : null) },
      NOW,
    ),
  ).toMatchObject({ kind: "failed", names: ["Joint"] });
});

test("a crash or a not-configured run is history once a later sync of that account succeeded", () => {
  const synced = bank({ last_synced_at: ago(5 * MIN) });
  expect(
    homeSyncStatus([synced], { ...idle, failed: () => NOW - 10 * MIN }, NOW)
      ?.kind,
  ).toBe("fresh");
  expect(
    homeSyncStatus(
      [synced],
      tracking({
        a1: { phase: "problem", detail: "x", resolvedAt: NOW - 10 * MIN },
      }),
      NOW,
    )?.kind,
  ).toBe("fresh");
});

test("not configured carries the run's detail", () => {
  expect(
    homeSyncStatus(
      [bank()],
      tracking({
        a1: { phase: "problem", detail: "No application ID.", resolvedAt: NOW },
      }),
      NOW,
    ),
  ).toMatchObject({ kind: "notConfigured", detail: "No application ID." });
});

test("priority: reconnect, rate-limited, failed, not configured, just synced, stale", () => {
  const old = ago(24 * HOUR);
  const accounts = [
    bank({ id: "r", connection_status: "expired", last_synced_at: old }),
    bank({ id: "l", last_sync_status: "rate_limited", last_synced_at: old }),
    bank({ id: "f", last_sync_status: "error", last_synced_at: old }),
    bank({ id: "p", last_synced_at: old }),
    bank({ id: "d", last_synced_at: old }),
  ];
  const states = tracking({
    p: { phase: "problem", detail: "x", resolvedAt: NOW },
    d: { phase: "done", created: 1 },
  });
  const order: string[] = [];
  let rest = accounts;
  for (;;) {
    const status = homeSyncStatus(rest, states, NOW);
    if (!status) break;
    order.push(status.kind);
    rest = rest.slice(1);
  }
  expect(order).toEqual([
    "reconnect",
    "rateLimited",
    "failed",
    "notConfigured",
    "justSynced",
  ]);
  expect(homeSyncStatus([bank({ last_synced_at: old })], idle, NOW)?.kind).toBe(
    "stale",
  );
});
