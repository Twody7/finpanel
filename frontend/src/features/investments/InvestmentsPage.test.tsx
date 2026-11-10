import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, problem, server } from "@/test/server";
import type { Overview } from "./api";
import type { RecentEntry } from "./api";
import {
  coinLine,
  entryFixture,
  lineFixture,
  overviewFixture,
  recentFixture,
} from "./fixtures";
import { InvestmentsPage } from "./InvestmentsPage";
import { DAY_SLOT, PRICE_HEADER_INSET } from "./units";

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
  // Each heading carries its kind's badge, the By kind legend's: its icon on its tint.
  const badge = (g: HTMLElement) =>
    within(g).getByRole("heading", { level: 3 }).previousElementSibling!;
  expect(badge(groups[0]!)).toHaveClass("size-5", "bg-chart-1/20");
  expect(badge(groups[0]!).querySelector("svg")).toHaveClass("lucide-boxes");
  expect(badge(groups[1]!)).toHaveClass("bg-chart-6/20");
  expect(badge(groups[1]!).querySelector("svg")).toHaveClass("lucide-bitcoin");
  // The column headers stay a table's, at every width; four of them order the lines, by
  // value, largest first, until someone picks another order.
  const headers = within(table).getAllByRole("columnheader");
  expect(
    headers.map(
      (h) => within(h).queryByRole("button")?.textContent ?? h.textContent,
    ),
  ).toEqual(["Holding", "Units", "Price", "Value", "Actions"]);
  expect(headers.map((h) => h.getAttribute("aria-sort"))).toEqual([
    null,
    null,
    null,
    "descending",
    null,
  ]);
  // Paid vs worth is gone, everywhere.
  expect(screen.queryByText(/Paid vs worth/)).not.toBeInTheDocument();

  const index = await rowOf("Global Index Fund");
  // One account: just its name.
  expect(index.getByText("Broker One")).toBeInTheDocument();
  expect(index.getAllByText("€1,200.00").length).toBeGreaterThan(0);
  // No logo kept for it: its letter, silent beside the name.
  expect(index.getByText("G")).toHaveAttribute("aria-hidden", "true");
  expect(within(table).queryAllByRole("img")).toHaveLength(0);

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
                day_change_pct: null,
                base_amount: "100.0000000000",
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
                has_logo: false,
              },
              price: null,
              value: null,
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
  // A dash to the eye; words for screen readers.
  expect(abc.getAllByText("No price yet").length).toBeGreaterThan(0);
  expect(abc.getByText("Not counted")).toHaveClass("sr-only");

  // Worth today names what it leaves out behind a warning ⓘ after "Across N accounts".
  const band = await kpis();
  const worth = band.getByText("Worth today").parentElement!;
  expect(worth).toHaveTextContent("Across 3 accounts");
  const leftOut = within(worth).getByRole("button", {
    name: "1 holding isn't counted",
  });
  expect(leftOut).toHaveAccessibleDescription("No price: ABC");
  expect(leftOut.querySelector("svg")).toHaveClass("text-warning");
  // The header names the prices out of date behind its own ⓘ.
  expect(
    screen.getByRole("button", { name: "1 price is out of date" }),
  ).toHaveAccessibleDescription("Out of date: GIX");
});

test("a never-priced line says 'No price yet. Next try at 12:10.' with Change market", async () => {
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
                has_logo: false,
              },
              price: null,
              value: null,
              next_price_at: at(24, 12, 10),
            }),
          ],
        },
      ],
    }),
  );
  const notice = await noticeOf("Alpha Beta Corp");
  // A row of its own, one cell across the five columns: never read as a sixth column.
  expect(notice).toHaveAttribute("role", "row");
  const cells = within(notice).getAllByRole("cell");
  expect(cells).toHaveLength(1);
  expect(cells[0]).toHaveAttribute("aria-colspan", "5");
  const abc = within(notice);
  expect(abc.getByText("No price yet. Next try at 12:10.")).toBeInTheDocument();
  // A button, not a link: it opens a dialog.
  await user.click(abc.getByRole("button", { name: "Change market" }));
  expect(
    await screen.findByRole("dialog", { name: "Change market for ABC" }),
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
    coin.getByText("No price yet. Next try within the hour."),
  ).toBeInTheDocument();
});

