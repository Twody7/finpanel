import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setHideAmounts } from "@/shared/privacy";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, server } from "@/test/server";
import type { Line, Overview } from "./api";
import {
  accountFixture,
  coinLine,
  entryFixture,
  lineFixture,
  overviewFixture,
} from "./fixtures";
import { HoldingsCard } from "./HoldingsCard";
import { InvestmentsPage } from "./InvestmentsPage";
import { OwnerContext } from "./owner";

// Invented instruments, accounts and figures only.

// Node reads TZ again whenever it is set: the east-of-UTC test below moves it.
const env = (
  globalThis as unknown as {
    process: { env: Record<string, string | undefined> };
  }
).process.env;
const ZONE = env.TZ;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 24, 10, 0) });
});
afterEach(() => {
  vi.useRealTimers();
  setHideAmounts(false);
  if (ZONE === undefined) delete env.TZ;
  else env.TZ = ZONE;
});

const krakenAccount = accountFixture({
  id: "k1",
  kind: "exchange",
  display_name: "Kraken",
  manual_kind: null,
});

/** The page over `overview` (a function: read again on every refetch). */
function renderPage(overview: Overview | (() => Overview) = overviewFixture()) {
  server.use(
    http.get("/api/v1/investments/overview", () =>
      HttpResponse.json(typeof overview === "function" ? overview() : overview),
    ),
    http.get("/api/v1/accounts", () =>
      HttpResponse.json([accountFixture(), krakenAccount]),
    ),
  );
  render(<InvestmentsPage />, { wrapper: TestProviders });
  return userEvent.setup();
}

const one = (line: Line, extra: Partial<Overview> = {}) =>
  overviewFixture({
    groups: [{ kind: line.instrument.kind, value: "0.00", lines: [line] }],
    split: [],
    ...extra,
  });

/** The line's own row, found by its name in the Holding cell. */
const rowOf = async (name: string) => {
  const table = await screen.findByRole("table", { name: "Holdings" });
  return within(table).getByText(name).closest('[role="row"]') as HTMLElement;
};

/** The definition a `<dt>` with this text names, in the dialog. */
const fact = (dialog: HTMLElement, label: string) => {
  const term = within(dialog)
    .getAllByRole("term")
    .find((dt) => dt.textContent === label);
  return term?.nextElementSibling as HTMLElement | undefined;
};

const terms = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("term")
    .map((dt) => dt.textContent);

test("the ticker and name are the line's one opener, and a click on the line opens its view", async () => {
  const user = renderPage();
  const row = await rowOf("Global Index Fund");
  const opener = within(row).getByRole("button", {
    name: "GIX, Global Index Fund",
  });
  expect(opener).toHaveAttribute("aria-haspopup", "dialog");
  await user.click(opener);
  let dialog = await screen.findByRole("dialog", { name: "GIX" });
  // Its subtitle is the editors' (logo, name · market, what is held, today's price).
  expect(
    within(dialog).getByText(/Global Index Fund · Xetra/),
  ).toHaveTextContent(
    "Global Index Fund · Xetra · You hold 12 · today €100.00",
  );
  expect(within(dialog).getByText("€1,200.00")).toBeInTheDocument();
  expect(terms(dialog)).toEqual(["Units", "Price", "Kind", "Held in"]);
  expect(fact(dialog, "Units")).toHaveTextContent(/^12$/);
  expect(fact(dialog, "Price")).toHaveTextContent("€100.00");
  expect(fact(dialog, "Price")).toHaveTextContent(/Price from today/);
  expect(fact(dialog, "Kind")).toHaveTextContent("ETF");
  // Named even for one account (the line only names it), with its units.
  const held = within(fact(dialog, "Held in")!).getAllByRole("listitem");
  expect(held.map((li) => li.textContent)).toEqual(["Broker One12"]);

  // × closes it, and focus goes back to the line's opener.
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(opener).toHaveFocus();

  // A click on the line's Units, Price or Value cell opens it too.
  const [, unitsCell, priceCell, valueCell] = within(row).getAllByRole("cell");
  for (const cell of [unitsCell!, priceCell!, valueCell!]) {
    await user.click(cell);
    dialog = await screen.findByRole("dialog", { name: "GIX" });
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }
  expect(row).toHaveClass("cursor-pointer");
});

