import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { NavigateFn } from "@/app/navigate";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, server } from "@/test/server";
import type { components } from "@/shared/api/schema";
import type { Line, Overview } from "./api";
import {
  accountFixture,
  coinLine,
  entryFixture,
  lineFixture,
  overviewFixture,
} from "./fixtures";
import { InvestmentsPage } from "./InvestmentsPage";

type JobRun = components["schemas"]["JobRunOut"];

// Local wall-clock times, so every "09:20" holds whatever zone the suite runs in.
const at = (day: number, hour: number, minute: number) =>
  new Date(2026, 9, day, hour, minute).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 24, 10, 0) });
});
afterEach(() => vi.useRealTimers());

const krakenAccount = accountFixture({
  id: "k1",
  kind: "exchange",
  display_name: "Kraken",
  manual_kind: null,
});
const wallet = accountFixture({
  id: "a-wallet",
  display_name: "Hardware wallet",
  manual_kind: "other",
});

const atKraken = (units: string) => ({
  account_id: "k1",
  display_name: "Kraken",
  units,
  by_hand: false,
});

/** A coin held only at Kraken: nothing about it is entered by hand. */
const krakenOnly = (overrides: Partial<Line> = {}) =>
  coinLine({
    accounts: [atKraken("1.2040000000")],
    can_buy_more: false,
    ...overrides,
  });

function renderPage(overview: Overview, navigate?: NavigateFn) {
  server.use(
    http.get("/api/v1/investments/overview", () => HttpResponse.json(overview)),
    http.get("/api/v1/accounts", () =>
      HttpResponse.json([krakenAccount, wallet, accountFixture()]),
    ),
  );
  render(
    <TestProviders navigate={navigate}>
      <InvestmentsPage />
    </TestProviders>,
  );
  return userEvent.setup();
}

const rowOf = async (name: string) => {
  const table = await screen.findByRole("table", { name: "Holdings" });
  return within(table).getByText(name).closest('[role="row"]') as HTMLElement;
};

test("a line held only at Kraken has no Buy, Sell or menu, and says it is synced from Kraken", async () => {
  renderPage(
    overviewFixture({
      groups: [{ kind: "crypto", value: "500.00", lines: [krakenOnly()] }],
    }),
  );
  const row = await rowOf("Example Coin");
  await waitFor(() =>
    expect(within(row).getByText("(Synced from Kraken)")).toHaveClass(
      "sr-only",
    ),
  );
  // Only its opener (ticker and name): no Buy, Sell or menu.
  expect(
    within(row)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["EXC, Example Coin"]);
});

