import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, problem, server } from "@/test/server";
import type { Overview } from "./api";
import {
  coinLine,
  entryFixture,
  lineFixture,
  overviewFixture,
} from "./fixtures";
import { InvestmentsPage } from "./InvestmentsPage";

// Local wall-clock times, so every "at 12:10" holds whatever zone the suite runs in.
const at = (day: number, hour: number, minute: number) =>
  new Date(2026, 9, day, hour, minute).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 24, 10, 0) });
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.removeItem("finpanel.hideAmounts");
});

function serve(overview: Overview) {
  const urls: URL[] = [];
  server.use(
    http.get("/api/v1/investments/overview", ({ request }) => {
      urls.push(new URL(request.url));
      return HttpResponse.json(overview);
    }),
  );
  return urls;
}

function renderPage(overview: Overview = overviewFixture()) {
  const urls = serve(overview);
  render(<InvestmentsPage />, { wrapper: TestProviders });
  return { urls, user: userEvent.setup() };
}

const holdings = async () => screen.findByRole("table", { name: "Holdings" });

/** The row of a line, found by its name in the Holding cell. */
const rowOf = async (name: string) => {
  const table = await holdings();
  const cell = within(table).getByText(name);
  return within(cell.closest('[role="row"]') as HTMLElement);
};

/** A never-priced line's notice: the row right after the line's own. */
const noticeOf = async (name: string) => {
  const table = await holdings();
  const row = within(table).getByText(name).closest('[role="row"]')!;
  return row.nextElementSibling as HTMLElement;
};

const kpis = async () =>
  within(
    await screen.findByRole("region", {
      name: "Your investments at a glance",
    }),
  );

test("groups holdings by kind with the accounts under each line", async () => {
  renderPage();
  expect(
    await screen.findByRole("heading", { name: "Investments", level: 1 }),
  ).toBeInTheDocument();
  const table = await holdings();
  // One rowgroup per kind, each headed by an h3, in the fixed kind order.
  const groups = within(table)
    .getAllByRole("rowgroup")
    .filter((g) => within(g).queryByRole("heading", { level: 3 }));
  expect(
    groups.map((g) => within(g).getByRole("heading", { level: 3 }).textContent),
  ).toEqual(["ETFs", "Crypto"]);
  expect(within(groups[0]!).getByText("Global Index Fund")).toBeInTheDocument();
  expect(within(groups[1]!).getByText("Example Coin")).toBeInTheDocument();
  // The column headers stay a table's, at every width.
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent),
  ).toEqual(["Holding", "Units", "Price", "Value", "Paid vs worth", "Actions"]);

  const index = await rowOf("Global Index Fund");
  // One account: just its name.
  expect(index.getByText("Broker One")).toBeInTheDocument();
  expect(index.getAllByText("€1,200.00").length).toBeGreaterThan(0);
  expect(index.getAllByText("+€200.00").length).toBeGreaterThan(0);

  // Several accounts: each with its units, trailing zeros trimmed.
  const coin = await rowOf("Example Coin");
  expect(coin.getByText(/Hardware wallet/)).toHaveTextContent(
    "Hardware wallet 0.9936 · Coin exchange 0.2104",
  );
  // A coin shows its symbol only: its "exchange" is the price source.
  expect(coin.queryByText(/CoinGecko/)).not.toBeInTheDocument();
  expect(coin.getAllByText(/EXC/).length).toBeGreaterThan(0);
});

test("never shows a child's name or units", async () => {
  const { urls } = renderPage(
    overviewFixture({
      owned_accounts: [
        {
          account_id: "a-child",
          display_name: "Junior savings",
          cash: { amount: "75.0000", currency: "EUR" },
          holdings_value: "640.00",
        },
      ],
    }),
  );
  await holdings();
  expect(screen.queryByText(/Junior savings/)).not.toBeInTheDocument();
  expect(screen.queryByText(/640/)).not.toBeInTheDocument();
  expect(screen.queryByText(/child/i)).not.toBeInTheDocument();
  // The household's own overview: no owner asked for.
  expect(urls.length).toBeGreaterThan(0);
  expect(urls.every((u) => !u.searchParams.has("owner"))).toBe(true);
});

