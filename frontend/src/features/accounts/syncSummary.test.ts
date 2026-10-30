import i18n from "@/shared/i18n";
import { summarise, syncableAccounts, syncAllBlock } from "./syncSummary";
import type { Account } from "./useAccounts";

const t = i18n.t.bind(i18n);

const bank = (over: Partial<Account>) =>
  ({
    id: "a",
    kind: "bank",
    connection_status: "active",
    last_sync_status: "ok",
    archived_at: null,
    ...over,
  }) as Account;

const kraken = (over: Partial<Account>) =>
  bank({ id: "k", kind: "exchange", connection_id: null, ...over });

test("Sync all is blocked only when no bank account can sync now, and says why", () => {
  expect(syncAllBlock([bank({})])).toBeNull();
  expect(
    syncAllBlock([bank({ last_sync_status: "rate_limited" }), bank({})]),
  ).toBeNull();
  expect(syncAllBlock([bank({ connection_status: "expired" })])).toEqual({
    bank: "reconnect",
    replaceKey: false,
  });
  expect(syncAllBlock([bank({ last_sync_status: "rate_limited" })])).toEqual({
    bank: "rateLimited",
    replaceKey: false,
  });
  expect(
    syncAllBlock([
      bank({ connection_status: "failed" }),
      bank({ last_sync_status: "rate_limited" }),
    ]),
  ).toEqual({ bank: "mixed", replaceKey: false });
});

test("Kraken can always sync while its key stands, and waits for Replace key once refused", () => {
  // A Kraken key unblocks Sync all even with every bank waiting; its rate limit is retried.
  expect(
    syncAllBlock([bank({ connection_status: "expired" }), kraken({})]),
  ).toBeNull();
  expect(
    syncAllBlock([kraken({ last_sync_status: "rate_limited" })]),
  ).toBeNull();
  // A refused key is skipped by the server (Ruling 105): never counted as able to sync.
  expect(syncAllBlock([kraken({ connection_status: "failed" })])).toEqual({
    bank: null,
    replaceKey: true,
  });
  expect(
    syncAllBlock([
      bank({ connection_status: "expired" }),
      kraken({ connection_status: "failed" }),
    ]),
  ).toEqual({ bank: "reconnect", replaceKey: true });
  // Disconnected, it isn't Sync all's at all.
  expect(syncableAccounts([kraken({ connection_status: "revoked" })])).toEqual(
    [],
  );
});

test("a Kraken run says no transactions, and its problems are Kraken's, never the bank's", () => {
  const only = summarise(
    [{ kind: "done", name: "Kraken", created: 0, exchange: true }],
    [],
    t,
    "en",
  );
  expect(only).toEqual({ kind: "success", message: "Synced 1 account." });
  const mixed = summarise(
    [
      { kind: "done", name: "Joint", created: 2 },
      { kind: "done", name: "Kraken", created: 0, exchange: true },
      {
        kind: "failed",
        name: "Kraken 2",
        status: "credentials",
        exchange: true,
      },
      {
        kind: "failed",
        name: "Kraken 3",
        status: "rate_limited",
        exchange: true,
      },
      { kind: "failed", name: "Kraken 4", status: "error", exchange: true },
    ],
    [{ name: "Kraken 5", reason: "replace_key" }],
    t,
    "en",
  );
  expect(mixed.kind).toBe("error");
  expect(mixed.message).toBe(
    [
      "Synced 2 accounts · 2 new transactions.",
      "Kraken 4 couldn't fully sync: Error details on its row.",
      "Kraken 3: Kraken is limiting requests. The next automatic sync tries again.",
      "Kraken 2 and Kraken 5: Kraken refused the keys. Use Replace key on their cards, then Sync all again.",
    ].join(" "),
  );
  expect(mixed.message).not.toMatch(/Enable Banking|the bank/);
});

test("failures of one kind are named together, each kind with its own next step", () => {
  const out = summarise(
    [
      { kind: "done", name: "Joint", created: 1 },
      { kind: "failed", name: "Savings", status: "error" },
      { kind: "failed", name: "Holiday", status: "error" },
      { kind: "failed", name: "Card", status: "consent_expired" },
    ],
    [],
    t,
    "en",
  );
  expect(out.kind).toBe("error");
  expect(out.message).toBe(
    "Synced 1 account · 1 new transaction. " +
      "Savings and Holiday couldn't sync: open Error details on their rows to see what the bank said, then Sync all again. " +
      "Card: the bank's consent has ended. Reconnect the bank on its card, then Sync all again.",
  );
});

test("only waiting, nothing failed: information, not an error", () => {
  const out = summarise(
    [{ kind: "done", name: "Joint", created: 0 }],
    [{ name: "Savings", reason: "reconnect" }],
    t,
    "en",
  );
  expect(out.kind).toBe("info");
  expect(out.message).toMatch(
    /^Synced 1 account · nothing new\. Skipped Savings: /,
  );
});

test("Enable Banking not set up, while another run synced, isn't called 'Nothing synced'", () => {
  const out = summarise(
    [
      { kind: "done", name: "Joint", created: 0 },
      { kind: "problem", name: "Savings", detail: "No application ID" },
    ],
    [],
    t,
    "en",
  );
  expect(out.message).not.toMatch(/Nothing synced/);
  expect(out.message).toBe(
    "Synced 1 account · nothing new. Savings couldn't sync: No application ID. Finish setting up Enable Banking in Admin → Integrations, then Sync all again.",
  );
});

test("with nothing else synced, Enable Banking not set up still says nothing synced", () => {
  const out = summarise(
    [{ kind: "problem", name: "Savings", detail: "No application ID" }],
    [],
    t,
    "en",
  );
  expect(out.message).toMatch(/^Nothing synced: No application ID\. /);
});
