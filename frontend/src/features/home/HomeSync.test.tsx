import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { QueryClient } from "@tanstack/react-query";
import {
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { delay } from "msw";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { everydayFixture } from "@/features/plan/fixtures";
import { netWorthFixture } from "@/features/networth/fixtures";
import { AccountsTab } from "@/features/accounts/AccountsTab";
import { resetRoleWrites } from "@/features/accounts/roleWrites";
import type { Account } from "@/features/accounts/useAccounts";
import { HomePage } from "./HomePage";
import { SyncFreshness } from "./SyncFreshness";

const MIN = 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const joint = {
  id: "a1",
  kind: "bank",
  connection_id: "c1",
  aspsp_name: "Demo Bank",
  connection_status: "active",
  display_name: "Joint everyday",
  provider_name: null,
  product: null,
  iban_tail: "1234",
  currency: "EUR",
  manual_kind: null,
  in_expenses: true,
  sync_interval_hours: 6,
  history_days: 90,
  last_synced_at: ago(23 * MIN),
  last_sync_status: "ok",
  last_sync_error: null,
  archived_at: null,
  transaction_count: 10,
  balance: {
    amount: "1000.0000",
    currency: "EUR",
    balance_type: "CLBD",
    reference_date: "2026-10-14",
    source: "provider",
    captured_at: ago(23 * MIN),
  },
};
const daily = { ...joint, id: "a2", display_name: "Daily card" };
const savings = { ...joint, id: "a3", display_name: "Rainy-day savings" };
const wallet = {
  ...joint,
  id: "m1",
  kind: "manual",
  connection_id: null,
  aspsp_name: null,
  connection_status: null,
  display_name: "Wallet",
  manual_kind: "cash",
  last_synced_at: null,
  last_sync_status: null,
};

const connection = {
  id: "c1",
  aspsp_name: "Demo Bank",
  aspsp_country: "PT",
  status: "active",
  valid_until: "2027-03-06T00:00:00Z",
  authorized_at: "2026-09-14T10:00:00Z",
  account_count: 3,
  last_error: null,
};

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  resetRoleWrites();
});

function serve(
  accounts: unknown[] | (() => unknown[]),
  everydayIds: string[],
  total: () => string = () => "1000.0000",
) {
  const everydayCalls: number[] = [];
  server.use(
    http.get("/api/v1/accounts", () =>
      HttpResponse.json(typeof accounts === "function" ? accounts() : accounts),
    ),
    http.get("/api/v1/banking/connections", () =>
      HttpResponse.json([connection]),
    ),
    http.get("/api/v1/plan/everyday", () => {
      everydayCalls.push(Date.now());
      return HttpResponse.json(
        everydayFixture({
          accounts: everydayIds.length,
          account_ids: everydayIds,
          total: total(),
        }),
      );
    }),
  );
  return everydayCalls;
}

function run(id: string, accountId: string, overrides = {}) {
  return {
    id,
    job_name: "banking.sync_accounts",
    status: "queued",
    created_at: "2026-10-15T12:00:00Z",
    started_at: null,
    finished_at: null,
    error: null,
    metadata: {},
    payload: { account_id: accountId },
    ...overrides,
  };
}

function finished(accountId: string, metadata: Record<string, unknown> = {}) {
  return {
    status: "success",
    started_at: "2026-10-15T12:00:01Z",
    finished_at: "2026-10-15T12:00:05Z",
    metadata: {
      status: "ok",
      synced: 1,
      created: 0,
      failures: [],
      account_id: accountId,
      ...metadata,
    },
  };
}

/** `POST /accounts/sync` queues a run per account; each poll answers what `runs` holds. */
function syncable(runs: Record<string, Record<string, unknown>>) {
  const posts: number[] = [];
  server.use(
    http.post("/api/v1/accounts/sync", () => {
      posts.push(Date.now());
      return HttpResponse.json(
        {
          runs: Object.keys(runs).map((accountId) => ({
            account_id: accountId,
            run: run(`run-${accountId}`, accountId),
          })),
          skipped: [],
        },
        { status: 202 },
      );
    }),
    http.get("/api/v1/jobs/runs/:id", async ({ params }) => {
      await delay(20);
      const accountId = String(params.id).replace("run-", "");
      return HttpResponse.json(
        run(String(params.id), accountId, runs[accountId]),
      );
    }),
  );
  return posts;
}

