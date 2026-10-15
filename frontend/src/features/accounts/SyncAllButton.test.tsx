import { renderHook } from "@testing-library/react";
import "@/shared/i18n";
import { useSyncAllBlockedReason } from "./SyncAllButton";
import type { Account } from "./useAccounts";

const bank = (over: Partial<Account>) =>
  ({
    id: "a",
    kind: "bank",
    connection_id: "c1",
    connection_status: "active",
    last_sync_status: "ok",
    archived_at: null,
    ...over,
  }) as Account;

const reason = (accounts: Account[]) =>
  renderHook(() => useSyncAllBlockedReason(accounts)).result.current;

test("the blocked reason speaks of one bank as one bank, and of several as several", () => {
  const limited = { last_sync_status: "rate_limited" };
  expect(reason([bank({ ...limited }), bank({ id: "b", ...limited })])).toMatch(
    /the bank is limiting requests/,
  );
  expect(
    reason([
      bank({ ...limited }),
      bank({ id: "b", connection_id: "c2", ...limited }),
    ]),
  ).toMatch(/the banks are limiting requests/);
  expect(reason([bank({ connection_status: "expired" })])).toMatch(
    /Reconnect on the bank's card/,
  );
  expect(
    reason([
      bank({ connection_status: "expired" }),
      bank({ id: "b", connection_id: "c2", connection_status: "expired" }),
    ]),
  ).toMatch(/Reconnect on each bank's card/);
  // Mixed causes: neutral wording, true for one bank or several.
  const mixed = reason([
    bank({ connection_status: "expired" }),
    bank({ id: "b", connection_id: "c2", ...limited }),
  ]);
  expect(mixed).not.toMatch(/the banks/);
});
