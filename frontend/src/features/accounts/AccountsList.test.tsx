import {
  act,
  render,
  screen,
  waitFor,
  waitForElementToBeRemoved,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { TestProviders } from "@/test/providers";
import { coinLine, overviewFixture } from "@/features/investments/fixtures";
import { delay } from "msw";
import { server, http, HttpResponse } from "@/test/server";
import type { PlanAccount } from "@/features/plan/api";
import { planAccountFixture, settingsFixture } from "@/features/plan/fixtures";
import { tracker } from "@/features/trackers/fixtures";
import { AccountsList } from "./AccountsList";
import { useSyncTracking } from "./useSyncTracking";

/** A wallet's worth line: its figure sits in a span of its own, so the line is matched whole. */
const holdsLine = (_: string, el: Element | null) =>
  !!el?.classList.contains("whitespace-nowrap") &&
  /^Holds .* in investments$/.test(el.textContent ?? "");

const bankAccount = {
  id: "a1",
  kind: "bank",
  connection_id: "c1",
  aspsp_name: "Mock ASPSP",
  connection_status: "active",
  display_name: "Current account",
  provider_name: "Conta a ordem",
  product: "Current",
  iban_tail: "4821",
  currency: "EUR",
  manual_kind: null,
  in_expenses: true,
  sync_interval_hours: 6,
  history_days: 90,
  // Deliberately different from the balance's own `captured_at`: the account synced a few
  // minutes ago and found the same balance again (last written days back), so a row that
  // regresses to reading `captured_at` instead of `last_synced_at` would say "days ago" here
  // instead of "minutes ago" - see "shows when its balance was last confirmed" below.
  last_synced_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  last_sync_status: "ok",
  last_sync_error: null,
  archived_at: null,
  transaction_count: 1204,
  balance: {
    amount: "2480.1500",
    currency: "EUR",
    balance_type: "CLBD",
    reference_date: "2026-09-14",
    source: "provider",
    captured_at: new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString(),
  },
};

const connection = {
  id: "c1",
  aspsp_name: "Mock ASPSP",
  aspsp_country: "PT",
  status: "active",
  // Far enough ahead that the "access ends soon" alert never shows, whatever day this runs.
  valid_until: new Date(Date.now() + 60 * 24 * 3600 * 1000).toISOString(),
  authorized_at: "2026-09-14T10:00:00Z",
  account_count: 1,
  last_error: null,
};

function show(accounts: unknown[], connections: unknown[]) {
  server.use(
    http.get("/api/v1/accounts", () => HttpResponse.json(accounts)),
    http.get("/api/v1/banking/connections", () =>
      HttpResponse.json(connections),
    ),
  );
  render(<AccountsList onManage={() => {}} highlightConnectionId={null} />, {
    wrapper: TestProviders,
  });
}

function jobRun(overrides: Record<string, unknown> = {}) {
  return {
    id: "run1",
    job_name: "banking.sync_accounts",
    status: "success",
    created_at: "2026-09-14T12:00:00Z",
    started_at: "2026-09-14T12:00:00Z",
    finished_at: "2026-09-14T12:00:05Z",
    error: null,
    metadata: {
      status: "ok",
      expired: 0,
      synced: 1,
      created: 0,
      updated: 0,
      removed: 0,
      failures: [],
      account_id: "a1",
    },
    payload: { account_id: "a1" },
    ...overrides,
  };
}

/** The list with a host's tracking, as the Accounts tab gives it, and a stand-in for its
 * Sync all that starts tracking run1 for the one account. */
function Tracked() {
  const tracking = useSyncTracking();
  return (
    <>
      <button
        type="button"
        onClick={() =>
          tracking.start(
            [{ accountId: "a1", runId: "run1", name: "Current account" }],
            [],
          )
        }
      >
        Start tracking
      </button>
      <AccountsList
        onManage={() => {}}
        highlightConnectionId={null}
        tracking={tracking}
      />
    </>
  );
}

/** `show()` plus the job-run endpoint, for the row-state tests below. */
function showSyncable(runResponse: () => ReturnType<typeof jobRun>) {
  server.use(
    http.get("/api/v1/accounts", () => HttpResponse.json([bankAccount])),
    http.get("/api/v1/banking/connections", () =>
      HttpResponse.json([connection]),
    ),
    // A small, deterministic gap between the POST resolving (which starts tracking) and the
    // first job-run poll resolving: without it MSW can settle the whole pending -> resolved
    // cycle inside a single microtask flush, so "Syncing" never survives long enough for a
    // test to observe the transition.
    http.get("/api/v1/jobs/runs/:id", async () => {
      await delay(20);
      return HttpResponse.json(runResponse());
    }),
  );
  render(<Tracked />, { wrapper: TestProviders });
}

/** The tracked account's row: the batch's toast says some of the same words. */
const trackedRow = () => screen.getByRole("row", { name: /current account/i });

async function startSync(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByText("Current account");
  await user.click(screen.getByRole("button", { name: "Start tracking" }));
}

test("sync: a queued or running sync says Syncing in the row's status, with no trailing dots", async () => {
  showSyncable(() => jobRun({ status: "running" }));
  await startSync(userEvent.setup());
  const status = await screen.findByText(/syncing/i);
  expect(status).toHaveTextContent(/^Syncing$/);
  expect(status.closest('[role="cell"]')).toBeInTheDocument();
});

test("sync: a clean success shows the new-transaction count", async () => {
  showSyncable(() =>
    jobRun({
      status: "success",
      metadata: {
        status: "ok",
        expired: 0,
        synced: 1,
        created: 12,
        updated: 3,
        removed: 0,
        failures: [],
        account_id: "a1",
      },
    }),
  );
  await startSync(userEvent.setup());

  expect(
    await within(trackedRow()).findByText(/12 new transactions/i),
  ).toBeInTheDocument();
});

test("sync: no new transactions says so instead of going quiet", async () => {
  showSyncable(() =>
    jobRun({
      status: "success",
      metadata: {
        status: "ok",
        expired: 0,
        synced: 1,
        created: 0,
        updated: 0,
        removed: 0,
        failures: [],
        account_id: "a1",
      },
    }),
  );
  const user = userEvent.setup();
  await startSync(user);

  expect(
    await within(trackedRow()).findByText(/nothing new/i),
  ).toBeInTheDocument();
});

test("sync: a rate-limited account never claims a clean success", async () => {
  showSyncable(() =>
    jobRun({
      status: "success",
      metadata: {
        status: "ok",
        expired: 0,
        synced: 1,
        created: 0,
        updated: 0,
        removed: 0,
        failures: [{ account_id: "a1", status: "rate_limited" }],
        account_id: "a1",
      },
    }),
  );
  const user = userEvent.setup();
  await startSync(user);

  // There is no positive state to await here - a rate-limited run reverts to idle silently -
  // so anchor on the transition instead: wait for the run to start, then for it to resolve,
  // then assert neither success phrasing ever appeared. "0 new transactions" would have
  // presented a rate-limited account as a non-event.
  expect(await within(trackedRow()).findByText(/syncing/i)).toBeInTheDocument();
  await waitForElementToBeRemoved(() =>
    within(trackedRow()).queryByText(/syncing/i),
  );
  expect(
    within(trackedRow()).queryByText(/new transactions?/i),
  ).not.toBeInTheDocument();
  expect(
    within(trackedRow()).queryByText(/nothing new/i),
  ).not.toBeInTheDocument();
});

test("sync: the new-transaction count decays to the normal relative time after ~20s", async () => {
  showSyncable(() =>
    jobRun({
      status: "success",
      metadata: {
        status: "ok",
        expired: 0,
        synced: 1,
        created: 5,
        updated: 0,
        removed: 0,
        failures: [],
        account_id: "a1",
      },
    }),
  );
  // `shouldAdvanceTime: true` keeps the fake clock tied to real elapsed time (so MSW's fetch
  // resolution and react-query's `refetchInterval` keep working) while still letting
  // `advanceTimersByTime` fast-forward the plain `setTimeout` the decay is scheduled against,
  // rather than sleeping ~21 real seconds per run of this file. It has to be enabled before
  // the click: that `setTimeout` is scheduled the moment the run resolves, and a timer
  // created against the real clock stays outside the fake one's control even once enabled.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await startSync(user);
    expect(
      await within(trackedRow()).findByText(/5 new transactions/i),
    ).toBeInTheDocument();

    await act(() => vi.advanceTimersByTime(21_000));
    await waitFor(() =>
      expect(
        within(trackedRow()).queryByText(/5 new transactions/i),
      ).not.toBeInTheDocument(),
    );
    // Falls back to the row's normal relative-time status, not to nothing.
    expect(
      await within(trackedRow()).findByText(/synced/i),
    ).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

// A StrictMode double-toast regression is covered in useSyncTracking.test.tsx, not here:
// ToastProvider already collapses two toasts with the same kind/message into one, so a
// UI-level render test can't tell a call-`push`-twice bug apart from a call-`push`-once one
// - only asserting on the call count of a mocked `push` can.

test("a healthy account shows its balance and no badge at all", async () => {
  show([bankAccount], [connection]);
  const row = (await screen.findByText("Current account")).closest<HTMLElement>(
    '[role="row"]',
  )!;
  expect(within(row).getByText(/2,480\.15/)).toBeInTheDocument();
  // The masked tail is what tells two "Current account" rows apart.
  expect(within(row).getByText(/4821/)).toBeInTheDocument();
  expect(within(row).getByText(/synced/i)).toBeInTheDocument();
  // A column of green OK badges is noise, and noise hides the one badge that matters.
  expect(within(row).queryByText(/^ok$/i)).not.toBeInTheDocument();
});

test("a bank account's row says once, in its status, when its balance was last confirmed", async () => {
  // `bankAccount` sets `last_synced_at` (minutes ago) and the balance's `captured_at` (days
  // ago) apart, so a row that read the wrong one can't hide behind the two being equal.
  show([bankAccount], [connection]);
  const row = (await screen.findByText("Current account")).closest<HTMLElement>(
    '[role="row"]',
  )!;
  const balanceCell = within(row)
    .getByText(/2,480\.15/)
    .closest<HTMLElement>('[role="cell"]')!;
  // The balance's age is the sync's time: said in the status, never again beside the amount.
  expect(within(balanceCell).queryByText(/ago/i)).not.toBeInTheDocument();
  expect(balanceCell.querySelector("time")).toBeNull();
  const statusCell = within(row)
    .getByText(/synced/i)
    .closest<HTMLElement>('[role="cell"]')!;
  expect(statusCell).toHaveTextContent(/synced 5 minutes ago/i);
  expect(within(row).getAllByText(/ago/i)).toHaveLength(1);
  expect(within(row).queryByText(/days? ago/i)).not.toBeInTheDocument();
});

test("a manual account says when it was updated once, in its status", async () => {
  show(
    [
      {
        ...bankAccount,
        id: "m1",
        kind: "manual",
        connection_id: null,
        aspsp_name: null,
        display_name: "Cash box",
        iban_tail: null,
        manual_kind: "cash",
        last_sync_status: null,
        last_synced_at: null,
        balance: {
          ...bankAccount.balance,
          source: "manual",
          balance_type: "manual",
        },
      },
    ],
    [],
  );
  const row = await rowOf("Cash box");
  expect(within(row).getAllByText(/ago/i)).toHaveLength(1);
  expect(within(row).getByText(/updated/i)).toHaveTextContent(
    /manual · updated 3 days ago/i,
  );
});

test.each([
  ["rate-limited", "rate_limited", /rate-limited/i],
  ["paused", "consent_expired", /paused/i],
])(
  "a %s row still says when it last synced, now that the balance doesn't",
  async (_label, status, badge) => {
    show([{ ...bankAccount, last_sync_status: status }], [connection]);
    const row = await rowOf("Current account");
    const statusCell = within(row)
      .getByText(badge)
      .closest<HTMLElement>('[role="cell"]')!;
    expect(statusCell).toHaveTextContent(/last synced 5 minutes ago/i);
    expect(within(row).getAllByText(/ago/i)).toHaveLength(1);
  },
);

test("a failed sync shows its badge and stale time, and its error behind an Error details button", async () => {
  show(
    [
      {
        ...bankAccount,
        last_sync_status: "error",
        last_sync_error: "ASPSP said no",
      },
    ],
    [connection],
  );
  const row = await rowOf("Current account");
  const failed = within(row).getByText("Failed");
  expect(failed.closest('[role="cell"]')).toHaveTextContent(
    /stale since 5 minutes ago/i,
  );
  // Named per account, like Settings at the end of the row.
  const details = within(row).getByRole("button", {
    name: "Error details: Current account",
  });
  expect(details).toHaveAttribute("title", "Error details: Current account");
  expect(details).toHaveAttribute("aria-expanded", "false");
  expect(details.querySelector("svg.lucide-info")).not.toBeNull();
  expect(within(row).queryByText("ASPSP said no")).not.toBeInTheDocument();
  await userEvent.setup().click(details);
  expect(details).toHaveAttribute("aria-expanded", "true");
  // Open looks different from closed, not only to assistive tech.
  expect(details.querySelector("svg.lucide-info")).toBeNull();
  expect(details.querySelector("svg.lucide-chevron-up")).not.toBeNull();
  const error = within(row).getByText("ASPSP said no");
  expect(details).toHaveAttribute("aria-controls", error.id);
  expect(error.id).not.toBe("");
  // It opens inside the status cell, below, and scrolls rather than grows without end; a
  // keyboard reaches the scroller, which says what it holds.
  expect(error.closest('[role="cell"]')).toBe(details.closest('[role="cell"]'));
  expect(error).toHaveClass("max-h-40", "overflow-y-auto", "break-words");
  expect(error).toHaveAttribute("tabindex", "0");
  expect(
    within(row).getByRole("group", { name: "Error details: Current account" }),
  ).toBe(error);
  await userEvent.setup().click(details);
  expect(within(row).queryByText("ASPSP said no")).not.toBeInTheDocument();
  expect(details).not.toHaveAttribute("aria-controls");
});

test("the row's cells run account, balance, status, actions", async () => {
  show([bankAccount], [connection]);
  const row = await rowOf("Current account");
  const cells = within(row).getAllByRole("cell");
  expect(cells).toHaveLength(4);
  expect(cells[0]).toHaveTextContent("Current account");
  expect(cells[1]).toHaveTextContent(/2,480\.15/);
  expect(cells[2]).toHaveTextContent(/synced/i);
  expect(
    within(cells[3]!)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label")),
  ).toEqual(["Settings for Current account"]);
});

test("the layout follows the card's width, not the window's: one line from 70rem, stacked below", async () => {
  // jsdom computes no layout; this only pins the container-query classes the browser uses.
  show([bankAccount], [connection]);
  const table = await screen.findByRole("table", { name: "Mock ASPSP" });
  expect(table).toHaveClass("[container-type:inline-size]");
  const body = within(table).getAllByRole("rowgroup")[1]!;
  expect(body).toHaveClass(
    "[@container(min-width:70rem)]:grid",
    "[@container(min-width:70rem)]:grid-cols-[minmax(12rem,28rem)_minmax(min-content,1fr)_auto_15rem_auto]",
  );
  const row = within(table).getByRole("row", { name: /current account/i });
  expect(row).toHaveClass(
    "[grid-template-areas:'id_bal'_'status_actions']",
    "[@container(min-width:70rem)]:col-span-full",
    "[@container(min-width:70rem)]:grid-cols-subgrid",
    "[@container(min-width:70rem)]:[grid-template-areas:none]",
  );
  for (const cell of within(row).getAllByRole("cell").slice(1)) {
    expect(cell).toHaveClass("[@container(min-width:70rem)]:[grid-area:auto]");
  }
  expect(within(row).getAllByRole("cell")[0]).toHaveClass(
    "[@container(min-width:70rem)]:grid-cols-subgrid",
  );
});

test("a long name and bank's name truncate with their full text on hover; the account number never does", async () => {
  show([bankAccount], [connection]);
  const row = await rowOf("Current account");
  expect(within(row).getByText("Current account")).toHaveAttribute(
    "title",
    "Current account",
  );
  const bank = within(row).getByText("Bank’s name: Conta a ordem");
  expect(bank).toHaveAttribute("title", "Bank’s name: Conta a ordem");
  expect(bank).toHaveClass("[@container(min-width:70rem)]:truncate");
  // jsdom computes no layout; this pins what makes the name keep every letter while any of
  // the bank's name shows: on one line the bank's name starts from nothing and grows into
  // the space left, up to its own width, so it is the only thing that gives way.
  expect(bank).toHaveClass(
    "min-w-0",
    "[@container(min-width:70rem)]:basis-0",
    "[@container(min-width:70rem)]:grow",
    "[@container(min-width:70rem)]:max-w-fit",
  );
  expect(bank).not.toHaveClass("[@container(min-width:70rem)]:shrink-[100]");
  expect(within(row).getByText(/4821/)).toHaveClass(
    "shrink-0",
    "whitespace-nowrap",
  );
});

test("a rate-limited account says so on its row", async () => {
  show([{ ...bankAccount, last_sync_status: "rate_limited" }], [connection]);
  const row = (await screen.findByText("Current account")).closest<HTMLElement>(
    '[role="row"]',
  )!;
  expect(within(row).getByText(/rate-limited/i)).toBeInTheDocument();
});

test("an expired consent is stated once on the connection, not on every account", async () => {
  show(
    [
      { ...bankAccount, last_sync_status: "consent_expired" },
      {
        ...bankAccount,
        id: "a2",
        display_name: "Savings",
        iban_tail: "9930",
        last_sync_status: "consent_expired",
      },
    ],
    [{ ...connection, status: "expired", account_count: 2 }],
  );
  expect(await screen.findByText(/expired/i)).toBeInTheDocument();
  // One Reconnect for the consent, not one per account behind it.
  expect(screen.getAllByRole("button", { name: /reconnect/i })).toHaveLength(1);
  expect(screen.getAllByText(/paused/i)).toHaveLength(2);
});

test("a consent expiring soon warns before it breaks", async () => {
  const soon = new Date(Date.now() + 6 * 24 * 3600 * 1000).toISOString();
  show([bankAccount], [{ ...connection, valid_until: soon }]);
  expect(await screen.findByRole("alert")).toHaveTextContent(/6 days/i);
});

test("an account waiting for its first sync says so instead of showing zero", async () => {
  show(
    [
      {
        ...bankAccount,
        balance: null,
        last_synced_at: null,
        last_sync_status: null,
      },
    ],
    [connection],
  );
  const row = (await screen.findByText("Current account")).closest<HTMLElement>(
    '[role="row"]',
  )!;
  expect(within(row).getByText(/waiting for first sync/i)).toBeInTheDocument();
  // 0.00 would be a lie and a dash reads as broken.
  expect(within(row).queryByText("€0.00")).not.toBeInTheDocument();
});

test("manual accounts sit in their own group and never show a sync status", async () => {
  show(
    [
      {
        ...bankAccount,
        id: "m1",
        kind: "manual",
        connection_id: null,
        aspsp_name: null,
        // Deliberately not the same string as any translated manual-kind label, so a
        // regression that renders the raw "broker_cash" slug can't hide behind a coincidence.
        display_name: "IBKR cash",
        iban_tail: null,
        manual_kind: "broker_cash",
        last_sync_status: null,
        last_synced_at: null,
        transaction_count: 0,
        balance: {
          ...bankAccount.balance,
          source: "manual",
          balance_type: "manual",
        },
      },
    ],
    [],
  );
  const row = (await screen.findByText("IBKR cash")).closest<HTMLElement>(
    '[role="row"]',
  )!;
  // The raw enum value ("broker_cash") must never reach the screen untranslated.
  expect(within(row).getByText("Cash at a broker")).toBeInTheDocument();
  expect(within(row).getByText(/manual/i)).toBeInTheDocument();
  // An em dash in a status cell reads as broken, not as "not applicable".
  expect(within(row).queryByText("—")).not.toBeInTheDocument();
});

test("a connection that shared no accounts explains why, with exactly one Reconnect", async () => {
  show([], [{ ...connection, account_count: 0 }]);
  expect(
    await screen.findByText(/didn't share any accounts/i),
  ).toBeInTheDocument();
  // The header's Reconnect is the only one; a bespoke empty-row button would double it.
  expect(screen.getAllByRole("button", { name: /reconnect/i })).toHaveLength(1);
});

test("a row shows the name as text, with no rename field; the account's settings rename it", async () => {
  show([bankAccount], [connection]);
  const row = await screen.findByRole("row", { name: /current account/i });
  expect(within(row).queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/^rename/i)).not.toBeInTheDocument();
  expect(within(row).getByText("Current account")).toHaveClass("truncate");
  expect(
    within(row).getByRole("button", { name: "Settings for Current account" }),
  ).toBeInTheDocument();
});

test("a renamed bank account's row says the bank's own name first; one that isn't renamed doesn't", async () => {
  show(
    [
      bankAccount,
      {
        ...bankAccount,
        id: "a2",
        display_name: "Poupanca",
        provider_name: "Poupanca",
        iban_tail: "9001",
      },
    ],
    [{ ...connection, account_count: 2 }],
  );
  const renamed = await screen.findByRole("row", { name: /current account/i });
  const meta = within(renamed).getByText("Bank’s name: Conta a ordem");
  // First on the line, before the account number.
  expect(
    meta.compareDocumentPosition(within(renamed).getByText(/4821/)) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  const plain = screen.getByRole("row", { name: /poupanca/i });
  expect(within(plain).queryByText(/bank’s name/i)).not.toBeInTheDocument();
});

test("a row has no In totals switch: every account counts", async () => {
  show([bankAccount], [connection]);
  const row = (await screen.findByText("Current account")).closest<HTMLElement>(
    '[role="row"]',
  )!;
  expect(within(row).queryByRole("switch")).not.toBeInTheDocument();
  expect(within(row).queryByText(/in totals/i)).not.toBeInTheDocument();
});

test("a lapsing consent says what stops, and its alert holds the one Reconnect", async () => {
  const soon = new Date(Date.now() + 6 * 24 * 3600 * 1000).toISOString();
  show([bankAccount], [{ ...connection, valid_until: soon }]);
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(/balances stop updating/i);
  // The fix sits beside the consequence; the header doesn't repeat it.
  expect(
    within(alert).getByRole("button", { name: /reconnect/i }),
  ).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: /reconnect/i })).toHaveLength(1);
});

test("each group stays a table to assistive tech, with one named row per account", async () => {
  // The rows look like a divided list, but screen readers (and the e2e suite, which finds an
  // account by `getByRole("row", { name })`) still get a table named after the bank.
  show([bankAccount], [connection]);
  const table = await screen.findByRole("table", { name: "Mock ASPSP" });
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent),
  ).toEqual(["Account", "Balance", "Status", "Actions"]);
  expect(
    within(table).getByRole("row", { name: /current account/i }),
  ).toBeInTheDocument();
});

