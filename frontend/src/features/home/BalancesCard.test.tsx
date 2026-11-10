import { render, screen, within } from "@testing-library/react";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { HomePage } from "./HomePage";

const base = {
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
  in_expenses: true,
  sync_interval_hours: 6,
  history_days: 90,
  last_synced_at: "2026-09-14T11:56:00Z",
  last_sync_status: "ok",
  last_sync_error: null,
  archived_at: null,
  transaction_count: 12,
  balance: {
    amount: "2480.1500",
    currency: "EUR",
    balance_type: "CLBD",
    reference_date: "2026-09-14",
    source: "provider",
    captured_at: "2026-09-14T11:56:00Z",
  },
};

const account = (over: Record<string, unknown>) => ({ ...base, ...over });

function show(accounts: unknown[], connections: unknown[] = []) {
  server.use(
    http.get("/api/v1/accounts", () => HttpResponse.json(accounts)),
    http.get("/api/v1/banking/connections", () =>
      HttpResponse.json(connections),
    ),
  );
  // The whole Dashboard: totals live in its KPI band, critical problems in the banner above
  // it and the account list in BalancesCard, and these tests are about how they read
  // together. Warnings (a consent about to lapse) live in the notifications panel.
  render(<HomePage />, { wrapper: TestProviders });
}

test("shows one total per currency and never a combined figure", async () => {
  show([
    account({}),
    account({
      id: "a2",
      display_name: "Savings",
      balance: { ...base.balance, amount: "12000.0000" },
    }),
    account({
      id: "a3",
      kind: "manual",
      connection_id: null,
      display_name: "Cash at a broker",
      currency: "USD",
      manual_kind: "broker_cash",
      balance: {
        ...base.balance,
        amount: "5120.0000",
        currency: "USD",
        source: "manual",
      },
    }),
  ]);
  // Scoped to the totals section: the USD group here sums a single contributing account,
  // so "$5,120.00" also appears, verbatim, as that account's own row below — scoping is
  // what lets this assert "there is a USD total" without also claiming uniqueness across
  // the whole page.
  const totals = await screen.findByTestId("currency-totals");
  expect(within(totals).getByText("€14,480.15")).toBeInTheDocument();
  expect(within(totals).getByText("$5,120.00")).toBeInTheDocument();
  // Cash available adds no currencies together, so nothing may imply it: no combined
  // number, no approximation, and the note says each is on its own.
  expect(screen.queryByText(/≈/)).not.toBeInTheDocument();
  expect(screen.queryByText("€19,600.15")).not.toBeInTheDocument();
  expect(
    screen.getByText("Each currency is totalled on its own."),
  ).toBeInTheDocument();
});

test("one account per currency still totals each currency, not just the one with two accounts", async () => {
  show([
    account({}),
    account({
      id: "a2",
      kind: "manual",
      connection_id: null,
      display_name: "Cash at a broker",
      currency: "USD",
      manual_kind: "broker_cash",
      balance: {
        ...base.balance,
        amount: "5120.0000",
        currency: "USD",
        source: "manual",
      },
    }),
  ]);
  // Every currency's total must render regardless of how many accounts fed it — a
  // single-account currency's total is not "the same as no total".
  const totals = await screen.findByTestId("currency-totals");
  expect(within(totals).getByText("€2,480.15")).toBeInTheDocument();
  expect(within(totals).getByText("$5,120.00")).toBeInTheDocument();
  expect(
    within(totals).getByText("Each currency is totalled on its own."),
  ).toBeInTheDocument();
});

test("a single-currency household gets one number and no disclaimer", async () => {
  show([account({})]);
  const totals = await screen.findByTestId("currency-totals");
  expect(within(totals).getByText("€2,480.15")).toBeInTheDocument();
  // A permanent disclaimer about a problem the user does not have is noise.
  expect(
    screen.queryByText("Each currency is totalled on its own."),
  ).not.toBeInTheDocument();
});

test("every account counts in the total, and none is labelled as left out", async () => {
  show([
    account({}),
    account({
      id: "a2",
      display_name: "Joint account",
      balance: { ...base.balance, amount: "500.0000" },
    }),
  ]);
  expect(await screen.findByText("Joint account")).toBeInTheDocument();
  const totals = screen.getByTestId("currency-totals");
  expect(within(totals).getByText("€2,980.15")).toBeInTheDocument();
  expect(screen.queryByText(/not in totals/i)).not.toBeInTheDocument();
});