test("Last 30 days and Since January: the amount, then the market's part with an arrow", async () => {
  renderPage();
  const band = await kpis();
  const year = band.getByText("Since January").parentElement!;
  const amount = within(year).getByText("+€300.00");
  // A gain is green.
  expect(amount.closest(".text-success")).not.toBe(null);
  // The %: the market's part, smaller, in its own sign's colour, with what was added in its
  // tooltip rather than in words beside it.
  const pct = within(year).getByRole("button", { name: "Market up 21.4%" });
  expect(pct).toHaveAccessibleDescription("€200.00 put in");
  expect(pct.closest(".text-success")).not.toBe(null);
  expect(pct.closest(".text-sm")).not.toBe(null);
  expect(pct.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  expect(year).not.toHaveTextContent(/from the market/);

  // 30 days back from today: "Last 30 days", nothing added.
  const recent = band.getByText("Last 30 days").parentElement!;
  expect(within(recent).getByText("+€50.00")).toBeInTheDocument();
  expect(
    within(recent).getByRole("button", { name: "Market up 3.0%" }),
  ).toHaveAccessibleDescription("Nothing put in or taken out");

  expect(band.getByText("Worth today").parentElement!).toHaveTextContent(
    "€1,700.00Across 3 accounts",
  );
  // Nothing left out: no ⓘ.
  expect(
    within(band.getByText("Worth today").parentElement!).queryByRole("button"),
  ).not.toBeInTheDocument();
  expect(band.queryByText(/Paid vs worth/)).not.toBeInTheDocument();
});

test("a fall is signed and red (Ruling 44), and money taken out is in the %'s tooltip", async () => {
  renderPage(
    overviewFixture({
      last_30_days: {
        base_day: "2026-09-24",
        change: "-80.00",
        pct: "-4.49",
        added: "-120.00",
        left_out: 0,
      },
    }),
  );
  const band = await kpis();
  const recent = band.getByText("Last 30 days").parentElement!;
  const figure = within(recent).getByText("−€80.00");
  expect(figure.closest(".text-danger")).not.toBe(null);
  expect(figure.closest(".text-success")).toBe(null);
  const pct = within(recent).getByRole("button", {
    name: "Market down 4.5%",
  });
  expect(pct.closest(".text-danger")).not.toBe(null);
  expect(pct.querySelector("svg")).toHaveClass("rotate-180");
  expect(pct).toHaveAccessibleDescription("€120.00 taken out");
});

test("holdings with no price on the base day are named in the figure's tip (Ruling 42)", async () => {
  renderPage(
    overviewFixture({
      last_30_days: {
        base_day: "2026-09-24",
        change: "50.00",
        pct: "3.03",
        added: "0.00",
        left_out: 1,
      },
      since_year: {
        base_day: "2025-12-31",
        change: "300.00",
        pct: "21.43",
        added: "200.00",
        left_out: 2,
      },
    }),
  );
  const band = await kpis();
  const recent = band.getByText("Last 30 days").parentElement!;
  expect(
    within(recent).getByRole("button", { name: "Market up 3.0%" }),
  ).toHaveAccessibleDescription(
    // The month as the locale shortens it ("Sep", or "Sept" in newer ICU data).
    /^Nothing put in or taken out · 1 left out · no price on 24 Sept?$/,
  );
  const year = band.getByText("Since January").parentElement!;
  expect(
    within(year).getByRole("button", { name: "Market up 21.4%" }),
  ).toHaveAccessibleDescription(
    "€200.00 put in · 2 left out · no price on 31 Dec",
  );
});

test("with no % to carry it, holdings left out get an ⓘ of their own", async () => {
  renderPage(
    overviewFixture({
      last_30_days: {
        base_day: "2026-09-24",
        change: "0.00",
        pct: null,
        added: "0.00",
        left_out: 1,
      },
    }),
  );
  const band = await kpis();
  const recent = band.getByText("Last 30 days").parentElement!;
  expect(
    within(recent).getByRole("button", { name: "1 holding left out" }),
  ).toHaveAccessibleDescription(/^1 left out · no price on 24 Sept?$/);
});

test("money added that outweighs a market fall: a green amount, but the ▼ % keeps its own colour", async () => {
  renderPage(
    overviewFixture({
      last_30_days: {
        base_day: "2026-09-24",
        change: "1800.00",
        pct: "-1.02",
        added: "2000.00",
        left_out: 0,
      },
    }),
  );
  const band = await kpis();
  const recent = band.getByText("Last 30 days").parentElement!;
  expect(
    within(recent).getByText("+€1,800.00").closest(".text-success"),
  ).not.toBe(null);
  const pct = within(recent).getByRole("button", {
    name: "Market down 1.0%",
  });
  expect(pct.closest(".text-success")).toBe(null);
  expect(pct.closest(".text-danger")).not.toBe(null);
  expect(pct.querySelector("svg")).toHaveClass("rotate-180");
});

test("a shorter history keeps the labels and says the day it starts from behind an ⓘ (Ruling 60)", async () => {
  renderPage(
    overviewFixture({
      last_30_days: {
        base_day: "2026-10-23",
        change: "12.00",
        pct: "0.71",
        added: "0.00",
        left_out: 0,
      },
      since_year: {
        base_day: "2026-10-23",
        change: "12.00",
        pct: "0.71",
        added: "0.00",
        left_out: 0,
      },
    }),
  );
  const band = await kpis();
  // Never "Since <date>", and never one merged cell: both keep their own label.
  expect(band.queryByText(/^Since \d/)).not.toBeInTheDocument();
  const recent = band.getByText("Last 30 days").parentElement!;
  const year = band.getByText("Since January").parentElement!;
  expect(band.getAllByText("+€12.00")).toHaveLength(2);
  for (const cell of [recent, year]) {
    expect(
      within(cell).getByRole("button", { name: "Starts 23 Oct" }),
    ).toHaveAccessibleDescription("From 23 Oct");
    // The %'s tooltip is unchanged.
    expect(
      within(cell).getByRole("button", { name: "Market up 0.7%" }),
    ).toHaveAccessibleDescription("Nothing put in or taken out");
  }
});

test("with a full history there is no ⓘ for the start", async () => {
  renderPage();
  const band = await kpis();
  for (const label of ["Last 30 days", "Since January"])
    expect(
      within(band.getByText(label).parentElement!).queryByRole("button", {
        name: /^Starts/,
      }),
    ).not.toBeInTheDocument();
});

test("the start's fragment joins the holdings left out in one ⓘ", async () => {
  renderPage(
    overviewFixture({
      since_year: {
        base_day: "2026-10-23",
        change: "0.00",
        pct: null,
        added: "0.00",
        left_out: 1,
      },
    }),
  );
  const band = await kpis();
  const year = band.getByText("Since January").parentElement!;
  expect(within(year).getAllByRole("button")).toHaveLength(1);
  expect(
    within(year).getByRole("button", { name: "1 holding left out" }),
  ).toHaveAccessibleDescription(
    "From 23 Oct · 1 left out · no price on 23 Oct",
  );
});

test("before the first valuation the changes are ready tomorrow", async () => {
  renderPage(
    overviewFixture({
      last_30_days: null,
      since_year: null,
    }),
  );
  const band = await kpis();
  expect(band.getByText("Last 30 days").parentElement!).toHaveTextContent(
    "Last 30 days—Ready tomorrow",
  );
  expect(band.getByText("Since January").parentElement!).toHaveTextContent(
    "Since January—Ready tomorrow",
  );
});

test("the cash at brokers is not on the page: it is edited on Admin → Accounts", async () => {
  renderPage();
  await holdings();
  expect(
    screen.queryByRole("region", { name: /Cash at brokers/ }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText(/Cash at/)).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /Update the cash/ }),
  ).not.toBeInTheDocument();
});