test("a bank's balance code is said in words, and an unknown one is shown as sent", async () => {
  show(
    [
      bankAccount,
      {
        ...bankAccount,
        id: "a2",
        provider_uid: "p2",
        display_name: "Card",
        balance: { ...bankAccount.balance, balance_type: "ZZZZ" },
      },
    ],
    [connection],
  );
  // ISO 20022's "CLBD" means nothing to a household; "Booked balance" does.
  const booked = await screen.findByText("Booked balance");
  expect(screen.queryByText(/CLBD/)).not.toBeInTheDocument();
  // Under the amount on narrow cards; on one line only for screen readers, and always the
  // amount's tooltip.
  expect(booked).toHaveClass("[@container(min-width:70rem)]:sr-only");
  expect(
    within(await rowOf("Current account"))
      .getByText(/2,480\.15/)
      .closest("[title]"),
  ).toHaveAttribute("title", "Booked balance");
  // An unknown code is shown as sent, and says what it is.
  const card = await rowOf("Card");
  expect(within(card).getByText("ZZZZ")).toBeInTheDocument();
  expect(
    within(card).getByText("Balance type as the bank sent it: ZZZZ"),
  ).toHaveClass("sr-only");
  expect(
    within(card).getAllByTitle("Balance type as the bank sent it: ZZZZ").length,
  ).toBeGreaterThan(0);
  // No time beside the type any more: the status says it.
  expect(booked).not.toHaveTextContent(/ago/i);
});

