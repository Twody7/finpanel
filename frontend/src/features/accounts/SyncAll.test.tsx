import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { delay } from "msw";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { AccountsTab } from "./AccountsTab";
import { resetRoleWrites } from "./roleWrites";

afterEach(resetRoleWrites);

const configured = [
  { key: "enable_banking.app_id", is_set: true, value: "app-123" },
];

const everyday = {
  id: "a1",
  kind: "bank",
  connection_id: "c1",
  aspsp_name: "Demo Bank",
  connection_status: "active",
  display_name: "Joint everyday",
  provider_name: "Conta a ordem",
  product: "Current",
  iban_tail: "1234",
  currency: "EUR",
  manual_kind: null,
  in_expenses: true,
  sync_interval_hours: 6,
  history_days: 90,
  last_synced_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  last_sync_status: "ok",
  last_sync_error: null,
  archived_at: null,
  transaction_count: 10,
  balance: {
    amount: "3229.5100",
    currency: "EUR",
    balance_type: "CLBD",
    reference_date: "2026-10-14",
    source: "provider",
    captured_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  },
};

const savings = {
  ...everyday,
  id: "a2",
  display_name: "Rainy-day savings",
  provider_name: "Poupanca",
  iban_tail: "5678",
};

const cash = {
  ...everyday,
  id: "m1",
  kind: "manual",
  connection_id: null,
  aspsp_name: null,
  connection_status: null,
  display_name: "Wallet",
  provider_name: null,
  product: null,
  iban_tail: null,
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
  account_count: 2,
  last_error: null,
};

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
      expired: 0,
      synced: 1,
      created: 0,
      updated: 0,
      removed: 0,
      failures: [],
      account_id: accountId,
      ...metadata,
    },
  };
}

function show(accounts: unknown[], connections: unknown[] = [connection]) {
  server.use(
    // The Connect dialog's bank list, fetched ahead; nothing here opens it.
    http.get("/api/v1/banking/banks", () => HttpResponse.json([])),
    http.get("/api/v1/settings/schema", () => HttpResponse.json(configured)),
    http.get("/api/v1/accounts", () => HttpResponse.json(accounts)),
    http.get("/api/v1/banking/connections", () =>
      HttpResponse.json(connections),
    ),
  );
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <AccountsTab />
      </TestProviders>
    ),
  });
  render(<RouterProvider router={createRouter({ routeTree: rootRoute })} />);
}

/** `POST /accounts/sync` answers with a queued run per account; each run's poll answers
 * whatever `runs` holds for it at that moment. */
function syncable(
  runs: Record<string, Record<string, unknown>>,
  skipped: { account_id: string; reason: string }[] = [],
) {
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
          skipped,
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

const syncAllButton = () => screen.findByRole("button", { name: "Sync all" });

test("Sync all sits in the header before Add manually, Connect Kraken and Connect a bank, as a secondary button", async () => {
  show([everyday, savings]);
  const button = await syncAllButton();
  const header = button.parentElement!;
  expect(
    within(header)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Sync all", "Add manually", "Connect Kraken", "Connect a bank"]);
  // One primary per context: connecting a bank keeps it.
  expect(button).not.toHaveClass("bg-primary");
  expect(
    within(header).getByRole("button", { name: "Connect a bank" }),
  ).toHaveClass("bg-primary");
});

test("no row has a Sync now and no bank card a Sync all of its own: one Sync all for the page", async () => {
  show([everyday, savings]);
  await syncAllButton();
  expect(screen.getAllByRole("button", { name: /sync/i })).toHaveLength(1);
  const row = screen.getByRole("row", { name: /joint everyday/i });
  expect(
    within(row)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label")),
  ).toEqual(["Settings for Joint everyday"]);
});

test("with only manual accounts there is nothing to sync, so no Sync all", async () => {
  show([cash], []);
  expect(
    await screen.findByRole("button", { name: /add manually/i }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /sync all/i }),
  ).not.toBeInTheDocument();
});

test("a disconnected bank's accounts never sync, so they bring no Sync all", async () => {
  show(
    [{ ...everyday, connection_status: "revoked" }],
    [{ ...connection, status: "revoked" }],
  );
  expect(
    await screen.findByRole("button", { name: /add manually/i }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /sync all/i }),
  ).not.toBeInTheDocument();
});

test("while every bank needs reconnecting, Sync all is disabled and says what to do", async () => {
  show(
    [{ ...everyday, connection_status: "expired" }],
    [{ ...connection, status: "expired" }],
  );
  const button = await syncAllButton();
  expect(button).toBeDisabled();
  expect(button).toHaveAccessibleDescription(/reconnect/i);
  expect(
    screen.getByText(/nothing can sync until you reconnect/i),
  ).toBeVisible();
});