test("an empty household sees the ways to start", async () => {
  const { user } = renderPage(
    overviewFixture({
      worth: "0.00",
      prices_as_of: null,
      last_30_days: null,
      since_year: null,
      split: [],
      groups: [],
      accounts: [],
    }),
  );
  expect(
    await screen.findByRole("heading", { name: "No investments yet" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Add what you hold. Prices update on their own."),
  ).toBeInTheDocument();
  // Nothing to sum yet: no band, no split, no Holdings card, no promises of later versions.
  expect(
    screen.queryByRole("region", { name: "Your investments at a glance" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("Split")).not.toBeInTheDocument();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(screen.queryByText(/coming soon/i)).not.toBeInTheDocument();
  expect(screen.queryByText(/updated/i)).not.toBeInTheDocument();
  // No cash card below it.
  expect(screen.queryByText(/Cash at/)).not.toBeInTheDocument();
  // The one way to start is a real button that opens Trade, with no Sell: nothing is held.
  const buttons = screen.getAllByRole("button", { name: "Trade" });
  expect(buttons).toHaveLength(1);
  await user.click(buttons[0]!);
  const dialog = await screen.findByRole("dialog", { name: "Trade" });
  expect(
    await within(dialog).findByRole("button", { name: "Cancel" }),
  ).toBeInTheDocument();
  expect(
    within(dialog).queryByRole("button", { name: "Sell" }),
  ).not.toBeInTheDocument();
});

test("Import starts from a broker's export: under Trade when empty, left of Trade beside the holdings", async () => {
  const { user } = renderPage(
    overviewFixture({ groups: [], split: [], accounts: [] }),
  );
  await screen.findByRole("heading", { name: "No investments yet" });
  // Under Trade, secondary: one primary.
  const start = screen.getAllByRole("button", { name: /^(Trade|Import)$/ });
  expect(start.map((b) => b.textContent)).toEqual(["Trade", "Import"]);
  expect(start[1]).toHaveClass("border-border-strong");
  await user.click(start[1]!);
  expect(
    await screen.findByRole("dialog", { name: "Import from a broker" }),
  ).toBeInTheDocument();
});

test("the Holdings header puts Import left of Trade", async () => {
  renderPage();
  const table = await holdings();
  const card = table.closest("section")!;
  const header = within(card).getAllByRole("button", {
    name: /^(Trade|Import)$/,
  });
  expect(header.map((b) => b.textContent)).toEqual(["Import", "Trade"]);
});

test("the header says when the prices were updated", async () => {
  renderPage(overviewFixture({ prices_as_of: at(24, 9, 10) }));
  const line = await screen.findByText(/^Updated/);
  expect(line).toHaveTextContent(/^Updated at 09:10$/);
  // Nothing out of date: no ⓘ.
  expect(
    screen.queryByRole("button", { name: /out of date/ }),
  ).not.toBeInTheDocument();
  // The time is a <time>, for assistive tech and the machine-readable instant.
  expect(line.querySelector("time")).toHaveAttribute("dateTime", at(24, 9, 10));
});

test("prices from an earlier day name it", async () => {
  renderPage(overviewFixture({ prices_as_of: at(23, 20, 10) }));
  expect(await screen.findByText(/^Updated/)).toHaveTextContent(
    "Updated yesterday at 20:10",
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

test("one holding needs no split; two kinds get both donuts, each with its legend", async () => {
  serve(
    overviewFixture({
      groups: [{ kind: "etf", value: "1200.00", lines: [lineFixture()] }],
      split: [{ kind: "etf", value: "1200.00", pct: "100.00" }],
    }),
  );
  const { unmount } = render(<InvestmentsPage />, { wrapper: TestProviders });
  await holdings();
  expect(
    screen.queryByRole("region", { name: "Split" }),
  ).not.toBeInTheDocument();
  unmount();

  renderPage();
  const split = within(await screen.findByRole("region", { name: "Split" }));
  expect(
    split.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
  ).toEqual(["By kind", "By holding"]);
  // The legend is the donut's accessible version: name, %, and the amount for screen readers.
  const kinds = within(split.getByRole("region", { name: "By kind" }));
  expect(kinds.getAllByRole("listitem").map((i) => i.textContent)).toEqual([
    "ETFs71%, €1,200.00",
    "Crypto29%, €500.00",
  ]);
  const byHolding = within(split.getByRole("region", { name: "By holding" }));
  expect(byHolding.getAllByRole("listitem").map((i) => i.textContent)).toEqual([
    "GGlobal Index Fund71%, €1,200.00",
    "EExample Coin29%, €500.00",
  ]);
  // The donuts are for the eye.
  for (const svg of document.querySelectorAll("svg[viewBox='0 0 100 100']"))
    expect(svg).toHaveAttribute("aria-hidden", "true");
});

test("two holdings of one kind: the split by holding alone", async () => {
  renderPage(
    overviewFixture({
      worth: "1500.00",
      groups: [
        {
          kind: "etf",
          value: "1500.00",
          lines: [
            lineFixture(),
            lineFixture({
              instrument: {
                ...lineFixture().instrument,
                id: "i-wld",
                name: "World Example",
                symbol: "WLD",
              },
              value: "300.00",
            }),
          ],
        },
      ],
      split: [{ kind: "etf", value: "1500.00", pct: "100.00" }],
    }),
  );
  const split = within(await screen.findByRole("region", { name: "Split" }));
  expect(
    split.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
  ).toEqual(["By holding"]);
});

test("Hide amounts blurs the legend's amounts, never its percentages", async () => {
  localStorage.setItem("finpanel.hideAmounts", "true");
  renderPage();
  const kinds = within(await screen.findByRole("region", { name: "By kind" }));
  const [etfs] = kinds.getAllByRole("listitem");
  expect(etfs).toHaveTextContent("71%");
  expect(within(etfs!).getByText("hidden")).toBeInTheDocument();
});

test("each line offers Buy and Sell, and a menu with Edit units and History", async () => {
  const { user } = renderPage();
  const index = await rowOf("Global Index Fund");
  for (const [button, title] of [
    ["Buy Global Index Fund · GIX", "Buy GIX"],
    ["Sell Global Index Fund · GIX", "Sell GIX"],
  ] as const) {
    const control = index.getByRole("button", { name: button });
    // Short words to the eye; the holding for screen readers.
    expect(control).toHaveTextContent(/^(Buy|Sell)$/);
    // A light green or red outline (owner decision, Ruling 44), the text in the body colour.
    expect(control).toHaveClass(
      button.startsWith("Buy") ? "border-success/60" : "border-danger/50",
      "text-text",
    );
    await user.click(control);
    const dialog = await screen.findByRole("dialog", { name: title });
    // The side is chosen: no switch.
    expect(
      within(dialog).queryByRole("group", { name: "Trade" }),
    ).not.toBeInTheDocument();
    await user.click(
      within(dialog).getAllByRole("button", { name: "Close" })[0]!,
    );
  }

  for (const [item, title] of [
    ["Edit units", "Edit units of GIX"],
    ["History", "History of GIX"],
  ] as const) {
    await user.click(
      index.getByRole("button", { name: "More for Global Index Fund · GIX" }),
    );
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual([
      "Edit units",
      "History",
    ]);
    await user.click(screen.getByRole("menuitem", { name: item }));
    const opened = await screen.findByRole("dialog", { name: title });
    await user.click(
      within(opened).getAllByRole("button", { name: "Close" })[0]!,
    );
  }

  // Trade is the Holdings card's one primary action.
  await user.click(screen.getByRole("button", { name: "Trade" }));
  expect(
    await screen.findByRole("dialog", { name: "Trade" }),
  ).toBeInTheDocument();
});

test("the action slots stay put: a line without Buy keeps Sell and ⋯ where they are", async () => {
  renderPage(
    overviewFixture({
      groups: [
        {
          kind: "etf",
          value: "1200.00",
          lines: [lineFixture({ can_buy_more: false })],
        },
        { kind: "crypto", value: "500.00", lines: [coinLine()] },
      ],
    }),
  );
  const index = await rowOf("Global Index Fund");
  const sell = index.getByRole("button", {
    name: "Sell Global Index Fund · GIX",
  });
  const slots = sell.parentElement!;
  expect(slots.children).toHaveLength(3);
  expect(slots.children[0]!.tagName).toBe("SPAN");
  expect(slots.children[0]).toBeEmptyDOMElement();
  expect(slots.children[1]).toBe(sell);
  expect(
    index.queryByRole("button", { name: /^Buy / }),
  ).not.toBeInTheDocument();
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
    index.queryByRole("button", { name: /^(Buy|Sell) / }),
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
  // The ticker keeps its weight, so the line can still be found, but is muted too.
  expect(index.getByText("GIX", { exact: true })).toHaveClass(
    "font-semibold",
    "text-text-muted",
  );
  expect(index.getAllByText("€0.00")[0]).toHaveClass("text-text-muted");
  // No Buy or Sell, and no never-priced notice: a price for it no longer matters.
  expect(
    index.queryByRole("button", { name: /^(Buy|Sell) / }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Change market" }),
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

test("with children, a line sold out keeps Edit units, to move units back from a child", async () => {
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
        children: [{ id: "c-1", name: "Mira", holdings: 1, accounts: 0 }],
      }),
    ),
  );
  const { user } = renderPage(
    overviewFixture({
      groups: [{ kind: "etf", value: "0.0000", lines: [soldOutLine()] }],
    }),
  );
  const index = await rowOf("Global Index Fund");
  await user.click(
    index.getByRole("button", { name: "More for Global Index Fund · GIX" }),
  );
  await waitFor(() =>
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual([
      "Edit units",
      "History",
    ]),
  );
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
              price: {
                amount: "512.0000000000",
                currency: "TWD",
                as_of: "2026-10-24T08:10:00Z",
                day: "2026-10-24",
                is_close: false,
                stale: false,
                day_change_pct: null,
                base_amount: null,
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
    band.getByRole("button", { name: "1 holding isn't counted" }),
  ).toHaveAccessibleDescription("No rate for TWD: GIX");
  expect(band.queryByText(/No price yet/)).not.toBeInTheDocument();
  // It has a price, so no notice offers another market.
  expect(
    screen.queryByRole("button", { name: "Change market" }),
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
          lines: [lineFixture({ price: null, value: null })],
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
  expect(band.queryByText("Waiting for prices")).not.toBeInTheDocument();
  expect(band.getByText("Worth today").parentElement!).toHaveTextContent(
    "€1,700.00",
  );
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
    index.getByRole("button", { name: "Sell Global Index Fund · GIX" }),
  );
  const dialog = within(
    await screen.findByRole("dialog", { name: "Sell GIX" }),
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
  expect(index.getByText("Xetra", { exact: true })).toBeInTheDocument();
  expect(index.queryByText(/GER/)).not.toBeInTheDocument();
});

test("the ticker leads the line, the name muted after it", async () => {
  renderPage(
    overviewFixture({
      groups: [
        {
          kind: "etf",
          value: "2400.00",
          lines: [
            lineFixture(),
            lineFixture({
              instrument: {
                ...lineFixture().instrument,
                id: "i-gix-l",
                name: "Global Index Fund London",
                exchange: "LSE",
                exchange_name: "London",
              },
            }),
          ],
        },
        { kind: "crypto", value: "500.00", lines: [coinLine()] },
      ],
    }),
  );
  const index = await rowOf("Global Index Fund");
  const ticker = index.getByText("GIX", { exact: true });
  const name = index.getByText("Global Index Fund");
  expect(
    ticker.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(ticker).toHaveClass("font-semibold", "text-text");
  expect(ticker).not.toHaveClass("truncate");
  expect(ticker).toHaveAttribute("translate", "no");
  expect(name).toHaveClass("truncate", "text-text-muted");
  expect(name).toHaveAttribute("title", "Global Index Fund");
  // The market leads the line under it, beside the account and outside it.
  expect(index.getByText("Xetra", { exact: true })).toBeInTheDocument();
  expect(index.queryByText("London", { exact: true })).not.toBeInTheDocument();
  expect(index.getByText("Broker One")).toBeInTheDocument();
  // The same ticker on another market says its own.
  const london = await rowOf("Global Index Fund London");
  expect(london.getByText("GIX", { exact: true })).toBeInTheDocument();
  expect(london.getByText("London", { exact: true })).toBeInTheDocument();
  expect(london.queryByText("Xetra", { exact: true })).not.toBeInTheDocument();
  // Stacked, the figures line starts with the units: the ticker and market are above and below.
  const figures = index
    .getByText("Global Index Fund")
    .closest('[role="cell"]')!
    .querySelector('[aria-hidden="true"].text-xs')!;
  expect(figures.textContent).toMatch(/^12 × €100\.00/);

  // A coin: its symbol and name, no market (its "exchange" is the price source).
  const coin = await rowOf("Example Coin");
  expect(coin.getByText("EXC", { exact: true })).toHaveClass("font-semibold");
  expect(coin.queryByText("Crypto", { exact: true })).not.toBeInTheDocument();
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
                day_change_pct: null,
                base_amount: "100.0000000000",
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
          lines: [lineFixture({ price: null, value: null })],
        },
      ],
      split: [],
    }),
  );
  const band = await kpis();
  expect(band.queryByText(/Across 0 accounts/)).not.toBeInTheDocument();
  const worth = band.getByText("Worth today").parentElement!;
  // No €0.00 for want of a price: a dash, "Waiting for prices" and why behind the ⓘ.
  expect(worth).toHaveTextContent(/^Worth today—Waiting for prices/);
  expect(
    within(worth).getByRole("button", { name: "1 holding isn't counted" }),
  ).toHaveAccessibleDescription("No price: GIX");
  // The changes: a dash, and no note (the ⓘ already says why).
  expect(band.getByText("Last 30 days").parentElement!).toHaveTextContent(
    /^Last 30 days—$/,
  );
  expect(band.queryByText("+€50.00")).not.toBeInTheDocument();
});

// Round 2 (UX review feedback-2)

/** A line's Price cell: the third of its row's cells. */
const priceCell = async (name: string) => {
  const table = await holdings();
  const row = within(table).getByText(name).closest('[role="row"]')!;
  return row.querySelectorAll('[role="cell"]')[2] as HTMLElement;
};

/** The visible day move beside a price: the fixed slot after it. */
const daySlot = (cell: HTMLElement) =>
  cell.querySelector("[data-day-move]") as HTMLElement;

const moving = (
  name: string,
  day_change_pct: string | null,
  price: Partial<NonNullable<ReturnType<typeof lineFixture>["price"]>> = {},
  extra: Partial<ReturnType<typeof lineFixture>> = {},
) =>
  lineFixture({
    instrument: {
      ...lineFixture().instrument,
      id: `i-${name}`,
      name,
      symbol: name.slice(0, 3).toUpperCase(),
    },
    price: {
      ...lineFixture().price!,
      as_of: at(24, 9, 10),
      day: "2026-10-24",
      day_change_pct,
      ...price,
    },
    ...extra,
  });

test("each price takes the day's colour, with the day's % always beside it (Rulings 45, 48)", async () => {
  renderPage(
    overviewFixture({
      groups: [
        {
          kind: "etf",
          value: "1200.00",
          lines: [
            moving("Up Fund", "1.24"),
            moving("Down Fund", "-0.80"),
            moving("Flat Fund", "0.04"),
            moving("New Fund", null),
            moving("Old Fund", "5.00", { stale: true }),
            moving(
              "Gone Fund",
              "3.00",
              {},
              { sold_out: true, units: "0.0000000000", value: "0.0000" },
            ),
          ],
        },
      ],
    }),
  );
  const up = await priceCell("Up Fund");
  // Only the % is coloured: the price stays in the body colour.
  expect(within(up).getByText("€100.00")).not.toHaveClass(
    "text-success",
    "text-danger",
  );
  expect(daySlot(up)).toHaveTextContent(/^1\.2%$/);
  expect(daySlot(up)).toHaveClass("text-success", "min-w-[3.75rem]");
  expect(daySlot(up).querySelector("svg")).not.toHaveClass("rotate-180");
  expect(daySlot(up)).toHaveAttribute("aria-hidden", "true");
  expect(
    within(up).getByText("Price from today, 09:10. Up 1.2% today."),
  ).toHaveClass("sr-only");

  const down = await priceCell("Down Fund");
  expect(within(down).getByText("€100.00")).not.toHaveClass(
    "text-success",
    "text-danger",
  );
  expect(daySlot(down)).toHaveTextContent(/^0\.8%$/);
  expect(daySlot(down)).toHaveClass("text-danger");
  expect(daySlot(down).querySelector("svg")).toHaveClass("rotate-180");
  expect(
    within(down).getByText("Price from today, 09:10. Down 0.8% today."),
  ).toBeInTheDocument();

  // Rounds to 0.0%: unchanged, the body colour, no arrow.
  const flat = await priceCell("Flat Fund");
  expect(within(flat).getByText("€100.00")).not.toHaveClass(
    "text-success",
    "text-danger",
  );
  expect(daySlot(flat)).toHaveTextContent(/^0\.0%$/);
  expect(daySlot(flat)).toHaveClass("text-text-muted");
  expect(daySlot(flat).querySelector("svg")).toBe(null);
  expect(
    within(flat).getByText("Price from today, 09:10. Unchanged today."),
  ).toBeInTheDocument();

  // No previous price, a stale price, a line sold out: the slot is there, and empty.
  for (const name of ["New Fund", "Old Fund", "Gone Fund"]) {
    const cell = await priceCell(name);
    expect(daySlot(cell)).toBeEmptyDOMElement();
    expect(within(cell).getByText("€100.00")).not.toHaveClass("text-success");
    expect(within(cell).queryByText(/today\.$/)).not.toBeInTheDocument();
  }
  expect(
    within(await priceCell("New Fund")).getByText("Price from today, 09:10"),
  ).toBeInTheDocument();
  // A line sold out keeps its muted price.
  expect(await priceCell("Gone Fund")).toHaveClass("text-text-muted");

  // Stacked, the move follows the price in the line under the name, as one unit.
  const row = (await priceCell("Up Fund")).closest('[role="row"]')!;
  const together = [...row.querySelectorAll(".whitespace-nowrap")].find((e) =>
    e.textContent?.startsWith("×"),
  );
  expect(together).toHaveTextContent("× €100.00 1.2%");
  // Only the move is green; the price, listing and units are never coloured.
  expect(
    [...together!.querySelectorAll(".text-success")].map((e) => e.textContent),
  ).toEqual(["1.2%"]);
});

test("on a weekend the move names the day it is from", async () => {
  renderPage(
    overviewFixture({
      groups: [
        {
          kind: "etf",
          value: "1200.00",
          lines: [
            moving("Friday Fund", "-2.50", {
              as_of: "2026-10-23T23:59:59Z",
              day: "2026-10-23",
              is_close: true,
            }),
          ],
        },
      ],
    }),
  );
  const cell = await priceCell("Friday Fund");
  expect(
    within(cell).getByText(
      "Closing price of Fri 23 Oct. Down 2.5% on Fri 23 Oct.",
    ),
  ).toBeInTheDocument();
  // The hover says which day alone.
  expect(within(cell).getByText("€100.00")).toHaveAttribute(
    "title",
    "Closing price of Fri 23 Oct",
  );
});

const ordered = (
  name: string,
  units: string,
  base: string,
  value: string | null,
  extra = {},
) =>
  lineFixture({
    instrument: {
      ...lineFixture().instrument,
      id: `i-${name}`,
      name,
      symbol: name.slice(0, 3).toUpperCase(),
    },
    units,
    price:
      value === null ? null : { ...lineFixture().price!, base_amount: base },
    value,
    ...extra,
  });

const orderOverview = () =>
  overviewFixture({
    groups: [
      {
        kind: "etf",
        value: "1500.00",
        lines: [
          ordered("Waiting Fund", "5.0000000000", "0", null),
          ordered(
            "Global Index Fund",
            "12.0000000000",
            "100.0000000000",
            "1200.00",
          ),
          ordered("Alpha World", "30.0000000000", "10.0000000000", "300.00"),
        ],
      },
      { kind: "crypto", value: "500.00", lines: [coinLine()] },
    ],
  });

const ETF_NAMES = /^(Waiting Fund|Global Index Fund|Alpha World)$/;
const etfOrder = async () =>
  within(await holdings())
    .getAllByText(ETF_NAMES)
    .map((n) => n.textContent);

describe("ordering the holdings within each kind (Ruling 47)", () => {
  afterEach(() => localStorage.removeItem("finpanel.investments.order"));

  test("by value, largest first, with the line without a price last", async () => {
    renderPage(orderOverview());
    expect(await etfOrder()).toEqual([
      "Global Index Fund",
      "Alpha World",
      "Waiting Fund",
    ]);
  });

  test("the Price header stands over the prices, not over the day's move beside them", async () => {
    renderPage();
    const table = within(await holdings());
    const price = table
      .getByRole("button", { name: "Price" })
      .closest('[role="columnheader"]')!;
    // Inset by the day's slot and its gap, the width every price cell keeps on its right.
    expect(price).toHaveClass(PRICE_HEADER_INSET);
    const slot = (await rowOf("Global Index Fund"))
      .getByText("€100.00")
      .parentElement!.querySelector("[data-day-move]")!;
    expect(slot).toHaveClass(DAY_SLOT);
  });

  test("a header orders by its column, and a second click turns it round", async () => {
    const { user } = renderPage(orderOverview());
    const table = within(await holdings());
    const header = (name: string) =>
      table.getByRole("button", { name }).closest('[role="columnheader"]')!;

    await user.click(table.getByRole("button", { name: "Holding" }));
    expect(header("Holding")).toHaveAttribute("aria-sort", "ascending");
    expect(header("Value")).not.toHaveAttribute("aria-sort");
    expect(await etfOrder()).toEqual([
      "Alpha World",
      "Global Index Fund",
      "Waiting Fund",
    ]);
    expect(
      screen.getByText("Name, A to Z", { selector: '[role="status"]' }),
    ).toHaveAttribute("aria-live", "polite");
    expect(localStorage.getItem("finpanel.investments.order")).toBe("name-asc");

    await user.click(table.getByRole("button", { name: "Holding" }));
    expect(header("Holding")).toHaveAttribute("aria-sort", "descending");
    // The line without a price stays last, whatever the direction.
    expect(await etfOrder()).toEqual([
      "Global Index Fund",
      "Alpha World",
      "Waiting Fund",
    ]);
    expect(
      screen.getByText("Name, Z to A", { selector: '[role="status"]' }),
    ).toHaveAttribute("aria-live", "polite");

    // Units: most first on the first click.
    await user.click(table.getByRole("button", { name: "Units" }));
    expect(header("Units")).toHaveAttribute("aria-sort", "descending");
    expect(await etfOrder()).toEqual([
      "Alpha World",
      "Global Index Fund",
      "Waiting Fund",
    ]);

    // Price: by the price in the household's currency, highest first.
    await user.click(table.getByRole("button", { name: "Price" }));
    expect(await etfOrder()).toEqual([
      "Global Index Fund",
      "Alpha World",
      "Waiting Fund",
    ]);
    await user.click(table.getByRole("button", { name: "Price" }));
    expect(header("Price")).toHaveAttribute("aria-sort", "ascending");
    expect(await etfOrder()).toEqual([
      "Alpha World",
      "Global Index Fund",
      "Waiting Fund",
    ]);

    // The kinds keep their own order.
    expect(
      table.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual(["ETFs", "Crypto"]);
  });

  test("the Order by select reads and sets the same order", async () => {
    const { user } = renderPage(orderOverview());
    const select = await screen.findByRole("combobox", { name: "Order by" });
    expect(select).toHaveValue("value-desc");
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      "Value, largest first",
      "Value, smallest first",
      "Name, A to Z",
      "Name, Z to A",
      "Units, most first",
      "Units, fewest first",
      "Price, highest first",
      "Price, lowest first",
    ]);
    await user.selectOptions(select, "value-asc");
    expect(await etfOrder()).toEqual([
      "Alpha World",
      "Global Index Fund",
      "Waiting Fund",
    ]);
    const table = within(await holdings());
    expect(
      table
        .getByRole("button", { name: "Value" })
        .closest('[role="columnheader"]'),
    ).toHaveAttribute("aria-sort", "ascending");
    expect(localStorage.getItem("finpanel.investments.order")).toBe(
      "value-asc",
    );
  });

  test("the order chosen before is the one shown", async () => {
    localStorage.setItem("finpanel.investments.order", "name-desc");
    renderPage(orderOverview());
    expect(await etfOrder()).toEqual([
      "Global Index Fund",
      "Alpha World",
      "Waiting Fund",
    ]);
    expect(screen.getByRole("combobox", { name: "Order by" })).toHaveValue(
      "name-desc",
    );
  });
});

describe("the split (UX review feedback-2 §3–§5)", () => {
  test("the centre is empty, and slices of 9% or more carry their %", async () => {
    renderPage();
    const split = await screen.findByRole("region", { name: "Split" });
    // No count of kinds or holdings in the centre any more.
    expect(
      within(split).queryByText(/^(kinds?|holdings?)$/),
    ).not.toBeInTheDocument();
    const labels = [...split.querySelectorAll("svg text")].map(
      (t) => t.textContent,
    );
    expect(labels).toEqual(["71%", "29%", "71%", "29%"]);
  });

  test("hovering a holding shows its logo in the centre; a kind, its icon badge", async () => {
    const { user } = renderPage();
    const byHolding = await screen.findByRole("region", { name: "By holding" });
    const centre = within(byHolding).getByTestId("donut-centre");
    expect(centre).toHaveClass("opacity-0");
    await user.hover(within(byHolding).getAllByRole("listitem")[0]!);
    expect(centre).toHaveClass("opacity-100");
    expect(centre).toHaveAttribute("aria-hidden", "true");
    expect(centre).toHaveTextContent("G");
    expect(centre.firstElementChild).toHaveClass("size-10");
    await user.unhover(within(byHolding).getAllByRole("listitem")[0]!);
    expect(centre).toHaveClass("opacity-0");

    const byKind = screen.getByRole("region", { name: "By kind" });
    const kindCentre = within(byKind).getByTestId("donut-centre");
    await user.hover(within(byKind).getAllByRole("listitem")[1]!);
    expect(kindCentre).toHaveClass("opacity-100");
    const badge = kindCentre.firstElementChild!;
    expect(badge).toHaveClass("size-10", "bg-chart-6/20");
    expect(badge.querySelector("svg")).toHaveClass("lucide-bitcoin", "h-5");
  });

  test("every legend row has its mark: a kind's icon badge, a holding's logo", async () => {
    renderPage();
    const byKind = await screen.findByRole("region", { name: "By kind" });
    const [etfs] = within(byKind).getAllByRole("listitem");
    expect(etfs!.querySelector("svg")).toHaveClass("lucide-boxes", "h-3");
    const byHolding = screen.getByRole("region", { name: "By holding" });
    expect(within(byHolding).getAllByRole("listitem")[0]).toHaveTextContent(
      /^G/,
    );
  });

  /** The household's overview with sectors as the backend sends them. */
  const sectored = (extra: Record<string, unknown>) =>
    ({ ...overviewFixture(), ...extra }) as Overview;

  test("By sector sits between By kind and By holding, Unknown last naming its holdings", async () => {
    renderPage(
      sectored({
        by_sector: [
          {
            sector: "technology",
            value: "900.00",
            pct: "52.94",
            instrument_ids: ["i-gix"],
          },
          {
            sector: "crypto",
            value: "500.00",
            pct: "29.41",
            instrument_ids: ["i-coin"],
          },
          {
            sector: "bonds_cash",
            value: "100.00",
            pct: "5.88",
            instrument_ids: ["i-gix"],
          },
          {
            sector: "unknown",
            value: "200.00",
            pct: "11.76",
            instrument_ids: ["i-gix"],
          },
        ],
      }),
    );
    const split = within(await screen.findByRole("region", { name: "Split" }));
    expect(
      split.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual(["By kind", "By sector", "By holding"]);
    const bySector = within(split.getByRole("region", { name: "By sector" }));
    const rows = bySector.getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      "Technology53%, €900.00",
      "Crypto29%, €500.00",
      "Bonds and cash6%, €100.00",
      "Unknown12%, €200.00",
    ]);
    expect(within(rows[2]!).getByText("Bonds and cash")).toHaveAttribute(
      "title",
      "The bonds and cash held inside your funds",
    );
    expect(within(rows[3]!).getByText("Unknown")).toHaveAttribute(
      "title",
      "No sector data yet for GIX. finpanel looks again each month.",
    );
    expect(rows[0]!.querySelector("svg")).toHaveClass("lucide-cpu");
    // Unknown's swatch and mark are grey: no colour of its own.
    expect(rows[3]!.firstElementChild).toHaveClass("bg-border-strong");
    expect(rows[3]!.children[1]).toHaveClass("bg-border");
  });

  test("nothing but Unknown, and no lookup running: no By sector", async () => {
    renderPage(
      sectored({
        by_sector: [
          {
            sector: "unknown",
            value: "1700.00",
            pct: "100.00",
            instrument_ids: ["i-gix", "i-coin"],
          },
        ],
        sectors_pending: false,
      }),
    );
    const split = within(await screen.findByRole("region", { name: "Split" }));
    expect(
      split.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual(["By kind", "By holding"]);
  });

  test("while the first lookup runs, By sector says so in place of its donut", async () => {
    renderPage(sectored({ by_sector: [], sectors_pending: true }));
    const bySector = within(
      await screen.findByRole("region", { name: "By sector" }),
    );
    expect(bySector.getByText("Looking up sectors")).toBeInTheDocument();
    expect(bySector.queryByRole("listitem")).not.toBeInTheDocument();
  });

  test("on a narrow card one donut at a time behind tabs, the choice remembered", async () => {
    localStorage.removeItem("finpanel.investments.splitTab");
    const { user } = renderPage(
      sectored({
        by_sector: [
          {
            sector: "technology",
            value: "1200.00",
            pct: "70.59",
            instrument_ids: ["i-gix"],
          },
          {
            sector: "crypto",
            value: "500.00",
            pct: "29.41",
            instrument_ids: ["i-coin"],
          },
        ],
      }),
    );
    const split = within(await screen.findByRole("region", { name: "Split" }));
    const tabs = split.getByRole("tablist", { name: "Split by" });
    expect(
      within(tabs)
        .getAllByRole("tab")
        .map((t) => t.textContent),
    ).toEqual(["Kind", "Sector", "Holding"]);
    // The strip is for a narrow card only; from 44rem the three sit side by side.
    expect(tabs.parentElement!.className).toContain(
      "[@container_split_(min-width:44rem)]:hidden",
    );
    const shown = () =>
      split
        .getAllByRole("region")
        .filter((r) => !r.classList.contains("hidden"))
        .map((r) => r.querySelector("h3")!.textContent);
    // Kind by default; the others stay mounted for the wider card.
    expect(shown()).toEqual(["By kind"]);
    await user.click(within(tabs).getByRole("tab", { name: "Sector" }));
    expect(shown()).toEqual(["By sector"]);
    expect(within(tabs).getByRole("tab", { name: "Sector" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(localStorage.getItem("finpanel.investments.splitTab")).toBe(
      "sector",
    );
    // The legend keeps seven rows' room, so a switch never moves what is below.
    for (const list of split.getAllByRole("list"))
      expect(list).toHaveClass("min-h-[12.25rem]");
    localStorage.removeItem("finpanel.investments.splitTab");
  });

  test("a single half needs no tabs", async () => {
    renderPage(
      overviewFixture({
        worth: "1500.00",
        groups: [
          {
            kind: "etf",
            value: "1500.00",
            lines: [
              lineFixture(),
              lineFixture({
                instrument: {
                  ...lineFixture().instrument,
                  id: "i-wld",
                  name: "World Example",
                  symbol: "WLD",
                },
                value: "300.00",
              }),
            ],
          },
        ],
        split: [{ kind: "etf", value: "1500.00", pct: "100.00" }],
      }),
    );
    const split = within(await screen.findByRole("region", { name: "Split" }));
    expect(split.queryByRole("tablist")).not.toBeInTheDocument();
  });

  test("Bitcoin and Ether alone, the other coins as Altcoins with their symbols", async () => {
    const coinOf = (symbol: string, id: string, value: string) =>
      coinLine({
        instrument: {
          ...coinLine().instrument,
          id: `i-${symbol}`,
          symbol,
          name: `${symbol} coin`,
          coingecko_id: id,
        },
        value,
      });
    const { user } = renderPage(
      overviewFixture({
        worth: "1000.00",
        groups: [
          {
            kind: "crypto",
            value: "1000.00",
            lines: [
              coinOf("XBT", "bitcoin", "500.00"),
              coinOf("ETH", "ethereum", "300.00"),
              coinOf("SOL", "solana", "150.00"),
              coinOf("ADA", "cardano", "50.00"),
            ],
          },
        ],
        split: [{ kind: "crypto", value: "1000.00", pct: "100.00" }],
      }),
    );
    const byHolding = await screen.findByRole("region", { name: "By holding" });
    const rows = within(byHolding).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      "XXBT coin50%, €500.00",
      "EETH coin30%, €300.00",
      "Altcoins (2)20%, €200.00",
    ]);
    expect(within(rows[2]!).getByText("Altcoins (2)")).toHaveAttribute(
      "title",
      "SOL, ADA",
    );
    expect(rows[2]!.querySelector("[data-group='altcoins']")).not.toBe(null);
    await user.hover(rows[2]!);
    expect(
      within(byHolding)
        .getByTestId("donut-centre")
        .querySelector("[data-group='altcoins']"),
    ).not.toBe(null);
  });
});

describe("Recent activity: the household's own buys and sales beside the split", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const buys = (count: number): RecentEntry[] =>
    Array.from({ length: count }, (_, i) =>
      recentFixture({
        id: `e-${i}`,
        day: `2026-10-${String(23 - (i % 20)).padStart(2, "0")}`,
      }),
    );

  /** The API's recent entries, paged as it pages them; the URLs asked. */
  function serveRecent(all: RecentEntry[]) {
    const urls: URL[] = [];
    server.use(
      http.get("/api/v1/investments/entries/recent", ({ request }) => {
        const url = new URL(request.url);
        urls.push(url);
        const limit = Number(url.searchParams.get("limit") ?? "4");
        const from = Number(url.searchParams.get("before") ?? "0");
        const more = from + limit < all.length;
        return HttpResponse.json({
          items: all.slice(from, from + limit),
          next: more ? String(from + limit) : null,
        });
      }),
    );
    return urls;
  }

  const recent = async () =>
    within(await screen.findByRole("region", { name: "Recent activity" }));

  test("in reading order: figures, the split, Recent activity, holdings; the household's own entries", async () => {
    const urls = serveRecent(buys(2));
    renderPage();
    const card = await recent();
    const rows = await card.findAllByRole("listitem");
    expect(rows).toHaveLength(2);
    // The household's own (no owner), more fetched than shown, to list what fits.
    expect(urls[0]!.searchParams.has("owner")).toBe(false);
    expect(urls[0]!.searchParams.get("limit")).toBe("20");
    // The ticker, then the holding's name (shown once the card is 40rem wide).
    expect(rows[0]).toHaveTextContent(/Buy.*GIX.*Global Index Fund/);
    const kpis = screen.getByRole("region", {
      name: "Your investments at a glance",
    });
    const split = screen.getByRole("region", { name: "Split" });
    const log = screen.getByRole("region", { name: "Recent activity" });
    const table = await holdings();
    const follows = (a: Element, b: Element) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
    expect(follows(kpis, split)).toBeTruthy();
    expect(follows(split, log)).toBeTruthy();
    expect(follows(log, table)).toBeTruthy();
    // The split and Recent share a row, stretched to one height (below 1800px).
    expect([...split.parentElement!.children]).toEqual([split, log]);
    expect(split).toHaveClass("h-full");
    expect(log).toHaveClass("h-full", "flex", "flex-col");
    expect(
      card.queryByRole("button", { name: "See all history" }),
    ).not.toBeInTheDocument();
  });

  test("four entries: all four, no See all history", async () => {
    serveRecent(buys(4));
    renderPage();
    const card = await recent();
    expect(await card.findAllByRole("listitem")).toHaveLength(4);
    expect(
      card.queryByRole("button", { name: "See all history" }),
    ).not.toBeInTheDocument();
  });

  test("rows held back for want of room: See all history, and All history lists every one", async () => {
    serveRecent(buys(5));
    const { user } = renderPage();
    const card = await recent();
    // Nothing measured (no layout here): four rows, the fifth behind See all history.
    expect(await card.findAllByRole("listitem")).toHaveLength(4);
    await user.click(card.getByRole("button", { name: "See all history" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "All history" }),
    );
    expect(await dialog.findAllByRole("listitem")).toHaveLength(5);
  });

  /**
   * The page as a browser lays it out, faked: figures 0–121, holdings 145–1065, the split 535
   * tall and the 24px gap under it (jsdom computes no gap: it is in the split's height here),
   * Recent's own header, padding and footer 126, a row `row` tall. From 1800px (`wide`) the
   * rail sits beside the left column; below, the split and Recent are half and half (the row
   * a grid of two tracks). `resize()` says "resized" as a browser would: every
   * ResizeObserver's callback and every media query's change listener.
   */
  function fakeLayout() {
    const layout = { row: 44.5, wide: true };
    const resized: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    const changed: (() => void)[] = [];
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          media: query,
          get matches() {
            return query.includes("1800px") ? layout.wide : true;
          },
          addEventListener: (_: string, fn: () => void) => changed.push(fn),
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      if (!el.className.toString().includes("3xl:flex-col"))
        return real(el, pseudo);
      // The rail's row: a grid of two tracks below 1800px, a flex column from it.
      return {
        gridTemplateColumns: layout.wide
          ? "repeat(1, minmax(0px, 1fr))"
          : "500px 500px",
        rowGap: "0px",
      } as CSSStyleDeclaration;
    });
    const box = (top: number, height: number) =>
      ({ top, height, bottom: top + height }) as DOMRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const { row } = layout;
        const heading = this.querySelector(":scope h2")?.textContent;
        const grid = this.parentElement;
        if (grid?.className.includes("3xl:grid-rows-[auto_1fr]")) {
          const index = [...grid.children].indexOf(this);
          if (index === 0) return box(0, 121);
          if (index === 2) return box(145, 920);
        }
        if (this.tagName === "LI" && this.closest("section ul")) {
          const index = [...this.parentElement!.children].indexOf(this);
          return box(index * row, row);
        }
        if (this.tagName === "UL") return box(0, this.children.length * row);
        // The split is measured by its content: its last child's bottom.
        const card = this.parentElement;
        if (
          card?.tagName === "SECTION" &&
          card.querySelector(":scope h2")?.textContent === "Split" &&
          this === card.lastElementChild
        )
          // jsdom computes a 16px bottom border for the card, which the measure adds.
          return box(0, 535 + 24 - 16);
        if (this.tagName === "SECTION" && heading === "Recent activity")
          return box(0, 126 + this.querySelector("ul")!.children.length * row);
        return box(0, 0);
      },
    );
    return {
      layout,
      resize: () =>
        act(() => {
          changed.forEach((fire) => fire());
          resized.forEach((fire) => fire());
        }),
    };
  }

  const rowsIn = (card: ReturnType<typeof within>) =>
    card.getAllByRole("listitem").length;

  test("as many whole rows as end the rail level with the holdings (from 1800px), again on a resize", async () => {
    serveRecent(buys(20));
    const { layout, resize } = fakeLayout();
    renderPage();
    const card = await recent();
    // (1065 − 535 − 24 − 126) / 44.5 = 8.5: eight whole rows.
    await waitFor(() => expect(rowsIn(card)).toBe(8));
    expect(
      card.getByRole("button", { name: "See all history" }),
    ).toBeInTheDocument();
    // The card narrows under 24rem, the split's height unchanged: each row now takes two
    // lines (63), so (506 − 126) / 63 = 6.03: six.
    layout.row = 63;
    resize();
    await waitFor(() => expect(rowsIn(card)).toBe(6));
    // And back to one line: eight again.
    layout.row = 44.5;
    resize();
    await waitFor(() => expect(rowsIn(card)).toBe(8));
  });

  test("resized across 1800px on the same page: the count follows the row, then the rail, then the row", async () => {
    serveRecent(buys(20));
    const { layout, resize } = fakeLayout();
    layout.wide = false;
    renderPage();
    const card = await recent();
    // Half and half: the split's height, and a last row may take See all history's 12px
    // padding (HALVES_GIVE): (559 − 126 + 12) / 44.5 = 10: ten.
    await waitFor(() => expect(rowsIn(card)).toBe(10));
    // Into the rail: level with the holdings, no give, eight.
    layout.wide = true;
    resize();
    await waitFor(() => expect(rowsIn(card)).toBe(8));
    // And back below 1800px: ten again.
    layout.wide = false;
    resize();
    await waitFor(() => expect(rowsIn(card)).toBe(10));
  });

  test("no buys or sales yet says so in a fragment", async () => {
    serveRecent([]);
    renderPage();
    const card = await recent();
    expect(await card.findByText("No buys or sales yet")).toBeInTheDocument();
  });
});