test("an expired consent says why, leaving Reconnect as the way on", async () => {
  show(
    [{ ...bankAccount, last_sync_status: "consent_expired" }],
    [{ ...connection, status: "expired", account_count: 1 }],
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /until you reconnect/i,
  );
  expect(screen.getByRole("button", { name: /reconnect/i })).toBeEnabled();
});

test("the bank's last error is shown on its connection, not swallowed", async () => {
  show(
    [bankAccount],
    [{ ...connection, status: "revoked", last_error: "ASPSP timed out" }],
  );
  // The API always returned it; nothing displayed it, so a broken connection gave no clue.
  expect(await screen.findByText(/ASPSP timed out/)).toBeInTheDocument();
});

test("on an expired connection the last error joins the existing alert", async () => {
  show(
    [{ ...bankAccount, last_sync_status: "consent_expired" }],
    [
      {
        ...connection,
        status: "expired",
        last_error: "Consent revoked by PSU",
      },
    ],
  );
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(/Consent revoked by PSU/);
  expect(screen.getAllByRole("alert")).toHaveLength(1);
});

test("an overdrawn balance reads red as well as by its minus sign", async () => {
  show(
    [
      {
        ...bankAccount,
        balance: { ...bankAccount.balance, amount: "-80.0000" },
      },
    ],
    [connection],
  );
  const row = (await screen.findByText("Current account")).closest<HTMLElement>(
    '[role="row"]',
  )!;
  expect(within(row).getByText("−€80.00")).toHaveClass("text-danger");
});