test("while every account is rate-limited, Sync all is disabled and says when it retries", async () => {
  show([
    { ...everyday, last_sync_status: "rate_limited" },
    { ...savings, last_sync_status: "rate_limited" },
  ]);
  const button = await syncAllButton();
  expect(button).toBeDisabled();
  expect(button).toHaveAccessibleDescription(/next automatic sync/i);
});

test("one rate-limited account leaves Sync all on for the others", async () => {
  show([{ ...everyday, last_sync_status: "rate_limited" }, savings]);
  expect(await syncAllButton()).toBeEnabled();
});

test("Sync all stays busy until every run finishes, each row says Syncing, then one toast sums it up", async () => {
  const runs: Record<string, Record<string, unknown>> = {
    a1: { status: "running" },
    a2: { status: "running" },
  };
  const posts = syncable(runs);
  show([everyday, savings]);
  const user = userEvent.setup();
  const button = await syncAllButton();
  await user.click(button);

  await waitFor(() => expect(screen.getAllByText("Syncing")).toHaveLength(2));
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(button).toHaveAccessibleName("Sync all");
  // One request for the whole page, never one per account.
  expect(posts).toHaveLength(1);

  runs.a1 = finished("a1", { created: 5 });
  // Still busy: the other account is still syncing. (Runs are polled every 2s.)
  expect(
    await screen.findByText(/5 new transactions/i, {}, { timeout: 5000 }),
  ).toBeInTheDocument();
  expect(button).toHaveAttribute("aria-busy", "true");

  runs.a2 = finished("a2", { created: 7 });
  expect(
    await screen.findByText(
      "Synced 2 accounts · 12 new transactions.",
      {},
      { timeout: 5000 },
    ),
  ).toBeInTheDocument();
  await waitFor(() => expect(button).toHaveAttribute("aria-busy", "false"));
  expect(button).toBeEnabled();
});

test("nothing new is said as such", async () => {
  syncable({ a1: finished("a1") });
  show([everyday]);
  await userEvent.setup().click(await syncAllButton());
  expect(
    await screen.findByText("Synced 1 account · nothing new."),
  ).toBeInTheDocument();
});

test("an account that fails is named with the next step, its row says Failed, and the next Sync all retries it", async () => {
  const runs = {
    a1: finished("a1", { created: 2 }),
    a2: finished("a2", {
      failures: [{ account_id: "a2", status: "error" }],
    }),
  };
  const posts = syncable(runs);
  show([everyday, savings]);
  // Once the sync has run, the account carries its failure, as the server would say.
  server.use(
    http.get("/api/v1/accounts", () => {
      return HttpResponse.json([
        everyday,
        posts.length > 0
          ? {
              ...savings,
              last_sync_status: "error",
              last_sync_error: "ASPSP timed out",
            }
          : savings,
      ]);
    }),
  );
  const user = userEvent.setup();
  const button = await syncAllButton();
  await user.click(button);

  const toast = await screen.findByText(
    /Rainy-day savings couldn't sync: open Error details on its row/,
  );
  expect(toast).toHaveTextContent(/then Sync all again/);
  expect(toast).toHaveTextContent(/^Synced 1 account · 2 new transactions\./);
  const row = screen.getByRole("row", { name: /rainy-day savings/i });
  expect(await within(row).findByText("Failed")).toBeInTheDocument();
  expect(
    within(row).getByRole("button", {
      name: "Error details: Rainy-day savings",
    }),
  ).toBeInTheDocument();

  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
  await waitFor(() => expect(posts).toHaveLength(2));
});

test("accounts left waiting are named with why", async () => {
  syncable({ a1: finished("a1") }, [
    { account_id: "a2", reason: "rate_limited" },
  ]);
  show([everyday, savings]);
  await userEvent.setup().click(await syncAllButton());
  expect(
    await screen.findByText(
      /Skipped Rainy-day savings: the bank is limiting requests, so the next automatic sync tries again\./,
    ),
  ).toBeInTheDocument();
});

test("a run that crashes is named with its error and where to look", async () => {
  syncable({
    a1: { status: "failed", error: "The bank could not be reached." },
  });
  show([everyday]);
  await userEvent.setup().click(await syncAllButton());
  expect(
    await screen.findByText(
      /Joint everyday: the sync stopped with an error \(The bank could not be reached\.\)\. Admin → Jobs has the run/,
    ),
  ).toBeInTheDocument();
});

