import i18n from "@/shared/i18n";
import { summarise, syncAllBlock } from "./syncSummary";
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

test("Sync all is blocked only when no bank account can sync now, and says why", () => {
  expect(syncAllBlock([bank({})])).toBeNull();
  expect(
    syncAllBlock([bank({ last_sync_status: "rate_limited" }), bank({})]),
  ).toBeNull();
  expect(syncAllBlock([bank({ connection_status: "expired" })])).toBe(
    "reconnect",
  );
  expect(syncAllBlock([bank({ last_sync_status: "rate_limited" })])).toBe(
    "rateLimited",
  );
  expect(
    syncAllBlock([
      bank({ connection_status: "failed" }),
      bank({ last_sync_status: "rate_limited" }),
    ]),
  ).toBe("mixed");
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