describe("with Hide amounts on", () => {
  beforeEach(() => localStorage.setItem("finpanel.hideAmounts", "true"));
  afterEach(() => localStorage.removeItem("finpanel.hideAmounts"));

  test("a balance blurs and is announced as hidden; the row stays usable", async () => {
    show([bankAccount], [connection]);
    const row = (
      await screen.findByText("Current account")
    ).closest<HTMLElement>('[role="row"]')!;
    expect(within(row).getByText(/2,480\.15/)).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(within(row).getByText("hidden")).toHaveClass("sr-only");
    expect(within(row).getByText(/synced/i)).toBeInTheDocument();
  });
});

test("a sync that cannot run says why, with a way to fix it", async () => {
  showSyncable(() =>
    jobRun({
      metadata: {
        status: "not_configured",
        detail: "Enable Banking has no application ID yet.",
        synced: 0,
        expired: 0,
        account_id: "a1",
      },
    }),
  );
  const user = userEvent.setup();
  await startSync(user);
  expect(
    await screen.findByText(
      "Couldn't sync: Enable Banking has no application ID yet.",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: "Open Integrations" }),
  ).toHaveAttribute("href", "/admin/integrations");
});

test("a sync that cannot run still says when the account last synced", async () => {
  showSyncable(() =>
    jobRun({
      metadata: {
        status: "not_configured",
        detail: "Enable Banking has no application ID yet.",
        synced: 0,
        expired: 0,
        account_id: "a1",
      },
    }),
  );
  await startSync(userEvent.setup());
  const problem = await screen.findByText(/couldn't sync/i);
  const cell = problem.closest<HTMLElement>('[role="cell"]')!;
  // The balance no longer says its age, so the status keeps it while it says why.
  expect(cell).toHaveTextContent(/last synced 5 minutes ago/i);
  expect(
    within(cell.closest<HTMLElement>('[role="row"]')!).getAllByText(/ago/i),
  ).toHaveLength(1);
});

test("a sync taking longer than usual still says when the account last synced", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    // Each poll answers something new (as a running job's progress does), so the row
    // re-checks its clock on every poll.
    let poll = 0;
    showSyncable(() =>
      jobRun({ status: "running", metadata: { poll: (poll += 1) } }),
    );
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await startSync(user);
    expect(await screen.findByText(/syncing/i)).toBeInTheDocument();
    for (let i = 0; i < 48; i += 1) {
      await act(() => vi.advanceTimersByTime(2_000));
    }
    const slow = await screen.findByText(/taking longer than usual/i);
    const cell = slow.closest<HTMLElement>('[role="cell"]')!;
    // The clock moved 95s on, so "minutes" either way; never a bare message with no time.
    expect(cell).toHaveTextContent(/last synced \d+ minutes ago/i);
  } finally {
    vi.useRealTimers();
  }
});

