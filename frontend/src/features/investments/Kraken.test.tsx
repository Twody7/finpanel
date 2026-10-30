import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, server } from "@/test/server";
import type { components } from "@/shared/api/schema";
import type { Line, Overview } from "./api";
import {
  accountFixture,
  coinLine,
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

function renderPage(overview: Overview) {
  server.use(
    http.get("/api/v1/investments/overview", () => HttpResponse.json(overview)),
    http.get("/api/v1/accounts", () =>
      HttpResponse.json([krakenAccount, wallet, accountFixture()]),
    ),
  );
  render(<InvestmentsPage />, { wrapper: TestProviders });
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
  expect(within(row).queryByRole("button")).not.toBeInTheDocument();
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

test("a refused key says so in the header and links to Replace key", async () => {
  renderPage(
    overviewFixture({
      exchanges: [exchange({ last_sync_status: "credentials" })],
    }),
  );
  await header();
  expect(screen.getByText("Kraken key refused")).toHaveClass("text-warning");
  expect(screen.getByRole("link", { name: "Replace key" })).toHaveAttribute(
    "href",
    "/admin/accounts?replaceKey=k1",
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

test("the ↻ spins until the Kraken runs finish too, then says what Kraken refused", async () => {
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
  render(<InvestmentsPage />, { wrapper: TestProviders });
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
    await screen.findByText("Kraken refused the key: replace it on Accounts."),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Replace key" }),
  ).toBeInTheDocument();
});

test("the empty page offers Connect Kraken under Import, in place, and focus goes to the page after", async () => {
  server.use(
    http.post("/api/v1/investments/kraken", () =>
      HttpResponse.json(
        {
          account: krakenAccount,
          sync_run: run("kr1", "investments.kraken_sync", "queued"),
        },
        { status: 201 },
      ),
    ),
    http.get("/api/v1/jobs/runs/:id", () =>
      HttpResponse.json(run("kr1", "investments.kraken_sync", "running")),
    ),
  );
  const user = renderPage(overviewFixture({ groups: [], split: [] }));
  const connect = await screen.findByRole("button", { name: "Connect Kraken" });
  const buttons = connect.parentElement!;
  expect(
    within(buttons)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Trade", "Import", "Connect Kraken"]);
  await user.click(connect);
  const dialog = await screen.findByRole("dialog", { name: "Connect Kraken" });
  await user.type(within(dialog).getByLabelText("API key"), "TestKey0000");
  await user.type(within(dialog).getByLabelText("Private key"), "dGVzdA==");
  await user.click(within(dialog).getByRole("button", { name: "Connect" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { name: "Investments", level: 1 }),
    ).toHaveFocus(),
  );
  // Its first sync is on its way: the button says so until the coins arrive.
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Connect Kraken" }),
    ).toHaveAttribute("aria-busy", "true"),
  );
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