test("flags a stale price with its age and leaves a never-priced line out of the total with a note", async () => {
  renderPage(
    overviewFixture({
      stale: 1,
      unpriced: 1,
      groups: [
        {
          kind: "etf",
          value: "1200.00",
          lines: [
            lineFixture({
              price: {
                amount: "100.0000000000",
                currency: "EUR",
                as_of: at(21, 9, 10),
                day: "2026-10-21",
                is_close: false,
                stale: true,
              },
            }),
          ],
        },
        {
          kind: "stock",
          value: "0.00",
          lines: [
            lineFixture({
              instrument: {
                id: "i-abc",
                kind: "stock",
                name: "Alpha Beta Corp",
                symbol: "ABC",
                exchange: "GER",
                exchange_name: "Xetra",
                currency: "EUR",
                isin: null,
                coingecko_id: null,
              },
              price: null,
              value: null,
              paid_vs_worth: null,
              next_price_at: at(24, 12, 10),
            }),
          ],
        },
      ],
    }),
  );
  const index = await rowOf("Global Index Fund");
  // Words, not colour alone; the time is there for hover and screen readers.
  expect(index.getAllByText("3 days old").length).toBeGreaterThan(0);
  expect(index.getAllByText("Price from Wed 21 Oct, 09:10").length).toBe(1);
  // Still counted: it has a value.
  expect(index.getAllByText("€1,200.00").length).toBeGreaterThan(0);

  const abc = await rowOf("Alpha Beta Corp");
  expect(abc.getAllByText("No price yet").length).toBeGreaterThan(0);
  expect(abc.getByText("Not counted")).toBeInTheDocument();
  expect(abc.getByText("Price paid not known")).toBeInTheDocument();

  const band = await kpis();
  expect(
    band.getByText("1 holding has no price yet and isn't counted"),
  ).toBeInTheDocument();
  // The header says how many prices are out of date.
  expect(screen.getByText(/1 price is out of date/)).toBeInTheDocument();
});

test("a never-priced line says 'No price for ABC on Xetra yet. finpanel will try again at 12:10.' with Choose another market", async () => {
  const { user } = renderPage(
    overviewFixture({
      unpriced: 1,
      groups: [
        {
          kind: "stock",
          value: "0.00",
          lines: [
            lineFixture({
              instrument: {
                id: "i-abc",
                kind: "stock",
                name: "Alpha Beta Corp",
                symbol: "ABC",
                exchange: "GER",
                exchange_name: "Xetra",
                currency: "EUR",
                isin: null,
                coingecko_id: null,
              },
              price: null,
              value: null,
              paid_vs_worth: null,
              next_price_at: at(24, 12, 10),
            }),
          ],
        },
      ],
    }),
  );
  const notice = await noticeOf("Alpha Beta Corp");
  // A row of its own, one cell across the six columns: never read as a seventh column.
  expect(notice).toHaveAttribute("role", "row");
  const cells = within(notice).getAllByRole("cell");
  expect(cells).toHaveLength(1);
  expect(cells[0]).toHaveAttribute("aria-colspan", "6");
  const abc = within(notice);
  // The market by its name, never Yahoo's code.
  expect(
    abc.getByText(
      "No price for ABC on Xetra yet. finpanel will try again at 12:10.",
    ),
  ).toBeInTheDocument();
  // A button, not a link: it opens a dialog.
  await user.click(abc.getByRole("button", { name: "Choose another market" }));
  expect(
    await screen.findByRole("dialog", {
      name: "Choose another market for ABC",
    }),
  ).toBeInTheDocument();
});

test("without a next try time, a never-priced line says when finpanel tries again in words", async () => {
  renderPage(
    overviewFixture({
      unpriced: 1,
      groups: [
        {
          kind: "crypto",
          value: "0.00",
          lines: [coinLine({ price: null, value: null, next_price_at: null })],
        },
      ],
      split: [],
    }),
  );
  const coin = within(await noticeOf("Example Coin"));
  expect(
    coin.getByText(
      "No price for EXC yet. finpanel will try again within the hour.",
    ),
  ).toBeInTheDocument();
});