test("a slow sync that finishes after all puts its row back to Synced, without a second toast", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    let poll = 0;
    let finished = false;
    showSyncable(() =>
      finished
        ? jobRun({
            metadata: {
              status: "ok",
              expired: 0,
              synced: 1,
              created: 3,
              updated: 0,
              removed: 0,
              failures: [],
              account_id: "a1",
            },
          })
        : jobRun({ status: "running", metadata: { poll: (poll += 1) } }),
    );
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await startSync(user);
    for (let i = 0; i < 48; i += 1) {
      await act(() => vi.advanceTimersByTime(2_000));
    }
    expect(
      await within(trackedRow()).findByText(/taking longer than usual/i),
    ).toBeInTheDocument();
    // (The batch's one toast, which says the row follows the run, is summarise()'s, tested in
    // syncSummary.test.ts: an info toast is gone again by now.)

    finished = true;
    // Polled more slowly now; step until the row has the result, then look at once, before
    // any toast could have timed out.
    for (let i = 0; i < 10; i += 1) {
      await act(() => vi.advanceTimersByTime(2_000));
      if (within(trackedRow()).queryByText(/3 new transactions/i)) break;
    }
    expect(
      await within(trackedRow()).findByText(/3 new transactions/i),
    ).toBeInTheDocument();
    expect(
      within(trackedRow()).queryByText(/taking longer than usual/i),
    ).not.toBeInTheDocument();
    // Resolved quietly: no second toast for a batch already summed up.
    expect(screen.queryByText(/^Synced 1 account/)).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

// --- Monthly-plan role and Expenses badges -------------------------------------------------

function planLists(accounts: PlanAccount[]) {
  server.use(
    http.get("/api/v1/plan/settings", () =>
      HttpResponse.json(settingsFixture({ accounts })),
    ),
  );
}

async function rowOf(name: string) {
  return (await screen.findByText(name)).closest<HTMLElement>('[role="row"]')!;
}

test("each account says its monthly-plan role, and when it is left out of Expenses", async () => {
  planLists([
    planAccountFixture({
      account_id: "a1",
      kind: "bank",
      role: "savings",
      share: "50.00",
    }),
  ]);
  show([{ ...bankAccount, in_expenses: false }], [connection]);
  const row = await rowOf("Current account");
  expect(await within(row).findByText("Savings")).toBeInTheDocument();
  expect(within(row).getByText("Not in Expenses")).toBeInTheDocument();
});

test("the role comes first, then what the account is left out of", async () => {
  planLists([
    planAccountFixture({ account_id: "a1", kind: "bank", role: "savings" }),
  ]);
  show([{ ...bankAccount, in_expenses: false }], [connection]);
  const row = await rowOf("Current account");
  const role = (await within(row).findByText("Savings")).closest("span")!;
  // A screen reader hears what the word is, not a bare "Savings".
  expect(role).toHaveTextContent("Role: Savings");
  const expenses = within(row).getByText("Not in Expenses");
  const follows = (a: Element, b: Element) =>
    !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  expect(follows(role, expenses)).toBe(true);
});

test("an everyday account put back out of Expenses by hand says both", async () => {
  planLists([
    planAccountFixture({
      account_id: "a1",
      kind: "bank",
      role: "everyday",
      buffer: "100.0000",
    }),
  ]);
  show([{ ...bankAccount, in_expenses: false }], [connection]);
  const row = await rowOf("Current account");
  expect(await within(row).findByText("Everyday")).toBeInTheDocument();
  expect(within(row).getByText("Not in Expenses")).toBeInTheDocument();
});

test("an account outside the routine and shown in Expenses carries neither badge", async () => {
  let answered!: () => void;
  const read = new Promise<void>((resolve) => (answered = resolve));
  server.use(
    http.get("/api/v1/plan/settings", () => {
      answered();
      return HttpResponse.json(
        settingsFixture({
          accounts: [planAccountFixture({ account_id: "a1", kind: "bank" })],
        }),
      );
    }),
  );
  show([bankAccount], [connection]);
  const row = await rowOf("Current account");
  await read;
  // Give the answer a chance to render before saying it put nothing there.
  await act(async () => {
    await delay(0);
  });
  expect(within(row).queryByText(/^Role:/)).not.toBeInTheDocument();
  for (const name of [
    "Everyday",
    "Savings",
    "Investing",
    "Not in the routine",
  ]) {
    expect(within(row).queryByText(name)).not.toBeInTheDocument();
  }
  expect(within(row).queryByText("Not in Expenses")).not.toBeInTheDocument();
});

test("the row's settings button is a bordered button as tall as the card's Reconnect", async () => {
  show([bankAccount], [connection]);
  const settings = await screen.findByRole("button", {
    name: "Settings for Current account",
  });
  const reconnect = screen.getByRole("button", { name: "Reconnect" });
  // jsdom computes no layout; this pins the classes that give both the same 32px height and
  // the secondary button's border, so the icon reads as a button beside Reconnect.
  expect(reconnect).toHaveClass("min-h-8", "border-border-strong");
  expect(settings).toHaveClass("h-8", "w-8", "border", "border-border-strong");
  expect(settings).toHaveAttribute("title", "Settings for Current account");
});

describe("an account holding investments", () => {
  const holds = (accounts: { account_id: string; value: string }[]) =>
    server.use(
      http.get("/api/v1/investments/overview", () =>
        HttpResponse.json(overviewFixture({ accounts })),
      ),
    );
  const balanceCell = async () =>
    within(await rowOf("Current account")).getAllByRole("cell")[1]!;

  test("an account holding investments shows their value under its cash", async () => {
    holds([{ account_id: "a1", value: "11488.40" }]);
    show([bankAccount], [connection]);
    const cell = await balanceCell();
    const line = await within(cell).findByText(/^Holds .* in investments$/);
    expect(line).toHaveTextContent("Holds €11,488.40 in investments");
    expect(line).toHaveClass("whitespace-nowrap", "text-xs", "text-text-muted");
    // The last line of the balance's column: under the cash and its type.
    expect(cell.textContent).toMatch(/2,480\.15.*Booked.*Holds €11,488\.40/);
    // Shown on one line too, where the balance type is left to screen readers.
    expect(line.className).not.toMatch(/sr-only/);
  });

  test("an account with no holdings, or none worth anything yet, has no line", async () => {
    holds([
      { account_id: "a1", value: "0.00" },
      { account_id: "a-other", value: "500.00" },
    ]);
    show([bankAccount], [connection]);
    const cell = await balanceCell();
    await waitFor(() => expect(cell).toHaveTextContent(/2,480\.15/));
    // Let the overview arrive before asserting the line's absence.
    await new Promise((r) => setTimeout(r, 50));
    expect(cell).not.toHaveTextContent(/investments/i);
  });

  test("an account waiting for its balance still says what it holds", async () => {
    holds([{ account_id: "a1", value: "1200.00" }]);
    show(
      [
        {
          ...bankAccount,
          balance: null,
          last_synced_at: null,
          last_sync_status: null,
        },
      ],
      [connection],
    );
    const cell = await balanceCell();
    await within(cell).findByText("Holds €1,200.00 in investments");
    expect(cell.textContent).toMatch(/waiting for first sync.*Holds/i);
  });

  test("Hide amounts blurs the value", async () => {
    localStorage.setItem("finpanel.hideAmounts", "true");
    try {
      holds([{ account_id: "a1", value: "1200.00" }]);
      show([bankAccount], [connection]);
      const cell = await balanceCell();
      await within(cell).findByText(/in investments/);
      expect(within(cell).getByText("€1,200.00")).toHaveAttribute(
        "aria-hidden",
        "true",
      );
    } finally {
      localStorage.removeItem("finpanel.hideAmounts");
    }
  });

  test("the overview is not asked for while the Investments page is turned off", async () => {
    let asked = false;
    server.use(
      http.get("/api/v1/settings/schema", () =>
        HttpResponse.json([
          { key: "navigation.enabled_pages", value: ["home", "expenses"] },
        ]),
      ),
      http.get("/api/v1/investments/overview", () => {
        asked = true;
        return HttpResponse.json(
          overviewFixture({
            accounts: [{ account_id: "a1", value: "1200.00" }],
          }),
        );
      }),
      http.get("/api/v1/accounts", () => HttpResponse.json([bankAccount])),
      http.get("/api/v1/banking/connections", () =>
        HttpResponse.json([connection]),
      ),
    );
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    qc.setQueryData(
      ["settings-schema"],
      [{ key: "navigation.enabled_pages", value: ["home", "expenses"] }],
    );
    render(
      <TestProviders queryClient={qc}>
        <AccountsList onManage={() => {}} highlightConnectionId={null} />
      </TestProviders>,
    );
    const cell = await balanceCell();
    await new Promise((r) => setTimeout(r, 50));
    expect(cell).not.toHaveTextContent(/investments/i);
    expect(asked).toBe(false);
  });
});

test("an account in a child's name says whose it is, and keeps what it holds", async () => {
  server.use(
    http.get("/api/v1/settings/schema", () =>
      HttpResponse.json([
        {
          key: "navigation.enabled_pages",
          type: "json",
          is_secret: false,
          group: "general",
          label_key: "settings.navigation.pages",
          is_set: true,
          hint: null,
          value: ["home", "expenses", "plan", "investments", "children"],
        },
      ]),
    ),
    http.get("/api/v1/household/children", () =>
      HttpResponse.json({
        enabled: true,
        children: [{ id: "c-1", name: "Mira", holdings: 0, accounts: 1 }],
      }),
    ),
    // The household's figures leave the account out; Mira's list it.
    http.get("/api/v1/investments/overview", ({ request }) =>
      HttpResponse.json(
        new URL(request.url).searchParams.get("owner") === "c-1"
          ? overviewFixture({
              accounts: [],
              owned_accounts: [
                {
                  account_id: "a1",
                  display_name: "Current account",
                  cash: { amount: "2480.15", currency: "EUR" },
                  holdings_value: "750.00",
                },
              ],
            })
          : overviewFixture({ accounts: [] }),
      ),
    ),
  );
  show([{ ...bankAccount, owner_child_id: "c-1" }], [connection]);
  const row = await rowOf("Current account");
  expect(await within(row).findByText("Mira")).toBeInTheDocument();
  expect(within(row).getByText("Belongs to")).toHaveClass("sr-only");
  expect(
    await within(row).findByText("Holds €750.00 in investments"),
  ).toBeInTheDocument();
});

const krakenAccount = {
  ...bankAccount,
  id: "k1",
  kind: "exchange",
  connection_id: null,
  aspsp_name: null,
  connection_status: "active",
  display_name: "Kraken",
  provider_name: "Kraken",
  product: null,
  iban_tail: null,
  transaction_count: 0,
  balance: {
    amount: "120.4000",
    currency: "EUR",
    balance_type: "provider",
    reference_date: "2026-10-30",
    source: "provider",
    captured_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  },
};

test("every Kraken account sits in one card after the banks, which links to their keys on Integrations", async () => {
  const second = { ...krakenAccount, id: "k2", display_name: "Kraken 2" };
  show([bankAccount, krakenAccount, second], [connection]);
  // One card for them all, after the bank's, as a connection holds its accounts.
  await screen.findByRole("heading", { name: "Kraken", level: 3 });
  const headings = screen.getAllByRole("heading", { level: 3 });
  expect(headings.map((h) => h.textContent)).toEqual(["Mock ASPSP", "Kraken"]);
  expect(screen.getByText("Read-only")).toBeInTheDocument();
  expect(screen.getByTestId("provider-icon-kraken")).toBeInTheDocument();
  // The keys live on Integrations: a link there, never a primary, and no key actions here.
  // Its name starts with the words it shows (label in name).
  const manage = screen.getByRole("link", {
    name: "Manage keys in Integrations",
  });
  expect(manage).toHaveTextContent("Manage keys");
  expect(manage).toHaveAttribute("href", "/admin/integrations#kraken");
  expect(manage).not.toHaveClass("bg-primary");
  expect(
    screen.queryByRole("button", { name: /^Disconnect Kraken/ }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: /^Replace key/ })).toBeNull();
  // Only the bank's card has a state badge: a Kraken key's is on Integrations.
  expect(screen.getAllByText("Active")).toHaveLength(1);

  const rows = within(
    screen.getByRole("table", { name: "Kraken" }),
  ).getAllByRole("row");
  expect(rows).toHaveLength(3);
  const row = rows[1]!;
  expect(within(row).getByText(/Synced/)).toHaveTextContent(
    "Synced 5 minutes ago",
  );
  // Kraken's cash, with no bank balance code under it.
  expect(within(row).getByText("€120.40")).toBeInTheDocument();
  expect(within(row).queryByText("provider")).not.toBeInTheDocument();
  expect(within(row).queryByText("Not in Expenses")).not.toBeInTheDocument();
});