test("a sync that cannot run at all says why on the row and in the toast, with the fix", async () => {
  syncable({
    a1: finished("a1", {
      status: "not_configured",
      detail: "Enable Banking has no application ID yet.",
      synced: 0,
    }),
  });
  show([everyday]);
  await userEvent.setup().click(await syncAllButton());
  const row = screen.getByRole("row", { name: /joint everyday/i });
  expect(
    await within(row).findByText(
      "Couldn't sync: Enable Banking has no application ID yet.",
    ),
  ).toBeInTheDocument();
  expect(
    within(row).getByRole("link", { name: "Open Integrations" }),
  ).toHaveAttribute("href", "/admin/integrations");
  expect(
    await screen.findByText(
      /Nothing synced: Enable Banking has no application ID yet\. Finish setting up Enable Banking in Admin → Integrations, then Sync all again\./,
    ),
  ).toBeInTheDocument();
});

const kraken = {
  ...everyday,
  id: "k1",
  kind: "exchange",
  connection_id: null,
  aspsp_name: null,
  display_name: "Kraken",
  provider_name: "Kraken",
  product: null,
  iban_tail: null,
  transaction_count: 0,
};

/** A Kraken sync's finished run (`investments.kraken_sync`'s metadata). */
function krakenFinished(accountId: string, status = "ok") {
  return {
    status: "success",
    job_name: "investments.kraken_sync",
    started_at: "2026-10-15T12:00:01Z",
    finished_at: "2026-10-15T12:00:05Z",
    metadata: {
      status: "ok",
      synced: 1,
      by_status: { [status]: 1 },
      failures: status === "ok" ? [] : [{ account_id: accountId, status }],
      account_id: accountId,
    },
  };
}

test("Sync all follows Kraken runs to the end", async () => {
  const runs: Record<string, Record<string, unknown>> = {
    a1: { status: "running" },
    k1: { status: "running" },
  };
  syncable(runs);
  let overviews = 0;
  server.use(
    http.get("/api/v1/investments/overview", () => {
      overviews += 1;
      return HttpResponse.json({ detail: "not here" }, { status: 404 });
    }),
  );
  show([everyday, kraken]);
  const user = userEvent.setup();
  const button = await syncAllButton();
  await user.click(button);
  await waitFor(() => expect(screen.getAllByText("Syncing")).toHaveLength(2));

  runs.a1 = finished("a1", { created: 3 });
  expect(
    await screen.findByText(/3 new transactions/i, {}, { timeout: 5000 }),
  ).toBeInTheDocument();
  // Kraken's run is still going: so is Sync all.
  expect(button).toHaveAttribute("aria-busy", "true");
  const krakenRow = within(
    screen.getByRole("table", { name: "Kraken" }),
  ).getAllByRole("row")[1]!;
  expect(within(krakenRow).getByText("Syncing")).toBeInTheDocument();

  const before = overviews;
  runs.k1 = krakenFinished("k1");
  // Kraken has no transactions: never "nothing new".
  expect(
    await within(krakenRow).findByText(
      "✓ Synced just now",
      {},
      { timeout: 5000 },
    ),
  ).toBeInTheDocument();
  expect(
    await screen.findByText("Synced 2 accounts · 3 new transactions."),
  ).toBeInTheDocument();
  await waitFor(() => expect(button).toHaveAttribute("aria-busy", "false"));
  // Kraken's coins moved: the investments figures are read again.
  await waitFor(() => expect(overviews).toBeGreaterThan(before));
});

test("a Kraken key refused during Sync all is Kraken's to fix, never Enable Banking's", async () => {
  syncable({ k1: krakenFinished("k1", "credentials") });
  show([kraken], []);
  await userEvent.setup().click(await syncAllButton());
  const toast = await screen.findByText(
    /Kraken: Kraken refused the key\. Use Replace key on its card, then Sync all again\./,
    {},
    { timeout: 5000 },
  );
  expect(toast.textContent).not.toMatch(/Enable Banking/);
});

test("Sync all shows for a Kraken-only household and isn't blocked by banks waiting for a reconnect", async () => {
  show(
    [{ ...everyday, connection_status: "expired" }, kraken],
    [{ ...connection, status: "expired" }],
  );
  const button = await syncAllButton();
  expect(button).toBeEnabled();
  expect(screen.queryByText(/nothing can sync/i)).not.toBeInTheDocument();
});

test("a Kraken account waiting for a new key is left out by Sync all and named with Replace key", async () => {
  syncable({ a1: finished("a1") }, [
    { account_id: "k1", reason: "replace_key" },
  ]);
  show([everyday, { ...kraken, connection_status: "failed" }]);
  await userEvent.setup().click(await syncAllButton());
  expect(
    await screen.findByText(
      "Synced 1 account · nothing new. Kraken: Kraken refused the key. Use Replace key on its card, then Sync all again.",
      {},
      { timeout: 5000 },
    ),
  ).toBeInTheDocument();
  // Never shown as a run in progress.
  const krakenRow = within(
    screen.getByRole("table", { name: "Kraken" }),
  ).getAllByRole("row")[1]!;
  expect(within(krakenRow).queryByText("Syncing")).not.toBeInTheDocument();
});