test("Buy, Sell, ⋯ and the buttons' cell open their own things, never the view; ⋯ holds History only", async () => {
  const user = renderPage();
  const row = await rowOf("Global Index Fund");
  await user.click(
    within(row).getByRole("button", { name: "Buy Global Index Fund · GIX" }),
  );
  const buy = await screen.findByRole("dialog", { name: "Buy GIX" });
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  await user.click(within(buy).getAllByRole("button", { name: "Close" })[0]!);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await user.click(
    within(row).getByRole("button", { name: "Sell Global Index Fund · GIX" }),
  );
  const sell = await screen.findByRole("dialog", { name: "Sell GIX" });
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  await user.click(within(sell).getAllByRole("button", { name: "Close" })[0]!);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  // The menu: History only (Edit units is the view's pencil now), and no View.
  await user.click(
    within(row).getByRole("button", {
      name: "More for Global Index Fund · GIX",
    }),
  );
  expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual([
    "History",
  ]);
  await user.click(screen.getByRole("menuitem", { name: "History" }));
  const history = await screen.findByRole("dialog", { name: "History of GIX" });
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  await user.click(
    within(history).getAllByRole("button", { name: "Close" })[0]!,
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  // A near miss beside the buttons, in their cell, opens nothing.
  const cell = within(row)
    .getByRole("button", { name: "Buy Global Index Fund · GIX" })
    .closest("[data-row-control]") as HTMLElement;
  expect(cell).not.toBeNull();
  await user.click(cell);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a never-priced line's notice opens the view, but its Change market button opens Change market", async () => {
  const user = renderPage(
    one(lineFixture({ price: null, value: null, next_price_at: null })),
  );
  const row = await rowOf("Global Index Fund");
  const notice = row.nextElementSibling as HTMLElement;
  await user.click(
    within(notice).getByRole("button", { name: "Change market" }),
  );
  const relist = await screen.findByRole("dialog", {
    name: "Change market for GIX",
  });
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  await user.click(
    within(relist).getAllByRole("button", { name: "Close" })[0]!,
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await user.click(within(notice).getByText(/No price yet/));
  const dialog = await screen.findByRole("dialog", { name: "GIX" });
  // Not priced: not counted, and the price says when it is tried again.
  expect(within(dialog).getByText("Not counted")).toBeInTheDocument();
  expect(fact(dialog, "Price")).toHaveTextContent(
    "No price yet. Next try during market hours.",
  );
});

test("the pencil edits the units in place, and Save shows the units saved", async () => {
  let units = "12.0000000000";
  const record: unknown[] = [];
  server.use(
    http.post("/api/v1/investments/entries/preview", () =>
      HttpResponse.json({
        units_after: "14.0000000000",
        cash: null,
        converted: false,
      }),
    ),
    http.post("/api/v1/investments/entries", async ({ request }) => {
      record.push(await request.json());
      units = "14.0000000000";
      return HttpResponse.json({
        entries: [entryFixture({ id: "e-new", type: "adjust", units: "2" })],
        cash: null,
      });
    }),
  );
  const user = renderPage(() =>
    one(
      lineFixture({
        units,
        value: units.startsWith("14") ? "1400.00" : "1200.00",
        accounts: [
          {
            account_id: "a-broker",
            display_name: "Broker One",
            units,
            by_hand: true,
          },
        ],
      }),
    ),
  );
  const row = await rowOf("Global Index Fund");
  await user.click(
    within(row).getByRole("button", { name: "GIX, Global Index Fund" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "GIX" });
  const pencil = within(dialog).getByRole("button", {
    name: "Edit units of GIX",
  });
  // Click → Enter edits: the pencil has focus on open.
  expect(pencil).toHaveFocus();

  // Cancel goes back to the view, focus on the pencil.
  await user.click(pencil);
  expect(dialog).toHaveAccessibleName("Edit units of GIX");
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(dialog).toHaveAccessibleName("GIX");
  await waitFor(() =>
    expect(
      within(dialog).getByRole("button", { name: "Edit units of GIX" }),
    ).toHaveFocus(),
  );

  // Save goes back to the view, which shows the units saved.
  await user.click(
    within(dialog).getByRole("button", { name: "Edit units of GIX" }),
  );
  const total = await within(dialog).findByLabelText("Units you hold now");
  await user.clear(total);
  await user.type(total, "14");
  await user.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(dialog).toHaveAccessibleName("GIX"));
  expect(record).toEqual([expect.objectContaining({ units: "2" })]);
  expect(fact(dialog, "Units")).toHaveTextContent(/^14$/);
  expect(within(dialog).getByText("€1,400.00")).toBeInTheDocument();
  await waitFor(() =>
    expect(
      within(dialog).getByRole("button", { name: "Edit units of GIX" }),
    ).toHaveFocus(),
  );
});

/** A unit edit's save: the overview reads `after` once it is recorded. */
function serveEdit(after: () => void) {
  const record: unknown[] = [];
  server.use(
    http.post("/api/v1/investments/entries/preview", () =>
      HttpResponse.json({
        units_after: "0.0000000000",
        cash: null,
        converted: false,
      }),
    ),
    http.post("/api/v1/investments/entries", async ({ request }) => {
      record.push(await request.json());
      after();
      return HttpResponse.json({
        entries: [entryFixture({ id: "e-new", type: "adjust", units: "-12" })],
        cash: null,
      });
    }),
  );
  return record;
}

test("a save that sells the line out leaves edit mode: the view, sold out, its heading focused, and the toast", async () => {
  let gone = false;
  const record = serveEdit(() => {
    gone = true;
  });
  const user = renderPage(() => one(gone ? soldOut() : lineFixture()));
  const row = await rowOf("Global Index Fund");
  await user.click(
    within(row).getByRole("button", { name: "GIX, Global Index Fund" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "GIX" });
  await user.click(
    within(dialog).getByRole("button", { name: "Edit units of GIX" }),
  );
  const total = await within(dialog).findByLabelText("Units you hold now");
  await user.clear(total);
  await user.type(total, "0");
  await user.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(dialog).toHaveAccessibleName("GIX"));
  expect(record).toEqual([expect.objectContaining({ units: "-12" })]);
  // Sold out now, and no longer editable: no pencil, so the heading has focus.
  expect(within(dialog).getByText("Sold out")).toBeInTheDocument();
  expect(
    within(dialog).queryByRole("button", { name: /^Edit units/ }),
  ).not.toBeInTheDocument();
  await waitFor(() =>
    expect(within(dialog).getByRole("heading", { name: "GIX" })).toHaveFocus(),
  );
  // The save still says what it did, with its Undo.
  expect(
    await screen.findByText("Saved: you now hold 0 GIX at Broker One."),
  ).toBeInTheDocument();
});

describe("east of UTC, just after midnight", () => {
  beforeEach(() => {
    env.TZ = "Asia/Tokyo";
    // 05:00 on 25 Oct in Tokyo; still 24 Oct in UTC.
    vi.setSystemTime(new Date("2026-10-24T20:00:00Z"));
  });

  test("an edit dated after the UTC day is confirmed in place, and Done goes back to the view", async () => {
    serveEdit(() => {});
    const user = renderPage(one(lineFixture()));
    const row = await rowOf("Global Index Fund");
    await user.click(
      within(row).getByRole("button", { name: "GIX, Global Index Fund" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "GIX" });
    await user.click(
      within(dialog).getByRole("button", { name: "Edit units of GIX" }),
    );
    const total = await within(dialog).findByLabelText("Units you hold now");
    await user.clear(total);
    await user.type(total, "0");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await user.click(
      await within(dialog).findByRole("button", { name: "Done" }),
    );
    expect(dialog).toHaveAccessibleName("GIX");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "Edit units of GIX" }),
      ).toHaveFocus(),
    );
  });
});