function show() {
  return render(
    <TestProviders>
      <HomePage />
    </TestProviders>,
  );
}

const band = () => screen.findByRole("region", { name: "Money now" });
/** The money card's group whose <dt> reads `label`. */
async function cellOf(label: string) {
  const b = await band();
  const term = await waitFor(() => {
    const found = within(b)
      .getAllByRole("term")
      .find((t) => t.textContent === label);
    expect(found).toBeDefined();
    return found!;
  });
  return term.closest("dl > div") as HTMLElement;
}
const syncButton = (scope: HTMLElement) =>
  within(scope).findByRole("button", { name: "Sync all bank accounts" });

test("the freshness row sits in the Everyday money cell: the oldest sync, and a Sync button", async () => {
  serve(
    [joint, { ...daily, last_synced_at: ago(5 * MIN) }, savings],
    ["a1", "a2"],
  );
  show();
  const cell = await cellOf("Everyday money");
  const button = await syncButton(cell);
  // Home's one primary action, at the usual size, with a short visible label; the name says
  // what it syncs.
  expect(button).toHaveTextContent(/^Sync$/);
  expect(button).toHaveClass("bg-primary", "min-h-10");
  expect(within(cell).getByText(/^Synced/)).toHaveTextContent(
    "Synced 23 minutes ago",
  );
  const time = cell.querySelector("time")!;
  expect(time).toHaveAttribute("dateTime", joint.last_synced_at);
  expect(time).toHaveAttribute("title");
  // Valid inside the card's <dl>: the row is a <dd> of the figure's own group.
  expect(button.closest("dd")).not.toBeNull();
  expect(within(cell).getAllByRole("status")[0]!.closest("dd")).not.toBeNull();
  // Only one Sync on the page, and not in Cash available.
  expect(
    screen.getAllByRole("button", { name: "Sync all bank accounts" }),
  ).toHaveLength(1);
});

test("with no everyday account, the row sits in Cash available, as fresh as the oldest bank account", async () => {
  serve([joint, { ...daily, last_synced_at: ago(50 * MIN) }], []);
  show();
  const cash = await cellOf("Cash available");
  await syncButton(cash);
  expect(cash).toHaveTextContent("Synced 50 minutes ago");
});

test("no row and no button with only manual accounts", async () => {
  serve([wallet], []);
  show();
  await band();
  await screen.findByTestId("currency-totals");
  expect(
    screen.queryByRole("button", { name: "Sync all bank accounts" }),
  ).not.toBeInTheDocument();
});

test("when every everyday account is manual, the row speaks for the bank accounts Sync refreshes", async () => {
  serve([wallet, joint], ["m1"]);
  show();
  const cell = await cellOf("Everyday money");
  await syncButton(cell);
  expect(within(cell).getByText(/^Synced/)).toHaveTextContent(
    "Synced 23 minutes ago",
  );
});

test("Sync: one POST, Syncing while busy, then Synced just now with the count, one toast, and a fresh figure", async () => {
  const runs: Record<string, Record<string, unknown>> = {
    a1: { status: "running" },
  };
  const posts = syncable(runs);
  // Once the run has finished the account carries its new sync time, as the server's would.
  const everydayCalls = serve(
    () =>
      runs.a1!.status === "success"
        ? [{ ...joint, last_synced_at: new Date().toISOString() }]
        : [joint],
    ["a1"],
    () => (runs.a1!.status === "success" ? "1200.0000" : "1000.0000"),
  );
  show();
  const cell = await cellOf("Everyday money");
  const button = await syncButton(cell);
  const live = within(cell).getByRole("status");
  expect(live).toBeEmptyDOMElement();

  await userEvent.setup().click(button);
  await waitFor(() => expect(button).toHaveAttribute("aria-busy", "true"));
  expect(within(cell).getByText("Syncing")).toBeInTheDocument();
  expect(live).toHaveTextContent("Syncing bank accounts");
  expect(posts).toHaveLength(1);
  const before = everydayCalls.length;

  runs.a1 = finished("a1", { created: 2 });
  expect(
    await within(cell).findByText(
      "Synced just now · 2 new",
      {},
      { timeout: 5000 },
    ),
  ).toBeInTheDocument();
  expect(
    await screen.findByText("Synced 1 account · 2 new transactions."),
  ).toBeInTheDocument();
  await waitFor(() => expect(button).toHaveAttribute("aria-busy", "false"));
  expect(live).toBeEmptyDOMElement();
  // The plan's figure is fetched again once the run has finished.
  await waitFor(() => expect(everydayCalls.length).toBeGreaterThan(before));
  expect(await within(cell).findByText("€1,200.00")).toBeInTheDocument();
});