test("shows Since January with what was added beside it", async () => {
  renderPage();
  const band = await kpis();
  const year = band.getByText("Since January").parentElement!;
  expect(within(year).getByText("+€300.00")).toBeInTheDocument();
  // The percentage is the market's part, and says so beside money added.
  expect(year).toHaveTextContent("+21.4% from the market · €200.00 added");
  // The month's close, with nothing added: no "added" part.
  const month = band.getByText("Since September close").parentElement!;
  expect(within(month).getByText("+€50.00")).toBeInTheDocument();
  expect(month).toHaveTextContent("+3.0%");
  expect(month).not.toHaveTextContent("added");
  // A gain is green; the worth and Paid vs worth are there too.
  expect(within(year).getByText("+€300.00").closest(".text-success")).not.toBe(
    null,
  );
  expect(band.getByText("Worth today").parentElement!).toHaveTextContent(
    "€1,700.00",
  );
  expect(band.getByText("Across 3 accounts")).toBeInTheDocument();
  expect(band.getByText("Paid vs worth").parentElement!).toHaveTextContent(
    "+€200.00Only where the price paid is known",
  );
});

test("a fall is signed, not red, and money taken out says so", async () => {
  renderPage(
    overviewFixture({
      since_month: {
        base_day: "2026-09-30",
        change: "-80.00",
        pct: "-4.49",
        added: "-120.00",
      },
    }),
  );
  const band = await kpis();
  const month = band.getByText("Since September close").parentElement!;
  const figure = within(month).getByText("−€80.00");
  expect(figure.closest(".text-danger")).toBe(null);
  expect(figure.closest(".text-success")).toBe(null);
  expect(month).toHaveTextContent("−4.5% from the market · €120.00 taken out");
});

test("shows the first snapshot's day when there is no year-end yet", async () => {
  renderPage(
    overviewFixture({
      since_month: {
        base_day: "2026-10-23",
        change: "12.00",
        pct: "0.71",
        added: "0.00",
      },
      since_year: {
        base_day: "2026-10-23",
        change: "12.00",
        pct: "0.71",
        added: "0.00",
      },
    }),
  );
  const band = await kpis();
  // Both changes start on the same day: one cell, not two identical figures.
  expect(band.getAllByText("Since 23 Oct")).toHaveLength(1);
  expect(band.queryByText("Since January")).not.toBeInTheDocument();
  expect(band.queryByText(/close$/)).not.toBeInTheDocument();
  expect(band.getAllByText("+€12.00")).toHaveLength(1);
});

test("before the first valuation the changes wait for tonight", async () => {
  renderPage(
    overviewFixture({
      since_month: null,
      since_year: null,
      paid_vs_worth: null,
    }),
  );
  const band = await kpis();
  expect(band.getAllByText("Ready after tonight's valuation")).toHaveLength(2);
  expect(
    band.getByText("Add a price when you record a buy to see this"),
  ).toBeInTheDocument();
});

test.each([
  ["pt-PT", "12,345"],
  ["en-GB", "12.345"],
])(
  "broker cash of 12.3450 in a %s household is prefilled as %s and accepted untouched",
  async (locale, shown) => {
    server.use(
      http.get("/api/v1/household", () =>
        HttpResponse.json({
          id: "h",
          name: "My household",
          base_currency: "EUR",
          locale,
          number_format: "auto",
          setup_completed: true,
          setup_progress: {},
        }),
      ),
      http.get("/api/v1/accounts", () =>
        HttpResponse.json([
          {
            id: "a-broker",
            kind: "manual",
            connection_id: null,
            aspsp_name: null,
            connection_status: null,
            display_name: "Broker One",
            provider_name: null,
            product: null,
            iban_tail: null,
            currency: "EUR",
            manual_kind: "broker_cash",
            in_expenses: false,
            sync_interval_hours: 6,
            history_days: 90,
            last_synced_at: null,
            last_sync_status: null,
            last_sync_error: null,
            archived_at: null,
            transaction_count: 0,
            balance: {
              amount: "12.3450",
              currency: "EUR",
              balance_type: "manual",
              reference_date: null,
              source: "manual",
              captured_at: at(21, 10, 0),
            },
          },
        ]),
      ),
    );
    const puts: unknown[] = [];
    server.use(
      http.put("/api/v1/accounts/:id/balance", async ({ request, params }) => {
        const body = (await request.json()) as { amount: string };
        puts.push({ id: params.id, ...body });
        return HttpResponse.json({
          amount: body.amount,
          currency: "EUR",
          balance_type: "manual",
          reference_date: null,
          source: "manual",
          captured_at: at(24, 10, 0),
        });
      }),
    );
    const base = overviewFixture();
    const { user } = renderPage({
      ...base,
      broker_cash: [
        { ...base.broker_cash[0]!, amount: "12.3450", currency: "EUR" },
      ],
    });
    const cash = within(
      await screen.findByRole("region", {
        name: "Cash at brokers and exchanges",
      }),
    );
    await user.click(
      await cash.findByRole("button", {
        name: "Update the cash at Broker One",
      }),
    );
    const dialog = within(
      await screen.findByRole("dialog", { name: "Cash at Broker One" }),
    );
    const field = dialog.getByLabelText("Balance in EUR");
    await waitFor(() => expect(field).toHaveValue(shown));
    await user.tab();
    expect(
      dialog.queryByText("Enter the balance as a number, like 3685.50."),
    ).not.toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(puts).toEqual([{ id: "a-broker", amount: "12.345" }]),
    );
  },
);