test("a refused key is an alert under the header, whose one fix links to Replace key on Integrations", async () => {
  show(
    [
      krakenAccount,
      {
        ...krakenAccount,
        id: "k2",
        display_name: "Kraken 2",
        connection_status: "failed",
        last_sync_status: "credentials",
      },
    ],
    [],
  );
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Kraken refused the key for Kraken 2.");
  const replace = within(alert).getByRole("link", {
    name: "Replace key for Kraken 2",
  });
  expect(replace).toHaveTextContent("Replace key");
  expect(replace).toHaveAttribute("href", "/admin/integrations?replaceKey=k2");
  expect(replace).toHaveClass("bg-primary");
});

test("a disconnected Kraken account says so on its row, with no alert and no key actions", async () => {
  show(
    [
      {
        ...krakenAccount,
        connection_status: "revoked",
        last_sync_status: "credentials",
      },
    ],
    [],
  );
  const table = await screen.findByRole("table", { name: "Kraken" });
  expect(within(table).getByText("Disconnected")).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /again$/ }),
  ).not.toBeInTheDocument();
  // No refused-key alert on an account that no longer has a key.
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("a Kraken row whose key was refused says only when it last synced: the card's alert says the rest", async () => {
  show(
    [
      {
        ...krakenAccount,
        connection_status: "failed",
        last_synced_at: new Date(
          Date.now() - 2 * 24 * 3600 * 1000,
        ).toISOString(),
        last_sync_status: "credentials",
        balance: null,
      },
    ],
    [],
  );
  const table = await screen.findByRole("table", { name: "Kraken" });
  const row = within(table).getAllByRole("row")[1]!;
  expect(row).toHaveTextContent("No cash synced");
  expect(row).toHaveTextContent("Last synced 2 days ago");
  expect(within(row).queryByText("Paused")).not.toBeInTheDocument();
  expect(
    within(row).queryByText(/Waiting for first sync/),
  ).not.toBeInTheDocument();
  expect(
    screen.getByText("Kraken refused the key for Kraken."),
  ).toBeInTheDocument();
});

describe("Sync on a row whose sync failed", () => {
  const failed = {
    ...bankAccount,
    last_sync_status: "error",
    last_sync_error: "ASPSP said no",
  };

  test("only a failed bank row offers it, before its settings", async () => {
    show(
      [
        failed,
        { ...bankAccount, id: "a2", display_name: "Savings" },
        {
          ...failed,
          id: "a3",
          display_name: "Limited",
          last_sync_status: "rate_limited",
        },
      ],
      [connection],
    );
    const row = await rowOf("Current account");
    const sync = within(row).getByRole("button", {
      name: "Sync Current account",
    });
    expect(sync).toHaveTextContent("Sync");
    const settings = within(row).getByRole("button", {
      name: "Settings for Current account",
    });
    // The conditional action comes before the one every row has.
    expect(
      sync.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    for (const other of ["Savings", "Limited"])
      expect(
        within(await rowOf(other)).queryByRole("button", {
          name: `Sync ${other}`,
        }),
      ).not.toBeInTheDocument();
  });

  test("it syncs that account alone and follows the run until it ends", async () => {
    const posted: string[] = [];
    let synced = false;
    server.use(
      http.get("/api/v1/accounts", () =>
        HttpResponse.json([synced ? bankAccount : failed]),
      ),
      http.get("/api/v1/banking/connections", () =>
        HttpResponse.json([connection]),
      ),
      http.post("/api/v1/accounts/:id/sync", ({ params }) => {
        posted.push(String(params.id));
        return HttpResponse.json(
          { account_id: "a1", run: jobRun({ status: "queued" }) },
          { status: 202 },
        );
      }),
      http.post("/api/v1/accounts/sync", () =>
        HttpResponse.json({ runs: [], skipped: [] }, { status: 202 }),
      ),
      http.get("/api/v1/jobs/runs/:id", async () => {
        await delay(40);
        synced = true;
        return HttpResponse.json(jobRun());
      }),
    );
    render(<Tracked />, { wrapper: TestProviders });
    const user = userEvent.setup();
    const row = await rowOf("Current account");
    await user.click(
      within(row).getByRole("button", { name: "Sync Current account" }),
    );
    expect(posted).toEqual(["a1"]);
    expect(
      await within(trackedRow()).findByText("Syncing"),
    ).toBeInTheDocument();
    // Once the run has ended and the account reads back as synced, the button has done its job.
    await waitFor(() =>
      expect(
        within(trackedRow()).queryByRole("button", {
          name: "Sync Current account",
        }),
      ).not.toBeInTheDocument(),
    );
  });

  test("a refusal says why and re-reads the accounts", async () => {
    let reads = 0;
    server.use(
      http.get("/api/v1/accounts", () => {
        reads += 1;
        return HttpResponse.json([failed]);
      }),
      http.get("/api/v1/banking/connections", () =>
        HttpResponse.json([connection]),
      ),
      http.post("/api/v1/accounts/:id/sync", () =>
        HttpResponse.json(
          {
            type: "https://finpanel.dev/problems/conflict",
            title: "Conflict",
            status: 409,
            detail:
              "The bank is limiting requests for this account: the next automatic sync tries again.",
            reason: "rate_limited",
          },
          { status: 409 },
        ),
      ),
    );
    render(<AccountsList onManage={() => {}} highlightConnectionId={null} />, {
      wrapper: TestProviders,
    });
    const row = await rowOf("Current account");
    const before = reads;
    await userEvent
      .setup()
      .click(within(row).getByRole("button", { name: "Sync Current account" }));
    expect(
      await screen.findByText(/the next automatic sync tries again/i),
    ).toBeInTheDocument();
    await waitFor(() => expect(reads).toBeGreaterThan(before));
  });
});

describe("Sync on a Kraken row whose sync failed", () => {
  afterEach(() => vi.useRealTimers());
  const failedKraken = {
    ...krakenAccount,
    display_name: "Trading",
    last_sync_status: "error",
    last_sync_error: "Kraken isn't answering.",
    sync_retry_at: null,
  };

  test("a failed or limited Kraken row offers it; a fine, refused or disconnected one doesn't", async () => {
    show(
      [
        failedKraken,
        {
          ...failedKraken,
          id: "k2",
          display_name: "Limited",
          last_sync_status: "rate_limited",
        },
        { ...krakenAccount, id: "k3", display_name: "Fine" },
        {
          ...failedKraken,
          id: "k4",
          display_name: "Refused",
          connection_status: "failed",
          last_sync_status: "credentials",
        },
        {
          ...failedKraken,
          id: "k5",
          display_name: "Gone",
          connection_status: "revoked",
        },
      ],
      [],
    );
    for (const name of ["Trading", "Limited"]) {
      const row = await rowOf(name);
      const sync = within(row).getByRole("button", { name: `Sync ${name}` });
      const settings = within(row).getByRole("button", {
        name: `Settings for ${name}`,
      });
      // Before the ⚙, which keeps the outer slot.
      expect(
        sync.compareDocumentPosition(settings) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    for (const name of ["Fine", "Refused", "Gone"])
      expect(
        within(await rowOf(name)).queryByRole("button", {
          name: `Sync ${name}`,
        }),
      ).not.toBeInTheDocument();
  });

  test("it syncs that account alone, spinning until its run ends, then says it synced", async () => {
    const posted: string[] = [];
    let finished = false;
    server.use(
      http.get("/api/v1/accounts", () =>
        HttpResponse.json([
          finished
            ? {
                ...krakenAccount,
                display_name: "Trading",
                last_synced_at: new Date().toISOString(),
              }
            : failedKraken,
        ]),
      ),
      http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
      http.post("/api/v1/accounts/:id/sync", ({ params }) => {
        posted.push(String(params.id));
        return HttpResponse.json(
          {
            account_id: "k1",
            run: jobRun({
              id: "kr1",
              job_name: "investments.kraken_sync",
              status: "queued",
              payload: { account_id: "k1" },
            }),
          },
          { status: 202 },
        );
      }),
      http.get("/api/v1/jobs/runs/:id", async () => {
        await delay(60);
        finished = true;
        return HttpResponse.json(
          jobRun({
            id: "kr1",
            job_name: "investments.kraken_sync",
            metadata: {
              status: "ok",
              synced: 1,
              by_status: { ok: 1 },
              failures: [],
              account_id: "k1",
            },
            payload: { account_id: "k1" },
          }),
        );
      }),
    );
    render(<AccountsList onManage={() => {}} highlightConnectionId={null} />, {
      wrapper: TestProviders,
    });
    const user = userEvent.setup();
    const row = await rowOf("Trading");
    const sync = within(row).getByRole("button", { name: "Sync Trading" });
    await user.click(sync);
    expect(posted).toEqual(["k1"]);
    expect(await within(row).findByText("Syncing")).toBeInTheDocument();
    expect(sync).toHaveAttribute("aria-busy", "true");
    expect(
      await within(row).findByText("✓ Synced just now"),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(row).queryByRole("button", { name: "Sync Trading" }),
      ).not.toBeInTheDocument(),
    );
  });

  test("a refusal shows the server's words", async () => {
    server.use(
      http.get("/api/v1/accounts", () => HttpResponse.json([failedKraken])),
      http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
      http.post("/api/v1/accounts/:id/sync", () =>
        HttpResponse.json(
          {
            type: "https://finpanel.dev/problems/conflict",
            title: "Conflict",
            status: 409,
            detail:
              "Kraken refused this account's key: replace it on Integrations first.",
            reason: "replace_key",
          },
          { status: 409 },
        ),
      ),
    );
    render(<AccountsList onManage={() => {}} highlightConnectionId={null} />, {
      wrapper: TestProviders,
    });
    const row = await rowOf("Trading");
    await userEvent
      .setup()
      .click(within(row).getByRole("button", { name: "Sync Trading" }));
    expect(
      await screen.findByText(
        "Kraken refused this account's key: replace it on Integrations first.",
      ),
    ).toBeInTheDocument();
  });

  test("while finpanel tries again on its own, the row says Retrying and when, keeping the details", async () => {
    const retryAt = new Date(2026, 10, 20, 5, 45).toISOString();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 20, 5, 40) });
    show([{ ...failedKraken, sync_retry_at: retryAt }], []);
    const row = await rowOf("Trading");
    const badge = within(row).getByText("Retrying");
    expect(badge.closest("[class*='warning']")).not.toBeNull();
    expect(within(row).queryByText("Failed")).not.toBeInTheDocument();
    // The household's clock (en-GB in the fixtures), on a <time> for the instant itself.
    const next = within(row).getByText("05:45");
    expect(next.tagName).toBe("TIME");
    expect(next).toHaveAttribute("datetime", retryAt);
    expect(next.parentElement).toHaveTextContent("Next try at 05:45");
    // "Next try at …" and its ⓘ are one unit: on a narrow row they wrap together, under the
    // badge, never the ⓘ alone.
    const unit = within(row)
      .getByRole("button", { name: "Error details: Trading" })
      .closest(".whitespace-nowrap");
    expect(unit).not.toBeNull();
    expect(unit).toHaveTextContent("Next try at 05:45");
    expect(unit).not.toHaveTextContent("Retrying");
    // Sync stays: no need to wait for the try.
    expect(
      within(row).getByRole("button", { name: "Sync Trading" }),
    ).toBeInTheDocument();
    await userEvent
      .setup()
      .click(
        within(row).getByRole("button", { name: "Error details: Trading" }),
      );
    expect(within(row).getByRole("group")).toHaveTextContent(
      "Kraken isn't answering.",
    );
  });

  test("a try whose time is long past reads as Failed, not Retrying", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 20, 5, 50) });
    show(
      [
        {
          ...failedKraken,
          sync_retry_at: new Date(2026, 10, 20, 5, 45).toISOString(),
        },
      ],
      [],
    );
    const row = await rowOf("Trading");
    expect(within(row).getByText("Failed")).toBeInTheDocument();
    expect(within(row).queryByText("Retrying")).not.toBeInTheDocument();
  });

  test("with no try to come, the row says Failed as a bank's does", async () => {
    show([failedKraken], []);
    const row = await rowOf("Trading");
    expect(within(row).getByText("Failed")).toBeInTheDocument();
    expect(within(row).queryByText("Retrying")).not.toBeInTheDocument();
    expect(row).toHaveTextContent("Stale since 5 minutes ago");
  });
});