test("a sync started on Accounts shows on Home: busy, Syncing, no second batch, and its toast still comes", async () => {
  const runs: Record<string, Record<string, unknown>> = {
    a1: { status: "running" },
  };
  const posts = syncable(runs);
  serve([joint], ["a1"]);
  server.use(
    http.get("/api/v1/banking/banks", () => HttpResponse.json([])),
    http.get("/api/v1/settings/schema", () =>
      HttpResponse.json([
        { key: "enable_banking.app_id", is_set: true, value: "app-123" },
      ]),
    ),
  );
  function Switch() {
    const [page, setPage] = useState<"accounts" | "home">("accounts");
    return (
      <>
        <button type="button" onClick={() => setPage("home")}>
          Go home
        </button>
        {page === "accounts" ? <AccountsTab /> : <HomePage />}
      </>
    );
  }
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <Switch />
      </TestProviders>
    ),
  });
  render(<RouterProvider router={createRouter({ routeTree: rootRoute })} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Sync all" }));
  await waitFor(() => expect(posts).toHaveLength(1));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Sync all" })).toHaveAttribute(
      "aria-busy",
      "true",
    ),
  );

  await user.click(screen.getByRole("button", { name: "Go home" }));
  const cell = await cellOf("Everyday money");
  const button = await syncButton(cell);
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(within(cell).getByText("Syncing")).toBeInTheDocument();
  await user.click(button);
  expect(posts).toHaveLength(1);

  // Accounts is gone, and the batch's toast still says how it ended.
  runs.a1 = finished("a1", { created: 1 });
  expect(
    await screen.findByText(
      "Synced 1 account · 1 new transaction.",
      {},
      { timeout: 5000 },
    ),
  ).toBeInTheDocument();
});

test("disabled, saying why, when every everyday account is rate-limited; enabled when only one of two is", async () => {
  const limited = { last_sync_status: "rate_limited" };
  serve(
    [{ ...joint, ...limited }, { ...daily, ...limited }, savings],
    ["a1", "a2"],
  );
  const { unmount } = show();
  let button = await syncButton(await cellOf("Everyday money"));
  // aria-disabled, not disabled: it stays in the tab order, so its reason is heard.
  expect(button).toHaveAttribute("aria-disabled", "true");
  expect(button).toBeEnabled();
  // One short line on Home; the reason in full for the disabled button.
  expect(
    within(await cellOf("Everyday money")).getByText(/^Rate-limited/),
  ).toHaveTextContent(/^Rate-limited · 23 minutes ago$/);
  expect(button).toHaveAccessibleDescription(
    "The bank is limiting requests; the next automatic sync tries again.",
  );
  unmount();

  serve([{ ...joint, ...limited }, daily], ["a1", "a2"]);
  show();
  button = await syncButton(await cellOf("Everyday money"));
  expect(button).not.toHaveAttribute("aria-disabled");
});

test("reconnect: disabled when every everyday account waits for it, with the link to Accounts", async () => {
  serve([{ ...joint, connection_status: "expired" }], ["a1"]);
  show();
  const cell = await cellOf("Everyday money");
  const button = await syncButton(cell);
  expect(button).toHaveAttribute("aria-disabled", "true");
  expect(button).toHaveAccessibleDescription(
    "Bank access ended for Joint everyday: reconnect it in Accounts.",
  );
  expect(within(cell).getByText("Bank access ended")).toBeInTheDocument();
  expect(within(cell).getByRole("link", { name: "Reconnect" })).toHaveAttribute(
    "href",
    "/admin/accounts",
  );
});

test("failed: one short line linking to Accounts; the button stays on to retry", async () => {
  serve([{ ...joint, last_sync_status: "error" }, daily], ["a1", "a2"]);
  show();
  const cell = await cellOf("Everyday money");
  expect(await syncButton(cell)).not.toHaveAttribute("aria-disabled");
  expect(within(cell).getByText("Couldn't sync")).toBeInTheDocument();
  expect(
    within(cell).getByRole("link", { name: "Open Accounts" }),
  ).toHaveAttribute("href", "/admin/accounts");
});