test("a stale account surfaces on the Dashboard, not only in Admin", async () => {
  show([
    account({
      last_sync_status: "error",
      last_sync_error: "boom",
      last_synced_at: new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString(),
    }),
  ]);
  // A failure that only appears in an admin tab goes unnoticed for months.
  const link = await screen.findByRole("link", { name: /hasn't synced/i });
  expect(link).toHaveAttribute(
    "href",
    expect.stringContaining("/admin/accounts"),
  );
});

test("an already-expired connection still warns, not just an expiring one", async () => {
  show(
    [account({})],
    [
      {
        id: "c1",
        aspsp_name: "Mock ASPSP",
        aspsp_country: "PT",
        status: "expired",
        valid_until: new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString(),
        authorized_at: "2026-09-14T10:00:00Z",
        account_count: 1,
        last_error: null,
      },
    ],
  );
  // `consentState` returns `daysLeft: null` once a connection is `expired`, so deriving the
  // warning from `daysLeft` alone makes it disappear at the exact moment it becomes true.
  expect(await screen.findByText(/expired/i)).toBeInTheDocument();
});

test("a bank account shows when its balance was last confirmed, not just when it last changed", async () => {
  // The balance itself hasn't moved in three days (that's when `captured_at` is from), but
  // the account synced five minutes ago and simply found the same number again. Showing
  // `captured_at` here is exactly what made a developer think syncing was broken.
  show([
    account({
      last_synced_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      balance: {
        ...base.balance,
        captured_at: new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString(),
      },
    }),
  ]);
  const rows = await screen.findByTestId("account-rows");
  expect(within(rows).getByText(/minutes? ago/i)).toBeInTheDocument();
  expect(within(rows).queryByText(/days? ago/i)).not.toBeInTheDocument();
});

test("a manual account still shows when its balance was set, not a sync it never did", async () => {
  show([
    account({
      id: "m1",
      kind: "manual",
      connection_id: null,
      aspsp_name: null,
      display_name: "Cash jar",
      last_synced_at: null,
      last_sync_status: null,
      balance: {
        ...base.balance,
        captured_at: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString(),
      },
    }),
  ]);
  const rows = await screen.findByTestId("account-rows");
  expect(within(rows).getByText(/2 days ago/i)).toBeInTheDocument();
});

test("relative times stay in English even when the household's own locale is Portuguese", async () => {
  server.use(
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "My household",
        base_currency: "EUR",
        locale: "pt-PT",
        number_format: "auto",
        setup_completed: true,
        setup_progress: {},
      }),
    ),
  );
  show([
    account({
      last_synced_at: new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString(),
    }),
  ]);
  const rows = await screen.findByTestId("account-rows");
  // Money keeps the household's own formatting (a comma decimal separator, the € sign
  // trailing the amount), but the relative-time phrase is an interface word, not a number,
  // so it stays in the UI's language (English, today's only one) rather than "há 3 dias".
  expect(within(rows).getByText(/2\.?480,15\s*€/)).toBeInTheDocument();
  expect(within(rows).getByText(/days? ago/i)).toBeInTheDocument();
  expect(within(rows).queryByText(/há /i)).not.toBeInTheDocument();
});

test("account rows name their currency only once currencies mix", async () => {
  show([account({})]);
  const rows = await screen.findByTestId("account-rows");
  // One currency: the € says it; "EUR €2,480.15" would say it twice.
  expect(within(rows).queryByText("EUR")).not.toBeInTheDocument();
});

test("with two currencies every account row names its own", async () => {
  show([
    account({}),
    account({
      id: "a2",
      kind: "manual",
      connection_id: null,
      display_name: "Cash at a broker",
      currency: "USD",
      manual_kind: "broker_cash",
      balance: { ...base.balance, amount: "10.0000", currency: "USD" },
    }),
  ]);
  const rows = await screen.findByTestId("account-rows");
  expect(within(rows).getByText("EUR")).toBeInTheDocument();
  expect(within(rows).getByText("USD")).toBeInTheDocument();
});

test("a child's account is in neither Cash available nor the balances list", async () => {
  show([
    account({}),
    account({
      id: "a2",
      display_name: "Junior savings",
      owner_child_id: "c-1",
      balance: { ...base.balance, amount: "500.0000" },
    }),
  ]);
  expect(await screen.findByText("Current account")).toBeInTheDocument();
  const totals = screen.getByTestId("currency-totals");
  expect(within(totals).getByText("€2,480.15")).toBeInTheDocument();
  expect(screen.queryByText("Junior savings")).not.toBeInTheDocument();
  expect(screen.getByText(/Across 1 account/)).toBeInTheDocument();
});

test("a crypto wallet is in neither Cash available nor the balances list, nor makes currencies mix", async () => {
  show([
    account({}),
    account({
      id: "w1",
      kind: "manual",
      connection_id: null,
      aspsp_name: null,
      display_name: "Cold wallet",
      // The base currency when it was added, since changed: ignored.
      currency: "GBP",
      manual_kind: "crypto_wallet",
      in_expenses: false,
      last_synced_at: null,
      last_sync_status: null,
      balance: null,
    }),
  ]);
  const rows = await screen.findByTestId("account-rows");
  expect(within(rows).getByText("Current account")).toBeInTheDocument();
  expect(screen.queryByText("Cold wallet")).not.toBeInTheDocument();
  expect(within(rows).queryByText("EUR")).not.toBeInTheDocument();
  const totals = screen.getByTestId("currency-totals");
  expect(within(totals).getByText("€2,480.15")).toBeInTheDocument();
  expect(screen.getByText(/Across 1 account/)).toBeInTheDocument();
});