describe("a crypto wallet's row", () => {
  const wallet = {
    ...bankAccount,
    id: "w1",
    kind: "manual",
    connection_id: null,
    aspsp_name: null,
    connection_status: null,
    display_name: "Cold wallet",
    provider_name: null,
    product: null,
    iban_tail: null,
    // The base currency when it was added: never shown, and never makes currencies "mixed".
    currency: "GBP",
    manual_kind: "crypto_wallet",
    in_expenses: false,
    owner_child_id: null,
    last_synced_at: null,
    last_sync_status: null,
    transaction_count: 0,
    balance: null,
  };
  const cash = {
    ...wallet,
    id: "m1",
    display_name: "Kitchen jar",
    currency: "EUR",
    manual_kind: "cash",
    in_expenses: true,
    balance: {
      ...bankAccount.balance,
      source: "manual",
      balance_type: "manual",
    },
  };
  const worth = (accounts: { account_id: string; value: string }[]) =>
    server.use(
      http.get("/api/v1/investments/overview", () =>
        HttpResponse.json(overviewFixture({ accounts })),
      ),
    );
  const cells = async () =>
    within(await rowOf("Cold wallet")).getAllByRole("cell");

  test("says what its coins are worth, as the row's figure, and where they are recorded", async () => {
    worth([{ account_id: "w1", value: "2340.00" }]);
    show([wallet, cash], []);
    const [identity, balance, status, actions] = await cells();
    expect(identity).toHaveTextContent("Crypto wallet");
    const line = await within(balance!).findByText(holdsLine);
    expect(line).toHaveTextContent("Holds €2,340.00 in investments");
    expect(line).toHaveClass("whitespace-nowrap", "text-sm", "text-text");
    expect(
      within(line).getByText("€2,340.00").closest(".font-semibold"),
    ).not.toBeNull();
    expect(balance).not.toHaveTextContent(/waiting|no balance/i);
    expect(status).toHaveTextContent("Coins recorded on Investments");
    expect(
      within(status!).getByRole("link", { name: "Investments" }),
    ).toHaveAttribute("href", "/investments");
    // Its settings only: nothing syncs.
    expect(within(actions!).getAllByRole("button")).toHaveLength(1);
    // It has no entries, so "Not in Expenses" would say nothing.
    expect(identity).not.toHaveTextContent(/not in expenses/i);
    // The wallet's stored GBP doesn't make the jar's row spell out its currency.
    const jar = within(await rowOf("Kitchen jar")).getAllByRole("cell")[1]!;
    expect(jar).not.toHaveTextContent("EUR");
  });

  test("stacked, its figure sits over a caption, as a bank balance does; each version at its own width", async () => {
    worth([{ account_id: "w1", value: "2340.00" }]);
    show([wallet], []);
    const balance = (await cells())[1]!;
    // The sentence takes the table (from 70rem); below it, its whole width would squeeze the
    // status line beside it, so the figure goes over a short caption.
    const line = await within(balance).findByText(holdsLine);
    expect(line).toHaveClass("hidden", "[@container(min-width:70rem)]:inline");
    const caption = within(balance).getByText("In investments");
    expect(caption).toHaveClass("text-xs", "text-text-muted");
    const stacked = caption.parentElement!;
    expect(stacked).toHaveClass("flex", "[@container(min-width:70rem)]:hidden");
    expect(
      within(stacked).getByText("€2,340.00").closest(".text-sm"),
    ).toHaveClass("text-text");
  });

  test("Hide amounts blurs its worth", async () => {
    localStorage.setItem("finpanel.hideAmounts", "true");
    try {
      worth([{ account_id: "w1", value: "2340.00" }]);
      show([wallet], []);
      const balance = (await cells())[1]!;
      const line = await within(balance).findByText(holdsLine);
      const figure = within(line).getByText("€2,340.00");
      expect(figure).toHaveAttribute("aria-hidden", "true");
      expect(figure).toHaveClass("blur-[0.4em]");
      expect(within(line).getByText("hidden")).toHaveClass("sr-only");
      // The stacked figure too.
      const stacked =
        within(balance).getByText("In investments").parentElement!;
      expect(within(stacked).getByText("€2,340.00")).toHaveClass(
        "blur-[0.4em]",
      );
    } finally {
      localStorage.removeItem("finpanel.hideAmounts");
    }
  });

  test("holding only coins no price has reached says so, never No coins yet", async () => {
    const unpriced = coinLine({
      price: null,
      value: null,
      accounts: [
        {
          account_id: "w1",
          display_name: "Cold wallet",
          units: "120.0000000000",
          by_hand: true,
        },
      ],
    });
    server.use(
      http.get("/api/v1/investments/overview", () =>
        HttpResponse.json(
          overviewFixture({
            accounts: [],
            groups: [{ kind: "crypto", value: "0.00", lines: [unpriced] }],
          }),
        ),
      ),
    );
    show([wallet], []);
    const balance = (await cells())[1]!;
    expect(
      await within(balance).findByText("Holds coins with no price yet"),
    ).toHaveClass("text-sm", "text-text-muted", "hidden");
    // Stacked, it is short: the status line beside it already says coins are recorded.
    expect(within(balance).getByText("No price yet")).toHaveClass(
      "text-sm",
      "text-text-muted",
      "[@container(min-width:70rem)]:hidden",
    );
    expect(balance).not.toHaveTextContent("No coins yet");
  });

  test("with no coins says so, never a zero or a blank", async () => {
    worth([{ account_id: "w1", value: "0.00" }]);
    show([wallet], []);
    const balance = (await cells())[1]!;
    const empty = await within(balance).findByText("No coins yet");
    expect(empty).toHaveClass("text-sm", "text-text-muted");
    expect(balance).not.toHaveTextContent(/0\.00/);
  });

  test("shows a placeholder while the figures load, never a flash of No coins yet", async () => {
    server.use(
      http.get("/api/v1/investments/overview", async () => {
        await delay(200);
        return HttpResponse.json(overviewFixture({ accounts: [] }));
      }),
    );
    show([wallet], []);
    const balance = (await cells())[1]!;
    expect(balance.querySelector(".animate-pulse")).not.toBeNull();
    expect(balance).not.toHaveTextContent("No coins yet");
    await within(balance).findByText("No coins yet");
  });

  test("says so when its worth can't be read", async () => {
    server.use(
      http.get("/api/v1/investments/overview", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
      http.get("/api/v1/accounts", () => HttpResponse.json([wallet])),
      http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
    );
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <TestProviders queryClient={qc}>
        <AccountsList onManage={() => {}} highlightConnectionId={null} />
      </TestProviders>,
    );
    const balance = within(await rowOf("Cold wallet")).getAllByRole("cell")[1]!;
    expect(
      await within(balance).findByText("Couldn't work out its worth right now"),
    ).toHaveClass("text-sm", "text-text-muted");
  });

  test("a child's wallet says its coins are on the child's page", async () => {
    server.use(
      http.get("/api/v1/settings/schema", () =>
        HttpResponse.json([
          {
            key: "navigation.enabled_pages",
            is_set: true,
            value: ["home", "investments", "children"],
          },
        ]),
      ),
      http.get("/api/v1/household/children", () =>
        HttpResponse.json({
          enabled: true,
          children: [{ id: "c-1", name: "Mira", holdings: 0, accounts: 1 }],
        }),
      ),
      http.get("/api/v1/investments/overview", ({ request }) =>
        HttpResponse.json(
          new URL(request.url).searchParams.get("owner") === "c-1"
            ? overviewFixture({
                accounts: [],
                owned_accounts: [
                  {
                    account_id: "w1",
                    display_name: "Cold wallet",
                    cash: null,
                    holdings_value: "300.00",
                  },
                ],
              })
            : overviewFixture({ accounts: [] }),
        ),
      ),
    );
    show([{ ...wallet, owner_child_id: "c-1" }], []);
    const [, balance, status] = await cells();
    expect(await within(balance!).findByText(holdsLine)).toBeInTheDocument();
    await waitFor(() =>
      expect(status).toHaveTextContent("Coins recorded on Mira's page"),
    );
    expect(
      within(status!).getByRole("link", { name: "Mira's page" }),
    ).toHaveAttribute("href", "/children/c-1");
  });

  test("a child's wallet whose child isn't listed reads their own page, unlinked; a placeholder while the children load", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    server.use(
      http.get("/api/v1/settings/schema", () =>
        HttpResponse.json([
          {
            key: "navigation.enabled_pages",
            is_set: true,
            value: ["home", "investments", "children"],
          },
        ]),
      ),
      http.get("/api/v1/household/children", async () => {
        await held;
        return HttpResponse.json({ enabled: true, children: [] });
      }),
    );
    show([{ ...wallet, owner_child_id: "c-gone" }], []);
    const status = (await cells())[2]!;
    expect(status.querySelector(".animate-pulse")).not.toBeNull();
    expect(status).not.toHaveTextContent("'s page");
    release();
    await waitFor(() =>
      expect(status).toHaveTextContent("Coins recorded on their own page"),
    );
    expect(within(status).queryByRole("link")).not.toBeInTheDocument();
  });

  test("while Investments is off, says where to turn it on, and asks for no figures", async () => {
    let asked = false;
    server.use(
      http.get("/api/v1/settings/schema", () =>
        HttpResponse.json([
          {
            key: "navigation.enabled_pages",
            is_set: true,
            value: ["home", "expenses"],
          },
        ]),
      ),
      http.get("/api/v1/investments/overview", () => {
        asked = true;
        return HttpResponse.json(overviewFixture());
      }),
    );
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    qc.setQueryData(
      ["settings-schema"],
      [{ key: "navigation.enabled_pages", value: ["home", "expenses"] }],
    );
    server.use(
      http.get("/api/v1/accounts", () => HttpResponse.json([wallet])),
      http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
    );
    render(
      <TestProviders queryClient={qc}>
        <AccountsList onManage={() => {}} highlightConnectionId={null} />
      </TestProviders>,
    );
    const [, balance, status] = within(await rowOf("Cold wallet")).getAllByRole(
      "cell",
    );
    expect(status).toHaveTextContent(
      "Turn on Investments under Menu entries in Admin → General to record its coins",
    );
    expect(
      within(status!).getByRole("link", { name: "Admin → General" }),
    ).toHaveAttribute("href", "/admin/general");
    expect(balance!.textContent).toBe("");
    await new Promise((r) => setTimeout(r, 50));
    expect(asked).toBe(false);
  });
});