test("broker cash sits under its own heading and is not in Worth today", async () => {
  server.use(
    http.get("/api/v1/accounts", () =>
      HttpResponse.json([
        {
          id: "a-broker",
          kind: "manual",
          connection_id: null,
          aspsp_name: null,
          connection_status: null,
          display_name: "Broker One",
          provider_name: null,
          product: null,
          iban_tail: null,
          currency: "EUR",
          manual_kind: "broker_cash",
          in_expenses: false,
          sync_interval_hours: 6,
          history_days: 90,
          last_synced_at: null,
          last_sync_status: null,
          last_sync_error: null,
          archived_at: null,
          transaction_count: 0,
          balance: {
            amount: "350.0000",
            currency: "EUR",
            balance_type: "manual",
            reference_date: null,
            source: "manual",
            captured_at: at(21, 10, 0),
          },
        },
      ]),
    ),
  );
  const puts: unknown[] = [];
  server.use(
    http.put("/api/v1/accounts/:id/balance", async ({ request, params }) => {
      const body = (await request.json()) as { amount: string };
      puts.push({ id: params.id, ...body });
      return HttpResponse.json({
        amount: body.amount,
        currency: "EUR",
        balance_type: "manual",
        reference_date: null,
        source: "manual",
        captured_at: at(24, 10, 0),
      });
    }),
  );
  const { user } = renderPage();
  const cash = within(
    await screen.findByRole("region", {
      name: "Cash at brokers and exchanges",
    }),
  );
  expect(
    cash.getByText(
      "Not in the investments total. It counts in Cash available on your Dashboard.",
    ),
  ).toBeInTheDocument();
  expect(cash.getByText("Broker One")).toBeInTheDocument();
  expect(cash.getByText("€350.00")).toBeInTheDocument();
  expect(await cash.findByText(/^Updated/)).toHaveTextContent(
    "Updated 3 days ago",
  );
  // The total is the holdings' worth alone: 1,700, not 2,050.
  const band = await kpis();
  expect(band.getByText("Worth today").parentElement!).toHaveTextContent(
    "€1,700.00",
  );
  expect(screen.queryByText("€2,050.00")).not.toBeInTheDocument();

  // Update: one field, the same one Manage account uses.
  await user.click(
    cash.getByRole("button", { name: "Update the cash at Broker One" }),
  );
  const dialog = within(
    await screen.findByRole("dialog", { name: "Cash at Broker One" }),
  );
  const field = dialog.getByLabelText("Balance in EUR");
  expect(field).toHaveFocus();
  expect(
    dialog.getByText("Currently €350.00. Set it to what Broker One shows."),
  ).toBeInTheDocument();
  await user.clear(field);
  await user.type(field, "abc");
  await user.tab();
  expect(
    dialog.getByText("Enter the balance as a number, like 3685.50."),
  ).toBeInTheDocument();
  // A thousands separator is no decimal comma: "3,685" is refused, never saved as 3.685.
  await user.clear(field);
  await user.type(field, "3,685");
  await user.tab();
  expect(
    dialog.getByText("Enter the balance as a number, like 3685.50."),
  ).toBeInTheDocument();
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(puts).toEqual([]);
  await user.clear(field);
  await user.type(field, "400");
  await user.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(puts).toEqual([{ id: "a-broker", amount: "400" }]),
  );
  expect(
    await screen.findByText("Cash at Broker One set to €400.00."),
  ).toBeInTheDocument();
  // Undo puts the previous balance back.
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(puts).toEqual([
      { id: "a-broker", amount: "400" },
      { id: "a-broker", amount: "350.0000" },
    ]),
  );
});

