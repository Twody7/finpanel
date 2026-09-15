import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { AccountsList } from "./AccountsList";

const bankAccount = {
  id: "a1",
  kind: "bank",
  connection_id: "c1",
  aspsp_name: "Mock ASPSP",
  display_name: "Current account",
  provider_name: "Conta a ordem",
  product: "Current",
  iban_tail: "4821",
  currency: "EUR",
  manual_kind: null,
  include_in_totals: true,
  sync_interval_hours: 6,
  history_days: 90,
  last_synced_at: "2026-09-14T11:56:00Z",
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
    captured_at: "2026-09-14T11:56:00Z",
  },
};

const connection = {
  id: "c1",
  aspsp_name: "Mock ASPSP",
  aspsp_country: "PT",
  status: "active",
  valid_until: "2026-12-12T00:00:00Z",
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

test("a healthy account shows its balance and no badge at all", async () => {
  show([bankAccount], [connection]);
  const row = (await screen.findByDisplayValue("Current account")).closest(
    "tr",
  )!;
  expect(within(row).getByText(/2,480\.15/)).toBeInTheDocument();
  // The masked tail is what tells two "Current account" rows apart.
  expect(within(row).getByText(/4821/)).toBeInTheDocument();
  expect(within(row).getByText(/synced/i)).toBeInTheDocument();
  // A column of green OK badges is noise, and noise hides the one badge that matters.
  expect(within(row).queryByText(/^ok$/i)).not.toBeInTheDocument();
});

test("a rate-limited account warns and refuses to let you make it worse", async () => {
  show([{ ...bankAccount, last_sync_status: "rate_limited" }], [connection]);
  const row = (await screen.findByDisplayValue("Current account")).closest(
    "tr",
  )!;
  expect(within(row).getByText(/rate-limited/i)).toBeInTheDocument();
  expect(
    within(row).getByRole("button", { name: /sync current account now/i }),
  ).toBeDisabled();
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
  const row = (await screen.findByDisplayValue("Current account")).closest(
    "tr",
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
  const row = (await screen.findByDisplayValue("IBKR cash")).closest("tr")!;
  // The raw enum value ("broker_cash") must never reach the screen untranslated.
  expect(within(row).getByText("Broker cash")).toBeInTheDocument();
  expect(within(row).getByText(/manual/i)).toBeInTheDocument();
  // An em dash in a status column reads as broken, not as "not applicable".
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

test("renaming an account commits on blur and reverts on Escape", async () => {
  const patches: unknown[] = [];
  let current = { ...bankAccount };
  server.use(
    http.get("/api/v1/accounts", () => HttpResponse.json([current])),
    http.get("/api/v1/banking/connections", () =>
      HttpResponse.json([connection]),
    ),
    http.patch("/api/v1/accounts/:id", async ({ request }) => {
      const patch = await request.json();
      patches.push(patch);
      current = { ...current, ...(patch as object) };
      return HttpResponse.json(current);
    }),
  );
  const user = userEvent.setup();
  render(<AccountsList onManage={() => {}} highlightConnectionId={null} />, {
    wrapper: TestProviders,
  });

  const field = await screen.findByDisplayValue("Current account");
  await user.clear(field);
  await user.type(field, "Joint");
  await user.tab();
  expect(patches).toEqual([{ display_name: "Joint" }]);
  await screen.findByDisplayValue("Joint");

  await user.clear(field);
  await user.type(field, "Something else");
  await user.keyboard("{Escape}");
  expect(field).toHaveValue("Joint");
  // Escape reverted the field locally; it must not have issued a second request.
  expect(patches).toHaveLength(1);
});