test("not configured: one short line with Open Integrations; the toast has the reason", async () => {
  syncable({
    a1: finished("a1", {
      status: "not_configured",
      detail: "Enable Banking has no application ID yet.",
      synced: 0,
    }),
  });
  serve([joint], ["a1"]);
  show();
  const cell = await cellOf("Everyday money");
  await userEvent.setup().click(await syncButton(cell));
  expect(
    await within(cell).findByRole("link", { name: "Open Integrations" }),
  ).toHaveAttribute("href", "/admin/integrations");
  expect(within(cell).getByText("Couldn't sync")).toBeInTheDocument();
  expect(cell).not.toHaveTextContent(/application ID/);
  expect(
    await screen.findByText(
      /Nothing synced: Enable Banking has no application ID yet\./,
    ),
  ).toBeInTheDocument();
});

test("Hide amounts: the figure stays hidden and the row shows no amount", async () => {
  localStorage.setItem("finpanel.hideAmounts", "true");
  serve([joint], ["a1"]);
  show();
  const cell = await cellOf("Everyday money");
  await syncButton(cell);
  expect(within(cell).getByText("€1,000.00")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
  const row = within(cell).getByText(/^Synced/).parentElement!;
  expect(row).not.toHaveTextContent("€");
});

test("the time ticks each minute without touching the live region", () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-10-15T12:00:00Z"));
  const account = {
    ...joint,
    last_synced_at: "2026-10-15T11:37:00Z",
  } as unknown as Account;
  const { container } = render(
    <TestProviders>
      <SyncFreshness accounts={[account]} all={[account]} />
    </TestProviders>,
  );
  // The row's own live region, not the toasts'.
  const live = within(container).getAllByRole("status")[0]!;
  expect(live).toHaveClass("sr-only");
  expect(screen.getByText(/^Synced/)).toHaveTextContent(
    "Synced 23 minutes ago",
  );
  act(() => vi.advanceTimersByTime(60_000));
  expect(screen.getByText(/^Synced/)).toHaveTextContent(
    "Synced 24 minutes ago",
  );
  expect(live).toBeEmptyDOMElement();
  // The row's height is reserved, so the hero never moves when the status changes.
  expect(screen.getByText(/^Synced/).closest("p")!.parentElement).toHaveClass(
    "min-h-10",
  );
});

test("a scheduled sync seen in the accounts poll refreshes the everyday figure, with no click", async () => {
  let synced = false;
  const everydayCalls = serve(
    () =>
      synced
        ? [
            {
              ...joint,
              last_synced_at: new Date().toISOString(),
              balance: { ...joint.balance, amount: "1300.0000" },
            },
          ]
        : [joint],
    ["a1"],
    () => (synced ? "1300.0000" : "1000.0000"),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <TestProviders queryClient={client}>
      <HomePage />
    </TestProviders>,
  );
  const cell = await cellOf("Everyday money");
  await within(cell).findByText("€1,000.00");
  const before = everydayCalls.length;

  // The worker synced on its own; the accounts list's next poll carries it.
  synced = true;
  await act(() => client.invalidateQueries({ queryKey: ["accounts"] }));
  await waitFor(() => expect(everydayCalls.length).toBeGreaterThan(before));
  expect(await within(cell).findByText("€1,300.00")).toBeInTheDocument();
  expect(within(cell).getByText(/^Synced/)).toHaveTextContent(
    /^Synced (now|\d+ seconds? ago)$/,
  );
});

test("a scheduled sync seen in the accounts poll refreshes the net worth figure too", async () => {
  let synced = false;
  serve(
    () =>
      synced
        ? [
            {
              ...joint,
              last_synced_at: new Date().toISOString(),
              balance: { ...joint.balance, amount: "1300.0000" },
            },
          ]
        : [joint],
    ["a1"],
  );
  server.use(
    http.get("/api/v1/networth", () =>
      HttpResponse.json(
        netWorthFixture({ total: synced ? "412645.6700" : "412345.6700" }),
      ),
    ),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <TestProviders queryClient={client}>
      <HomePage />
    </TestProviders>,
  );
  const band = await screen.findByRole("region", { name: "Money now" });
  await within(band).findByText("€412,345.67");

  // The worker synced on its own; the accounts list's next poll carries it.
  synced = true;
  await act(() => client.invalidateQueries({ queryKey: ["accounts"] }));
  expect(await within(band).findByText("€412,645.67")).toBeInTheDocument();
});