test("an empty household sees the ways to start", async () => {
  const { user } = renderPage(
    overviewFixture({
      worth: "0.00",
      prices_as_of: null,
      since_month: null,
      since_year: null,
      paid_vs_worth: null,
      split: [],
      groups: [],
      accounts: [],
    }),
  );
  expect(
    await screen.findByRole("heading", { name: "No investments yet" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      "Record what you hold and finpanel keeps its value current: prices arrive on their own during the day.",
    ),
  ).toBeInTheDocument();
  // Nothing to sum yet: no band, no split, no Holdings card, no promises of later versions.
  expect(
    screen.queryByRole("region", { name: "Your investments at a glance" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("Split by kind")).not.toBeInTheDocument();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(screen.queryByText(/coming soon/i)).not.toBeInTheDocument();
  expect(screen.queryByText(/prices from/i)).not.toBeInTheDocument();
  // The cash still shows.
  expect(
    screen.getByRole("region", { name: "Cash at brokers and exchanges" }),
  ).toBeInTheDocument();
  // The one way to start is a real button that opens the dialog.
  const buttons = screen.getAllByRole("button", { name: "Record a buy" });
  expect(buttons).toHaveLength(1);
  await user.click(buttons[0]!);
  expect(
    await screen.findByRole("dialog", { name: "Record a buy" }),
  ).toBeInTheDocument();
});

test("the header says how fresh the prices are", async () => {
  renderPage(overviewFixture({ prices_as_of: at(24, 9, 10) }));
  const line = await screen.findByText(/^Prices from/);
  expect(line).toHaveTextContent("Prices from today, 09:10");
  // The time is a <time>, for assistive tech and the machine-readable instant.
  expect(line.querySelector("time")).toHaveAttribute("dateTime", at(24, 9, 10));
});

test("prices from an earlier day name it", async () => {
  renderPage(overviewFixture({ prices_as_of: at(23, 20, 10) }));
  expect(await screen.findByText(/^Prices from/)).toHaveTextContent(
    "Prices from yesterday, 20:10",
  );
});

test("units dated after today show beside the units, not in them", async () => {
  renderPage(
    overviewFixture({
      groups: [
        {
          kind: "etf",
          value: "1200.00",
          lines: [
            lineFixture({
              upcoming: { units: "2.0000000000", day: "2026-10-25" },
            }),
          ],
        },
      ],
      split: [{ kind: "etf", value: "1200.00", pct: "100.00" }],
    }),
  );
  const index = await rowOf("Global Index Fund");
  expect(index.getAllByText("+2 from 25 Oct").length).toBeGreaterThan(0);
});

test("one kind needs no split; two or more get a bar with a legend", async () => {
  serve(
    overviewFixture({
      groups: [{ kind: "etf", value: "1200.00", lines: [lineFixture()] }],
      split: [{ kind: "etf", value: "1200.00", pct: "100.00" }],
    }),
  );
  const { unmount } = render(<InvestmentsPage />, { wrapper: TestProviders });
  await holdings();
  expect(screen.queryByText("Split by kind")).not.toBeInTheDocument();
  unmount();

  renderPage();
  const split = within(
    await screen.findByRole("region", { name: "Split by kind" }),
  );
  const items = split.getAllByRole("listitem");
  expect(items.map((i) => i.textContent)).toEqual([
    "ETFs71%€1,200.00",
    "Crypto29%€500.00",
  ]);
});

test("each line offers Bought more and a menu with Sold, Edit units and History", async () => {
  const { user } = renderPage();
  const index = await rowOf("Global Index Fund");
  await user.click(
    index.getByRole("button", { name: "Bought more Global Index Fund · GIX" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Bought more GIX" });
  await user.click(
    within(dialog).getAllByRole("button", { name: "Close" })[0]!,
  );

  for (const [item, title] of [
    ["Sold", "Sold GIX"],
    ["Edit units", "Edit units of GIX"],
    ["History", "History of GIX"],
  ] as const) {
    await user.click(
      index.getByRole("button", { name: "More for Global Index Fund · GIX" }),
    );
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual([
      "Sold",
      "Edit units",
      "History",
    ]);
    await user.click(screen.getByRole("menuitem", { name: item }));
    const opened = await screen.findByRole("dialog", { name: title });
    await user.click(
      within(opened).getAllByRole("button", { name: "Close" })[0]!,
    );
  }

  // Record a buy is the Holdings card's one primary action.
  await user.click(screen.getByRole("button", { name: "Record a buy" }));
  expect(
    await screen.findByRole("dialog", { name: "Record a buy" }),
  ).toBeInTheDocument();
});

test("a line in an archived account offers History only and says the account is archived", async () => {
  renderPage(
    overviewFixture({
      groups: [
        {
          kind: "etf",
          value: "1200.00",
          lines: [
            lineFixture({
              accounts: [
                {
                  account_id: "a-old",
                  display_name: "Old broker",
                  units: "12.0000000000",
                  by_hand: false,
                },
              ],
              can_buy_more: false,
            }),
          ],
        },
      ],
      split: [],
    }),
  );
  const index = await rowOf("Global Index Fund");
  expect(await index.findByText("Old broker (archived)")).toBeInTheDocument();
  expect(
    index.queryByRole("button", { name: /^Bought more/ }),
  ).not.toBeInTheDocument();
  // Its entries can still be read (M14): History, read-only there.
  const { user } = { user: userEvent.setup() };
  await user.click(
    index.getByRole("button", { name: "More for Global Index Fund · GIX" }),
  );
  expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual([
    "History",
  ]);
  await user.click(screen.getByRole("menuitem", { name: "History" }));
  expect(
    await screen.findByRole("dialog", { name: "History of GIX" }),
  ).toBeInTheDocument();
});

const soldOutLine = () =>
  lineFixture({
    units: "0.0000000000",
    price: null,
    value: "0.0000",
    paid_vs_worth: null,
    can_buy_more: false,
    sold_out: true,
    accounts: [
      {
        account_id: "a-broker",
        display_name: "Broker One",
        units: "0.0000000000",
        by_hand: true,
      },
    ],
  });

test("a line sold out stays listed, muted, with History to correct a mistaken sale", async () => {
  const { user } = renderPage(
    overviewFixture({
      groups: [
        { kind: "etf", value: "0.0000", lines: [soldOutLine()] },
        { kind: "crypto", value: "500.00", lines: [coinLine()] },
      ],
    }),
  );
  const index = await rowOf("Global Index Fund");
  expect(index.getByText("Sold out")).toBeInTheDocument();
  expect(
    index.getByText(
      "Held no more. It stays here for 30 days after its last entry, so History can still correct it.",
    ),
  ).toBeInTheDocument();
  expect(index.getByText("Global Index Fund")).toHaveClass("text-text-muted");
  expect(index.getAllByText("€0.00")[0]).toHaveClass("text-text-muted");
  // No Bought more, and no never-priced notice: a price for it no longer matters.
  expect(
    index.queryByRole("button", { name: /^Bought more/ }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Choose another market" }),
  ).not.toBeInTheDocument();
  await user.click(
    index.getByRole("button", { name: "More for Global Index Fund · GIX" }),
  );
  expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual([
    "History",
  ]);
  await user.click(screen.getByRole("menuitem", { name: "History" }));
  expect(
    await screen.findByRole("dialog", { name: "History of GIX" }),
  ).toBeInTheDocument();
});

test("a priced line with no exchange rate says so, not that it has no price", async () => {
  renderPage(
    overviewFixture({
      unpriced: 1,
      groups: [
        {
          kind: "etf",
          value: "0.00",
          lines: [
            lineFixture({
              value: null,
              paid_vs_worth: null,
              price: {
                amount: "512.0000000000",
                currency: "TWD",
                as_of: "2026-10-24T08:10:00Z",
                day: "2026-10-24",
                is_close: false,
                stale: false,
              },
            }),
          ],
        },
        { kind: "crypto", value: "500.00", lines: [coinLine()] },
      ],
    }),
  );
  const index = await rowOf("Global Index Fund");
  expect(index.getByText("Not counted")).toBeInTheDocument();
  expect(index.getByText("No exchange rate for TWD")).toBeInTheDocument();
  const band = await kpis();
  expect(
    band.getByText("1 holding has no exchange rate for TWD and isn't counted"),
  ).toBeInTheDocument();
  expect(band.queryByText(/no price yet/)).not.toBeInTheDocument();
  // It has a price, so no notice offers another market.
  expect(
    screen.queryByRole("button", { name: "Choose another market" }),
  ).not.toBeInTheDocument();
});

test("a tiny holding is a holding: units are compared at their own scale", async () => {
  renderPage(
    overviewFixture({
      unpriced: 1,
      groups: [
        {
          kind: "etf",
          value: "0.00",
          lines: [
            lineFixture({ price: null, value: null, paid_vs_worth: null }),
          ],
        },
        {
          kind: "crypto",
          value: "3.00",
          lines: [
            coinLine({
              units: "0.0000500000",
              value: "3.00",
              upcoming: { units: "1.0000000000", day: "2026-10-25" },
            }),
          ],
        },
      ],
    }),
  );
  const band = await kpis();
  // A priced line holds something: the figures are figures, not "waiting for a price".
  expect(
    band.queryByText("Shown once a price arrives"),
  ).not.toBeInTheDocument();
  const coin = await rowOf("Example Coin");
  expect(coin.getAllByText("€3.00").length).toBeGreaterThan(0);
});

test("Hide amounts blurs units as well as money", async () => {
  localStorage.setItem("finpanel.hideAmounts", "true");
  renderPage(
    overviewFixture({
      groups: [
        {
          kind: "etf",
          value: "1200.00",
          lines: [
            lineFixture({
              upcoming: { units: "2.0000000000", day: "2026-10-25" },
            }),
          ],
        },
        { kind: "crypto", value: "500.00", lines: [coinLine()] },
      ],
    }),
  );
  // Units dated after today too: "+2" is a unit count like any other.
  const index = await rowOf("Global Index Fund");
  const upcoming = index.getAllByText("+2");
  expect(upcoming.length).toBeGreaterThan(0);
  for (const units of upcoming) {
    expect(units.closest('[aria-hidden="true"]')).not.toBe(null);
  }
  const coin = await rowOf("Example Coin");
  // Units times the visible price would give the amount away: they blur too, and screen
  // readers hear "hidden" in their place.
  for (const units of coin.getAllByText(/^(0\.9936|0\.2104|1\.204)$/)) {
    expect(units.closest('[aria-hidden="true"]')).not.toBe(null);
  }
  expect(coin.getAllByText("hidden").length).toBeGreaterThan(3);
});

test("a failed load says why", async () => {
  server.use(
    http.get("/api/v1/investments/overview", () =>
      problem(503, "unavailable", "The prices could not be read."),
    ),
  );
  render(<InvestmentsPage />, { wrapper: TestProviders });
  expect(
    await screen.findByText("The prices could not be read."),
  ).toBeInTheDocument();
});

test("a failed refresh keeps the figures already shown", async () => {
  serve(overviewFixture());
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(<InvestmentsPage />, {
    wrapper: ({ children }) => (
      <TestProviders queryClient={queryClient}>{children}</TestProviders>
    ),
  });
  await holdings();
  server.use(
    http.get("/api/v1/investments/overview", () =>
      problem(503, "unavailable", "The prices could not be read."),
    ),
  );
  await queryClient.refetchQueries({ queryKey: ["investments"] });
  expect(screen.getByRole("table", { name: "Holdings" })).toBeInTheDocument();
  expect(
    screen.queryByText("The prices could not be read."),
  ).not.toBeInTheDocument();
});

test("selling everything of a line moves focus to the Holdings heading once the line has gone", async () => {
  let sold = false;
  server.use(
    http.get("/api/v1/investments/overview", () =>
      HttpResponse.json(
        sold
          ? overviewFixture({
              groups: [
                { kind: "crypto", value: "500.00", lines: [coinLine()] },
              ],
            })
          : overviewFixture(),
      ),
    ),
    http.post("/api/v1/investments/entries/preview", () =>
      HttpResponse.json({ units_after: "0", cash: null, converted: false }),
    ),
    http.post("/api/v1/investments/entries", () => {
      sold = true;
      return HttpResponse.json({
        entries: [
          {
            ...entryFixture({ id: "e-sold", type: "sell" }),
            units: "-12.0000000000",
          },
        ],
        cash: null,
      });
    }),
  );
  render(<InvestmentsPage />, { wrapper: TestProviders });
  const user = userEvent.setup();
  const index = await rowOf("Global Index Fund");
  await user.click(
    index.getByRole("button", { name: "More for Global Index Fund · GIX" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Sold" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Sold GIX" }),
  );
  await user.type(await dialog.findByLabelText("Units"), "12");
  await user.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  expect(screen.queryByText("Global Index Fund")).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Holdings" })).toHaveFocus();
});

// The browser pass (QA): what jsdom can hold to.

test("lines name their market, never Yahoo's code", async () => {
  renderPage();
  const index = await rowOf("Global Index Fund");
  expect(index.getAllByText(/GIX · Xetra/).length).toBeGreaterThan(0);
  expect(index.queryByText(/GER/)).not.toBeInTheDocument();
});

test("a stale close says the day it closed, and its age from that day", async () => {
  renderPage(
    overviewFixture({
      stale: 1,
      groups: [
        {
          kind: "etf",
          value: "1200.00",
          lines: [
            lineFixture({
              price: {
                amount: "100.0000000000",
                currency: "EUR",
                // The close of 20 Oct, stored at that day's last second (UTC).
                as_of: "2026-10-20T23:59:59Z",
                day: "2026-10-20",
                is_close: true,
                stale: true,
              },
            }),
          ],
        },
      ],
      split: [{ kind: "etf", value: "1200.00", pct: "100.00" }],
    }),
  );
  const index = await rowOf("Global Index Fund");
  // 20 Oct to today (24 Oct): four days, whatever the zone.
  expect(index.getAllByText("4 days old").length).toBeGreaterThan(0);
  expect(index.getAllByText("Closing price of Tue 20 Oct").length).toBe(1);
  expect(index.queryByText(/21 Oct/)).not.toBeInTheDocument();
});

test("a line with only units still to come shows no value rather than €0.00", async () => {
  renderPage(
    overviewFixture({
      groups: [
        {
          kind: "etf",
          value: "0.00",
          lines: [
            lineFixture({
              units: "0.0000000000",
              value: "0.0000",
              paid_vs_worth: null,
              upcoming: { units: "3.0000000000", day: "2026-10-25" },
            }),
          ],
        },
      ],
      split: [],
    }),
  );
  const index = await rowOf("Global Index Fund");
  expect(index.getByText("Not held yet")).toBeInTheDocument();
  expect(index.queryByText("€0.00")).not.toBeInTheDocument();
});

test("holdings no source has priced yet read as waiting for a price, not as €0.00 changes", async () => {
  renderPage(
    overviewFixture({
      worth: "0.00",
      unpriced: 1,
      accounts: [{ account_id: "a-broker", value: "0.0000" }],
      groups: [
        {
          kind: "etf",
          value: "0.00",
          lines: [
            lineFixture({ price: null, value: null, paid_vs_worth: null }),
          ],
        },
      ],
      split: [],
    }),
  );
  const band = await kpis();
  expect(band.queryByText(/Across 0 accounts/)).not.toBeInTheDocument();
  expect(
    band.getByText("1 holding has no price yet and isn't counted"),
  ).toBeInTheDocument();
  expect(band.getAllByText("Shown once a price arrives")).toHaveLength(2);
  expect(band.queryByText("+€50.00")).not.toBeInTheDocument();
});