test("a tracker's account says whose it is, in place of Not in Expenses", async () => {
  planLists([
    planAccountFixture({ account_id: "a1", kind: "bank", role: "everyday" }),
  ]);
  server.use(
    http.get("/api/v1/trackers", ({ request }) =>
      HttpResponse.json(
        new URL(request.url).searchParams.get("include_archived") === "true"
          ? [tracker({ archived_at: "2026-10-01T00:00:00Z" })]
          : [],
      ),
    ),
  );
  show(
    [{ ...bankAccount, in_expenses: false, tracker_id: "tr-pottery" }],
    [connection],
  );
  const row = await rowOf("Current account");
  const badge = await within(row).findByText("Pottery stall");
  expect(badge.parentElement).toHaveTextContent("Belongs to Pottery stall");
  expect(within(row).queryByText("Not in Expenses")).not.toBeInTheDocument();
  // After the owner badge and before the role.
  const text = row.textContent ?? "";
  expect(text.indexOf("Belongs to Pottery stall")).toBeGreaterThan(-1);
  expect(text.indexOf("Belongs to Pottery stall")).toBeLessThan(
    text.indexOf("Role: Everyday"),
  );
});

test("an account with no tracker keeps its Not in Expenses badge", async () => {
  show(
    [{ ...bankAccount, in_expenses: false, tracker_id: null }],
    [connection],
  );
  const row = await rowOf("Current account");
  expect(within(row).getByText("Not in Expenses")).toBeInTheDocument();
  expect(within(row).queryByText(/Belongs to/)).not.toBeInTheDocument();
});