test("a coin held at Kraken alone can be bought into another account, never Kraken", async () => {
  const recorded: unknown[] = [];
  server.use(
    http.post("/api/v1/investments/entries/preview", () =>
      HttpResponse.json({
        units_after: "0.5",
        cash: null,
        converted: false,
        children_after: [],
      }),
    ),
    http.post("/api/v1/investments/entries", async ({ request }) => {
      recorded.push(await request.json());
      return HttpResponse.json({
        entries: [entryFixture({ id: "e-w", account_id: "a-wallet" })],
        cash: null,
      });
    }),
  );
  const user = renderPage(
    overviewFixture({
      groups: [
        {
          kind: "crypto",
          value: "500.00",
          lines: [krakenOnly({ can_buy_more: true })],
        },
      ],
    }),
  );
  const row = await rowOf("Example Coin");
  // Nothing there to sell by hand, and nothing to edit.
  expect(
    within(row).queryByRole("button", { name: "Sell Example Coin · EXC" }),
  ).not.toBeInTheDocument();
  await user.click(
    within(row).getByRole("button", { name: "Buy Example Coin · EXC" }),
  );
  const dialog = within(await screen.findByRole("dialog", { name: "Buy EXC" }));
  const where = await dialog.findByLabelText("Bought at");
  expect(
    within(where)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual(["Broker One · EUR", "Hardware wallet · EUR"]);
  await user.selectOptions(where, "a-wallet");
  await user.type(dialog.getByLabelText("Units"), "0.5");
  const save = dialog.getByRole("button", { name: "Save" });
  await waitFor(() =>
    expect(
      document.getElementById(save.getAttribute("aria-describedby") ?? ""),
    ).toHaveTextContent("New holding: 0.5 EXC at Hardware wallet"),
  );
  await user.click(save);
  await waitFor(() =>
    expect(recorded).toEqual([
      expect.objectContaining({
        type: "buy",
        account_id: "a-wallet",
        units: "0.5",
      }),
    ]),
  );
});

test("a coin at Kraken with nowhere else to go says to add an account first", async () => {
  server.use(
    http.get("/api/v1/investments/overview", () =>
      HttpResponse.json(
        overviewFixture({
          groups: [
            {
              kind: "crypto",
              value: "500.00",
              lines: [krakenOnly({ can_buy_more: true })],
            },
          ],
        }),
      ),
    ),
    http.get("/api/v1/accounts", () => HttpResponse.json([krakenAccount])),
  );
  render(
    <TestProviders>
      <InvestmentsPage />
    </TestProviders>,
  );
  const user = userEvent.setup();
  const row = await rowOf("Example Coin");
  await user.click(
    within(row).getByRole("button", { name: "Buy Example Coin · EXC" }),
  );
  const dialog = within(await screen.findByRole("dialog", { name: "Buy EXC" }));
  expect(
    await dialog.findByText(/There's no account to record it in yet/),
  ).toBeInTheDocument();
  expect(dialog.queryByLabelText("Units")).not.toBeInTheDocument();
  expect(
    dialog.queryByRole("button", { name: "Save" }),
  ).not.toBeInTheDocument();
  expect(dialog.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
});

test("a line held by hand and at Kraken keeps Buy and Sell, and marks only Kraken's account", async () => {
  renderPage(
    overviewFixture({
      groups: [
        {
          kind: "crypto",
          value: "500.00",
          lines: [
            coinLine({
              accounts: [
                {
                  account_id: "a-wallet",
                  display_name: "Hardware wallet",
                  units: "0.9900000000",
                  by_hand: true,
                },
                atKraken("0.2100000000"),
              ],
            }),
          ],
        },
      ],
    }),
  );
  const row = await rowOf("Example Coin");
  expect(
    within(row).getByRole("button", { name: "Buy Example Coin · EXC" }),
  ).toBeInTheDocument();
  expect(
    within(row).getByRole("button", { name: "Sell Example Coin · EXC" }),
  ).toBeInTheDocument();
  const accounts = await within(row).findByText(/Hardware wallet/);
  await waitFor(() =>
    expect(accounts).toHaveTextContent(
      "Hardware wallet 0.99 · Kraken (Synced from Kraken) 0.21",
    ),
  );
});

test("a code no price source knows says so, and offers no other market", async () => {
  renderPage(
    overviewFixture({
      groups: [
        {
          kind: "other",
          value: "0.00",
          lines: [
            krakenOnly({
              instrument: {
                id: "i-abc",
                kind: "other",
                name: "ABC",
                symbol: "ABC",
                exchange: "Kraken",
                exchange_name: "Kraken",
                currency: "EUR",
                isin: null,
                coingecko_id: null,
                has_logo: false,
              },
              price: null,
              value: null,
            }),
          ],
        },
      ],
    }),
  );
  const row = await rowOf("ABC");
  // Its name is its code: the ticker alone, and no market (the account says Kraken).
  expect(within(row).getAllByText("ABC", { exact: true })).toHaveLength(1);
  expect(within(row).getByText("ABC", { exact: true })).toHaveClass(
    "font-semibold",
  );
  // Once the accounts say it is Kraken's: "Kraken" once, the account's own.
  await waitFor(() =>
    expect(within(row).getAllByText("Kraken", { exact: true })).toHaveLength(1),
  );
  expect(within(row).getByText("Kraken", { exact: true })).toHaveAttribute(
    "title",
    "Synced from Kraken",
  );
  const notice = row.nextElementSibling as HTMLElement;
  expect(
    await within(notice).findByText("No price source for ABC · not counted"),
  ).toBeInTheDocument();
  expect(
    within(notice).queryByRole("button", { name: "Change market" }),
  ).not.toBeInTheDocument();
});

test("a known coin at Kraken not priced yet waits for its price, with no other market offered", async () => {
  renderPage(
    overviewFixture({
      groups: [
        {
          kind: "crypto",
          value: "0.00",
          lines: [krakenOnly({ price: null, value: null })],
        },
      ],
    }),
  );
  const notice = (await rowOf("Example Coin"))
    .nextElementSibling as HTMLElement;
  expect(
    within(notice).getByText("No price yet. Next try within the hour."),
  ).toBeInTheDocument();
  expect(within(notice).queryByRole("button")).not.toBeInTheDocument();
});

test("a line entered by hand still offers another market when it has no price", async () => {
  renderPage(
    overviewFixture({
      groups: [
        {
          kind: "etf",
          value: "0.00",
          lines: [lineFixture({ price: null, value: null })],
        },
      ],
    }),
  );
  const notice = (await rowOf("Global Index Fund"))
    .nextElementSibling as HTMLElement;
  expect(
    within(notice).getByRole("button", { name: "Change market" }),
  ).toBeInTheDocument();
});

const exchange = (overrides: Partial<Overview["exchanges"][number]> = {}) => ({
  account_id: "k1",
  display_name: "Kraken",
  last_synced_at: at(24, 9, 20),
  last_sync_status: "ok",
  connected: true,
  ...overrides,
});

const header = async () =>
  (await screen.findByRole("button", { name: /^Refresh prices/ })).closest(
    "span",
  )!;

test("the header says when Kraken last synced, after the prices' time", async () => {
  renderPage(
    overviewFixture({
      prices_as_of: at(24, 9, 23),
      exchanges: [
        exchange(),
        exchange({ account_id: "k2", last_synced_at: at(23, 18, 5) }),
      ],
    }),
  );
  const line = await header();
  // The oldest of the two: the figures are as fresh as the stalest.
  expect(line.textContent).toMatch(
    /^Updated at 09:23·Kraken yesterday (18:05|6:05 PM)/,
  );
  expect(
    screen.getByRole("button", { name: "Refresh prices and Kraken" }),
  ).toBeInTheDocument();
});

test("a refused key says so in the header and links to Replace key on Integrations", async () => {
  renderPage(
    overviewFixture({
      exchanges: [exchange({ last_sync_status: "credentials" })],
    }),
  );
  await header();
  expect(screen.getByText("Kraken key refused")).toHaveClass("text-warning");
  expect(screen.getByRole("link", { name: "Replace key" })).toHaveAttribute(
    "href",
    "/admin/integrations?replaceKey=k1",
  );
});

test("a Kraken sync that hit a problem points to Accounts, where Sync is", async () => {
  renderPage(
    overviewFixture({
      exchanges: [exchange({ last_sync_status: "error", retry_at: null })],
    }),
  );
  await header();
  expect(
    screen.getByRole("button", { name: "Kraken sync" }),
  ).toHaveAccessibleDescription(
    "Last Kraken sync hit a problem. Details and Sync on Accounts.",
  );
});

test("while finpanel tries Kraken again on its own, the tip says when", async () => {
  renderPage(
    overviewFixture({
      exchanges: [
        exchange({ last_sync_status: "error", retry_at: at(24, 10, 25) }),
        exchange({
          account_id: "k2",
          last_sync_status: "error",
          retry_at: at(24, 10, 10),
        }),
      ],
    }),
  );
  await header();
  // The earliest try, in the household's clock (en-GB).
  expect(
    screen.getByRole("button", { name: "Kraken sync" }),
  ).toHaveAccessibleDescription(
    "Kraken isn't answering. finpanel tries again at 10:10.",
  );
});

test("a try whose time is long past reads as a problem, not a retry", async () => {
  renderPage(
    overviewFixture({
      exchanges: [
        exchange({ last_sync_status: "error", retry_at: at(24, 9, 50) }),
      ],
    }),
  );
  await header();
  expect(
    screen.getByRole("button", { name: "Kraken sync" }),
  ).toHaveAccessibleDescription(
    "Last Kraken sync hit a problem. Details and Sync on Accounts.",
  );
});

test("one failed Kraken account with no try to come outweighs another being retried", async () => {
  renderPage(
    overviewFixture({
      exchanges: [
        exchange({ last_sync_status: "error", retry_at: at(24, 10, 25) }),
        exchange({ account_id: "k2", last_sync_status: "error" }),
      ],
    }),
  );
  await header();
  expect(
    screen.getByRole("button", { name: "Kraken sync" }),
  ).toHaveAccessibleDescription(
    "Last Kraken sync hit a problem. Details and Sync on Accounts.",
  );
});

test("a disconnected Kraken says so, and the ↻ no longer names it", async () => {
  renderPage(overviewFixture({ exchanges: [exchange({ connected: false })] }));
  await header();
  expect(screen.getByText("Kraken disconnected")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Refresh prices" }),
  ).toBeInTheDocument();
});

const run = (
  id: string,
  job: string,
  status: JobRun["status"],
  metadata: Record<string, unknown> = {},
): JobRun => ({
  id,
  job_name: job,
  status,
  created_at: at(24, 10, 0),
  started_at: status === "queued" ? null : at(24, 10, 0),
  finished_at:
    status === "success" || status === "failed" ? at(24, 10, 0) : null,
  error: null,
  metadata,
  payload: {},
});

test("the ↻ spins until the Kraken runs finish too, then says what Kraken refused, with the way to Integrations", async () => {
  const state = { kraken: "running" as JobRun["status"] };
  let accountsRead = 0;
  const overview = overviewFixture({ exchanges: [exchange()] });
  server.use(
    http.get("/api/v1/investments/overview", () => HttpResponse.json(overview)),
    http.get("/api/v1/accounts", () => {
      accountsRead += 1;
      return HttpResponse.json([krakenAccount, wallet, accountFixture()]);
    }),
    http.post("/api/v1/investments/prices/refresh", () =>
      HttpResponse.json(
        {
          ...run("p1", "investments.refresh_prices", "queued"),
          exchange_runs: [
            {
              account_id: "k1",
              run: run("kr1", "investments.kraken_sync", "queued"),
            },
          ],
        },
        { status: 202 },
      ),
    ),
    http.get("/api/v1/jobs/runs/:id", ({ params }) =>
      HttpResponse.json(
        params.id === "p1"
          ? run("p1", "investments.refresh_prices", "success", {
              status: "ok",
              refreshed: 2,
              failed: 0,
            })
          : run(
              "kr1",
              "investments.kraken_sync",
              state.kraken,
              state.kraken === "success"
                ? {
                    status: "ok",
                    synced: 1,
                    failures: [{ account_id: "k1", status: "credentials" }],
                  }
                : {},
            ),
      ),
    ),
  );
  const navigate = vi.fn<NavigateFn>();
  render(
    <TestProviders navigate={navigate}>
      <InvestmentsPage />
    </TestProviders>,
  );
  const user = userEvent.setup();
  const refresh = await screen.findByRole("button", {
    name: "Refresh prices and Kraken",
  });
  await user.click(refresh);
  await waitFor(() => expect(refresh).toHaveAttribute("aria-busy", "true"));
  expect(screen.getByText("Refreshing prices and Kraken")).toHaveAttribute(
    "role",
    "status",
  );
  // The prices are done at the first poll; Kraken isn't: still spinning.
  await new Promise((r) => setTimeout(r, 2500));
  expect(refresh).toHaveAttribute("aria-busy", "true");

  const before = accountsRead;
  state.kraken = "success";
  await waitFor(() => expect(refresh).not.toHaveAttribute("aria-busy"), {
    timeout: 5000,
  });
  // Kraken's cash moved: the accounts are read again too.
  expect(accountsRead).toBeGreaterThan(before);
  expect(
    await screen.findByText(
      "Kraken refused the key: replace it in Integrations.",
    ),
  ).toBeInTheDocument();
  // The fix is on Integrations, with that key's form open.
  await user.click(screen.getByRole("button", { name: "Replace key" }));
  expect(navigate).toHaveBeenCalledWith({
    to: "/admin/integrations",
    search: { replaceKey: "k1" },
  });
});

test("the empty page offers Connect Kraken under Import, a link to the Kraken card on Integrations", async () => {
  renderPage(overviewFixture({ groups: [], split: [] }));
  const connect = await screen.findByRole("link", { name: "Connect Kraken" });
  expect(connect).toHaveAttribute("href", "/admin/integrations?kraken=connect");
  expect(connect).not.toHaveClass("bg-primary");
  const actions = connect.parentElement!;
  expect(
    [...actions.querySelectorAll("a, button")].map((b) => b.textContent),
  ).toEqual(["Trade", "Import", "Connect Kraken"]);
  // Connecting has one home: no form or dialog here.
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("API key")).not.toBeInTheDocument();
});

test("a refused key isn't synced by the ↻, so its label doesn't name Kraken", async () => {
  renderPage(
    overviewFixture({
      exchanges: [exchange({ last_sync_status: "credentials" })],
    }),
  );
  expect(
    await screen.findByRole("button", { name: "Refresh prices" }),
  ).toBeInTheDocument();
});

test("a line in an archived Kraken account is still marked as Kraken's", async () => {
  const archived = { ...krakenAccount, archived_at: "2026-10-20T10:00:00Z" };
  server.use(
    http.get("/api/v1/investments/overview", () =>
      HttpResponse.json(
        overviewFixture({
          groups: [
            {
              kind: "crypto",
              value: "500.00",
              lines: [krakenOnly({ accounts: [atKraken("1.2040000000")] })],
            },
          ],
        }),
      ),
    ),
    // The open accounts leave it out; the full list has it.
    http.get("/api/v1/accounts", ({ request }) =>
      HttpResponse.json(
        new URL(request.url).searchParams.get("include_archived")
          ? [archived, wallet]
          : [wallet],
      ),
    ),
  );
  render(<InvestmentsPage />, { wrapper: TestProviders });
  const row = await rowOf("Example Coin");
  await waitFor(() =>
    expect(within(row).getByText("(Synced from Kraken)")).toBeInTheDocument(),
  );
});