test("a line held only at Kraken has no pencil, and says its units change only there", async () => {
  const user = renderPage(
    one(coinLine({ accounts: [kraken("1.2040000000")], can_buy_more: false })),
  );
  const row = await rowOf("Example Coin");
  await user.click(
    within(row).getByRole("button", { name: "EXC, Example Coin" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "EXC" });
  await waitFor(() =>
    expect(
      within(dialog).getByText(
        "Synced from Kraken: its units change only there.",
      ),
    ).toBeInTheDocument(),
  );
  expect(
    within(dialog).queryByRole("button", { name: /^Edit units/ }),
  ).not.toBeInTheDocument();
  // Its account carries the link and says where its units come from.
  const held = within(fact(dialog, "Held in")!).getByRole("listitem");
  expect(held).toHaveTextContent("Kraken");
  expect(held).toHaveTextContent("Synced from Kraken");
  // No pencil: the heading has focus, so a stray Enter does nothing.
  expect(within(dialog).getByRole("heading", { name: "EXC" })).toHaveFocus();
});

const kraken = (units: string) => ({
  account_id: "k1",
  display_name: "Kraken",
  units,
  by_hand: false,
});

const soldOut = () =>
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

test("a line sold out, without children: no pencil, its badge and hint, and no other note", async () => {
  const user = renderPage(one(soldOut()));
  const row = await rowOf("Global Index Fund");
  await user.click(
    within(row).getByRole("button", { name: "GIX, Global Index Fund" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "GIX" });
  expect(within(dialog).getByText("Sold out")).toBeInTheDocument();
  expect(
    within(dialog).getByText(
      "Held no more. It stays here for 30 days after its last entry, so History can still correct it.",
    ),
  ).toBeInTheDocument();
  expect(
    within(dialog).queryByRole("button", { name: /^Edit units/ }),
  ).not.toBeInTheDocument();
  expect(within(dialog).queryByText(/Synced from Kraken/)).toBeNull();
});

function childrenOn() {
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
    http.get("/api/v1/investments/instruments/:id/owners", ({ request }) =>
      HttpResponse.json({
        account_id: new URL(request.url).searchParams.get("account_id"),
        household: "12.0000000000",
        children: [{ child_id: "c-1", units: "0.0000000000" }],
      }),
    ),
  );
}

test("with children, the pencil edits each owner's units in place, sold out or not", async () => {
  childrenOn();
  const user = renderPage(one(soldOut()));
  const row = await rowOf("Global Index Fund");
  await user.click(
    within(row).getByRole("button", { name: "GIX, Global Index Fund" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "GIX" });
  await user.click(
    await within(dialog).findByRole("button", { name: "Edit units of GIX" }),
  );
  expect(dialog).toHaveAccessibleName("Edit units of GIX");
  // A figure per owner: the household's and Mira's.
  expect(await within(dialog).findByLabelText("Mira")).toBeInTheDocument();
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  // Escape steps back to the view. jsdom's <dialog> fires no cancel on Escape: the
  // browser's event, sent by hand.
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(dialog).toHaveAccessibleName("GIX");
});

test("Hide amounts blurs the worth, the units and each account's units", async () => {
  setHideAmounts(true);
  const user = renderPage(one(coinLine()));
  const row = await rowOf("Example Coin");
  await user.click(
    within(row).getByRole("button", { name: "EXC, Example Coin" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "EXC" });
  expect(
    within(fact(dialog, "Units")!).getByText("hidden"),
  ).toBeInTheDocument();
  expect(within(fact(dialog, "Held in")!).getAllByText("hidden")).toHaveLength(
    2,
  );
  // The worth (the lead) and the subtitle's "You hold".
  expect(within(dialog).getAllByText("hidden").length).toBeGreaterThanOrEqual(
    5,
  );
});

test("an ISIN is shown to copy, and a priced line with no rate isn't counted", async () => {
  const user = renderPage(
    one(
      lineFixture({
        instrument: {
          ...lineFixture().instrument,
          isin: "XX0000000001",
          currency: "USD",
        },
        price: { ...lineFixture().price!, currency: "USD" },
        value: null,
      }),
    ),
  );
  const row = await rowOf("Global Index Fund");
  await user.click(
    within(row).getByRole("button", { name: "GIX, Global Index Fund" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "GIX" });
  expect(fact(dialog, "ISIN")).toHaveTextContent("XX0000000001");
  expect(
    within(fact(dialog, "ISIN")!).getByRole("button", { name: "Copy ISIN" }),
  ).toBeInTheDocument();
  expect(within(dialog).getByText("Not counted")).toBeInTheDocument();
  expect(
    within(dialog).getByText("No exchange rate for USD"),
  ).toBeInTheDocument();
});

test("on a child's page the view is titled for the child", async () => {
  server.use(
    http.get("/api/v1/accounts", () => HttpResponse.json([accountFixture()])),
  );
  render(
    <TestProviders>
      <OwnerContext.Provider value={{ id: "c-1", name: "Mira" }}>
        <HoldingsCard
          overview={one(lineFixture())}
          actions={{
            trade: () => {},
            buy: () => {},
            sell: () => {},
            menu: () => {},
            relist: () => {},
          }}
        />
      </OwnerContext.Provider>
    </TestProviders>,
  );
  const user = userEvent.setup();
  const row = await rowOf("Global Index Fund");
  await user.click(
    within(row).getByRole("button", { name: "GIX, Global Index Fund" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "GIX · Mira" });
  expect(within(dialog).getByText(/Mira holds/)).toBeInTheDocument();
  await user.click(
    within(dialog).getByRole("button", { name: "Edit units of GIX" }),
  );
  expect(dialog).toHaveAccessibleName("Edit units of GIX · Mira");
});
