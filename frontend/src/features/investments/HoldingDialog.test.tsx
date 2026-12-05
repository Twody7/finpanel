import { useState } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { focusManager } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import type { Account } from "@/features/accounts/useAccounts";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, problem, server } from "@/test/server";
import type { Entry, EntryIn, Line, Listing, Overview } from "./api";
import { EditUnitsDialog } from "./EditUnitsDialog";
import { addUnits } from "./entryForm";
import {
  accountFixture,
  coinLine,
  entryFixture,
  lineFixture,
  listingFixture,
  overviewFixture,
} from "./fixtures";
import { HoldingDialog, type HoldingRequest } from "./HoldingDialog";
import { OwnerContext, type Owner } from "./owner";

// Lisbon, so the local day and the UTC day agree at 10:00 on 24 Oct (UTC+1 then); the
// tomorrow-dated tests move east of UTC on purpose.
// Node reads TZ again whenever it is set.
const env = (
  globalThis as unknown as {
    process: { env: Record<string, string | undefined> };
  }
).process.env;
const ZONE = env.TZ;
beforeAll(() => {
  env.TZ = "Europe/Lisbon";
});
afterAll(() => {
  if (ZONE === undefined) delete env.TZ;
  else env.TZ = ZONE;
});
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["Date"],
    now: new Date("2026-10-24T09:00:00Z"),
  });
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.removeItem("finpanel.hideAmounts");
  localStorage.removeItem("finpanel.investments.boughtAt");
});

type Answer<B> = (body: B) => unknown;
const respond = (out: unknown) =>
  out instanceof Response ? out : HttpResponse.json(out as never);

const wallet = accountFixture({
  id: "a-wallet",
  display_name: "Hardware wallet",
  manual_kind: "other",
});
const coinExchange = accountFixture({
  id: "a-exchange",
  display_name: "Coin exchange",
  manual_kind: "exchange_cash",
});

/** The API the dialog talks to, recording what it was sent. */
function serve(
  opts: {
    accounts?: Account[] | (() => Account[]);
    overview?: Overview;
    entries?: Entry[] | (() => Entry[] | Promise<Entry[]>);
    search?: Listing[] | ((q: string) => unknown);
    preview?: Answer<EntryIn>;
    record?: Answer<EntryIn>;
    remove?: (id: string) => unknown;
    relist?: Answer<unknown>;
  } = {},
) {
  const calls = {
    preview: [] as EntryIn[],
    record: [] as EntryIn[],
    deleted: [] as string[],
    /** Each save's Undo: the ids it took back, and the view it was asked from. */
    undone: [] as { ids: string[]; owner: string | null }[],
    /** The view each read and delete was asked from (`?owner=`). */
    owners: [] as string[],
    restored: [] as unknown[],
    relist: [] as unknown[],
    instruments: [] as Listing[],
    searches: [] as string[],
  };
  const accounts = opts.accounts ?? [accountFixture()];
  const entries = opts.entries ?? [];
  server.use(
    http.get("/api/v1/accounts", () =>
      HttpResponse.json(typeof accounts === "function" ? accounts() : accounts),
    ),
    http.get("/api/v1/investments/overview", ({ request }) => {
      calls.owners.push(`overview:${ownerOf(request)}`);
      return HttpResponse.json(opts.overview ?? overviewFixture());
    }),
    http.get(
      "/api/v1/investments/instruments/:id/entries",
      async ({ request }) => {
        calls.owners.push(`entries:${ownerOf(request)}`);
        return HttpResponse.json(
          typeof entries === "function" ? await entries() : entries,
        );
      },
    ),
    http.get("/api/v1/investments/search", ({ request }) => {
      const q = new URL(request.url).searchParams.get("q") ?? "";
      calls.searches.push(q);
      const search = opts.search ?? [];
      return respond(typeof search === "function" ? search(q) : search);
    }),
    http.post("/api/v1/investments/instruments", async ({ request }) => {
      const body = (await request.json()) as Listing;
      calls.instruments.push(body);
      return HttpResponse.json({
        id: `i-${body.symbol.toLowerCase()}`,
        kind: body.kind,
        name: body.name,
        symbol: body.symbol,
        exchange: body.exchange,
        exchange_name: body.exchange_name,
        currency: body.currency,
        isin: body.isin,
        coingecko_id: body.coingecko_id,
      });
    }),
    http.post("/api/v1/investments/entries/preview", async ({ request }) => {
      const body = (await request.json()) as EntryIn;
      calls.preview.push(body);
      return respond(
        opts.preview?.(body) ?? {
          units_after: addUnits("12", String(body.units)),
          cash: null,
          converted: false,
        },
      );
    }),
    http.post("/api/v1/investments/entries", async ({ request }) => {
      const body = (await request.json()) as EntryIn;
      calls.record.push(body);
      return respond(
        opts.record?.(body) ?? {
          entries: [
            entryFixture({
              id: "e-new",
              day: body.day,
              type: body.type,
              units: String(body.units),
            }),
          ],
          cash: null,
        },
      );
    }),
    http.delete("/api/v1/investments/entries/:id", ({ params, request }) => {
      calls.owners.push(`delete:${ownerOf(request)}`);
      const id = String(params.id);
      calls.deleted.push(id);
      return respond(opts.remove?.(id) ?? deletedFixture(id));
    }),
    http.post("/api/v1/investments/entries/undo", async ({ request }) => {
      const { entry_ids } = (await request.json()) as { entry_ids: string[] };
      calls.undone.push({
        ids: entry_ids,
        owner: new URL(request.url).searchParams.get("owner"),
      });
      return HttpResponse.json(entry_ids.map((id) => deletedFixture(id)));
    }),
    http.post("/api/v1/investments/entries/restore", async ({ request }) => {
      calls.owners.push(`restore:${ownerOf(request)}`);
      const body = await request.json();
      calls.restored.push(body);
      return HttpResponse.json(entryFixture());
    }),
    http.post("/api/v1/investments/holdings/relist", async ({ request }) => {
      const body = await request.json();
      calls.relist.push(body);
      return respond(
        opts.relist?.(body) ?? {
          id: "i-abcd",
          kind: "stock",
          name: "Alpha Beta Corp",
          symbol: "ABCD",
          exchange: "NMS",
          exchange_name: "NASDAQ",
          currency: "USD",
          isin: null,
          coingecko_id: null,
        },
      );
    }),
  );
  return calls;
}

const ownerOf = (request: Request) =>
  new URL(request.url).searchParams.get("owner") ?? "household";

function deletedFixture(id: string) {
  return {
    id,
    holding_id: "h-1",
    account_id: "a-broker",
    instrument_id: "i-gix",
    owner_child_id: null,
    day: "2026-10-23",
    type: "buy",
    units: "2.0000000000",
    price: "100.0000000000",
    fees: "1.0000",
    cash_amount: "-201.0000",
    cash_currency: "EUR",
    source: "manual",
    external_id: null,
    note: null,
  };
}

/** What a test opens: one of the page's requests, or Edit units on its own (the page opens it
 *  in a holding's view, `HoldingView`, in place). */
type Opened = HoldingRequest | { mode: "edit"; line: Line };

function Shown({ request, onClose }: { request: Opened; onClose: () => void }) {
  return request.mode === "edit" ? (
    <EditUnitsDialog line={request.line} onClose={onClose} />
  ) : (
    <HoldingDialog request={request} onClose={onClose} />
  );
}

/** The page's part: the dialog is mounted while a request is open, and closing unmounts it.
 *  A child's page sets the owner every dialog acts for. */
function Host({ request, owner }: { request: Opened; owner?: Owner }) {
  const [open, setOpen] = useState(true);
  return open ? (
    <OwnerContext.Provider value={owner}>
      <Shown request={request} onClose={() => setOpen(false)} />
    </OwnerContext.Provider>
  ) : null;
}

function open(
  request: Opened,
  opts: Parameters<typeof serve>[0] & { owner?: Owner } = {},
) {
  const calls = serve(opts);
  render(<Host request={request} owner={opts.owner} />, {
    wrapper: TestProviders,
  });
  return { calls, user: userEvent.setup() };
}

const dialogNamed = async (name: string) =>
  within(await screen.findByRole("dialog", { name }));

/** An Edit units dialog once its form is there: while it reads the accounts it shows a
 *  skeleton, in a dialog of its own. */
const editUnitsNamed = async (name: string) =>
  within(
    await waitFor(() => {
      const dialog = screen.getByRole("dialog", { name });
      if (!dialog.querySelector("form"))
        throw new Error(`${name} is still loading`);
      return dialog;
    }),
  );

/** The summary line Save is described by: screen readers hear it on reaching Save. */
const summaryOf = (save: HTMLElement) =>
  document.getElementById(save.getAttribute("aria-describedby") ?? "")!;

test("Buy needs only units; the date defaults to today", async () => {
  const { calls, user } = open({ mode: "more", line: lineFixture() });
  const dialog = await dialogNamed("Buy GIX");
  // What is held, under the title.
  expect(dialog.getByText(/Global Index Fund · Xetra/)).toHaveTextContent(
    "Global Index Fund · Xetra · You hold 12 · today €100.00",
  );
  const units = await dialog.findByLabelText("Units");
  await waitFor(() => expect(units).toHaveFocus());
  expect(dialog.getByLabelText("Date")).toHaveValue("2026-10-24");
  // Held in one place: nothing to choose, and the summary names it.
  expect(dialog.queryByLabelText("Bought at")).not.toBeInTheDocument();
  await user.type(units, "2");
  const save = dialog.getByRole("button", { name: "Save" });
  await waitFor(() =>
    expect(summaryOf(save)).toHaveTextContent(
      "You'll hold 14 GIX · at Broker One",
    ),
  );
  await user.click(save);
  await waitFor(() =>
    expect(calls.record).toEqual([
      {
        type: "buy",
        instrument_id: "i-gix",
        account_id: "a-broker",
        day: "2026-10-24",
        units: "2",
      },
    ]),
  );
  expect(
    await screen.findByText("Saved: bought 2 GIX on 24 Oct."),
  ).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  // Undo takes back what was saved.
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(calls.undone).toEqual([{ ids: ["e-new"], owner: null }]),
  );
});

test("asks where only when the holding is in more than one place", async () => {
  open(
    { mode: "more", line: coinLine() },
    {
      accounts: [wallet, coinExchange],
      entries: [
        entryFixture({
          id: "e-2",
          instrument_id: "i-coin",
          account_id: "a-exchange",
          account_name: "Coin exchange",
        }),
        entryFixture({
          id: "e-1",
          instrument_id: "i-coin",
          account_id: "a-wallet",
          account_name: "Hardware wallet",
          day: "2026-08-02",
        }),
      ],
    },
  );
  const dialog = await dialogNamed("Buy EXC");
  const where = await dialog.findByLabelText("Bought at");
  expect(
    within(where)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual(["Hardware wallet · EUR", "Coin exchange · EUR"]);
  // The account of the newest entry.
  expect(where).toHaveValue("a-exchange");
  expect(
    dialog.getByText(
      "You hold it in 2 accounts: pick the one this buy went into.",
    ),
  ).toBeInTheDocument();
});

test("the summary shows the cash before and after when a price is given", async () => {
  const { calls, user } = open(
    { mode: "more", line: lineFixture() },
    {
      preview: (body) => ({
        units_after: "14",
        cash: body.price
          ? {
              account_id: "a-broker",
              currency: "EUR",
              before: "350.00",
              after: "149.00",
            }
          : null,
        converted: false,
      }),
    },
  );
  const dialog = await dialogNamed("Buy GIX");
  await user.type(await dialog.findByLabelText("Units"), "2");
  await user.type(
    dialog.getByLabelText("Price per unit in EUR (optional)"),
    "100",
  );
  await user.type(dialog.getByLabelText("Fees in EUR (optional)"), "1");
  const save = dialog.getByRole("button", { name: "Save" });
  await waitFor(() =>
    expect(summaryOf(save)).toHaveTextContent(
      "You'll hold 14 GIX · €201.00 comes off the cash at Broker One (€350.00 → €149.00)",
    ),
  );
  // The dry-run is the same body the save sends; no child fields yet.
  expect(calls.preview.at(-1)).toEqual({
    type: "buy",
    instrument_id: "i-gix",
    account_id: "a-broker",
    day: "2026-10-24",
    units: "2",
    price: "100",
    fees: "1",
  });
  // Not a live region: it would chatter on every keystroke.
  expect(summaryOf(save)).not.toHaveAttribute("aria-live");
});

test("the summary says 'about' for a converted price, and when the cash goes below zero", async () => {
  const { user } = open(
    {
      mode: "more",
      line: lineFixture({
        instrument: {
          ...lineFixture().instrument,
          currency: "USD",
        },
      }),
    },
    {
      preview: () => ({
        units_after: "14",
        cash: {
          account_id: "a-broker",
          currency: "EUR",
          before: "350.00",
          after: "-120.12",
        },
        converted: true,
      }),
    },
  );
  const dialog = await dialogNamed("Buy GIX");
  await user.type(await dialog.findByLabelText("Units"), "2");
  await user.type(
    dialog.getByLabelText("Price per unit in USD (optional)"),
    "270",
  );
  const save = dialog.getByRole("button", { name: "Save" });
  await waitFor(() =>
    expect(summaryOf(save)).toHaveTextContent(
      "You'll hold 14 GIX · about €470.12 comes off the cash at Broker One (€350.00 → −€120.12)",
    ),
  );
  expect(summaryOf(save)).toHaveTextContent(
    "That takes the cash at Broker One below zero. Check the units and price, or update the cash first.",
  );
});

test("the summary names a bank's own sync, and an account with no balance yet", async () => {
  const bankLine = lineFixture({
    accounts: [
      {
        account_id: "a-bank",
        display_name: "Main bank",
        units: "12.0000000000",
        by_hand: true,
      },
    ],
  });
  const { user } = open(
    { mode: "more", line: bankLine },
    {
      accounts: [
        accountFixture({
          id: "a-bank",
          kind: "bank",
          manual_kind: null,
          display_name: "Main bank",
        }),
      ],
    },
  );
  const dialog = await dialogNamed("Buy GIX");
  await user.type(await dialog.findByLabelText("Units"), "2");
  await user.type(
    dialog.getByLabelText("Price per unit in EUR (optional)"),
    "100",
  );
  const save = dialog.getByRole("button", { name: "Save" });
  await waitFor(() =>
    expect(summaryOf(save)).toHaveTextContent(
      "You'll hold 14 GIX · the cash at Main bank updates with its next sync",
    ),
  );
});

test("a manual account with no balance yet says so instead of a before and after", async () => {
  const { user } = open(
    { mode: "more", line: lineFixture() },
    {
      accounts: [accountFixture({ balance: null })],
      preview: () => ({
        units_after: "14",
        cash: {
          account_id: "a-broker",
          currency: "EUR",
          before: "0.00",
          after: "-200.00",
        },
        converted: false,
      }),
    },
  );
  const dialog = await dialogNamed("Buy GIX");
  await user.type(await dialog.findByLabelText("Units"), "2");
  await user.type(
    dialog.getByLabelText("Price per unit in EUR (optional)"),
    "100",
  );
  const save = dialog.getByRole("button", { name: "Save" });
  await waitFor(() =>
    expect(summaryOf(save)).toHaveTextContent(
      "You'll hold 14 GIX · €200.00 comes off the cash at Broker One, which has no balance yet",
    ),
  );
});

test("a sale above what is held there says how many you hold, on blur", async () => {
  const { calls, user } = open(
    { mode: "sold", line: lineFixture() },
    {
      preview: (body) => ({
        units_after: addUnits("12", `-${String(body.units)}`),
        cash: null,
        converted: false,
      }),
    },
  );
  const dialog = await dialogNamed("Sell GIX");
  const units = await dialog.findByLabelText("Units");
  expect(dialog.getByText("You hold 12 at Broker One.")).toBeInTheDocument();
  expect(dialog.queryByLabelText("Sold from")).not.toBeInTheDocument();
  expect(
    dialog.getByText(
      "Leave it empty if you don't know it: the cash at the account then stays as it is.",
    ),
  ).toBeInTheDocument();
  await user.type(units, "13");
  // Never while typing.
  expect(dialog.queryByText(/12 or fewer/)).not.toBeInTheDocument();
  await user.tab();
  expect(
    dialog.getByText("You hold 12 at Broker One: enter 12 or fewer."),
  ).toBeInTheDocument();
  expect(units).toHaveAttribute("aria-invalid", "true");
  // Editing the field clears its error.
  await user.clear(units);
  expect(dialog.queryByText(/12 or fewer/)).not.toBeInTheDocument();
  await user.type(units, "12");
  const save = dialog.getByRole("button", { name: "Save" });
  await waitFor(() =>
    expect(summaryOf(save)).toHaveTextContent("You'll hold none at Broker One"),
  );
  await user.click(save);
  await waitFor(() =>
    expect(calls.record).toEqual([
      expect.objectContaining({ type: "sell", units: "12" }),
    ]),
  );
  expect(
    await screen.findByText("Saved: sold 12 GIX on 24 Oct."),
  ).toBeInTheDocument();
});

test("Save checks every field, says what to fix and focuses the first", async () => {
  const { calls, user } = open({ mode: "more", line: lineFixture() });
  const dialog = await dialogNamed("Buy GIX");
  const units = await dialog.findByLabelText("Units");
  const price = dialog.getByLabelText("Price per unit in EUR (optional)");
  const fees = dialog.getByLabelText("Fees in EUR (optional)");
  await user.type(price, "0");
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(
    dialog.getByText("Enter how many units you bought, like 2 or 0.5."),
  ).toBeInTheDocument();
  expect(
    dialog.getByText(
      "Enter the price per unit as a number above zero, or leave it empty.",
    ),
  ).toBeInTheDocument();
  expect(units).toHaveFocus();
  await user.type(units, "1.12345678901");
  await user.tab();
  expect(dialog.getByText("Use at most 10 decimals.")).toBeInTheDocument();
  await user.clear(units);
  await user.type(units, "2");
  await user.clear(price);
  // Fees without a price: not flagged on blur, only on Save.
  await user.type(fees, "1.50");
  await user.tab();
  expect(dialog.queryByText(/Fees go with a price/)).not.toBeInTheDocument();
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(
    dialog.getByText(
      "Fees go with a price: enter the price per unit too, or leave fees empty.",
    ),
  ).toBeInTheDocument();
  expect(fees).toHaveFocus();
  expect(calls.record).toEqual([]);
});

test("a listing sold out is bought again as a new holding, never as one held", async () => {
  const soldOut = lineFixture({
    units: "0.0000000000",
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
  const { user } = open(
    { mode: "trade" },
    {
      search: [listingFixture()],
      overview: overviewFixture({
        groups: [{ kind: "etf", value: "0.0000", lines: [soldOut] }],
      }),
    },
  );
  const dialog = await dialogNamed("Trade");
  const search = await dialog.findByRole("combobox", {
    name: "What did you buy?",
  });
  await user.type(search, "glo");
  const [option] = await dialog.findAllByRole("option");
  expect(option).toHaveTextContent("Global Index Fund · GIX");
  expect(option).not.toHaveTextContent("You hold");
});

test("picking a listing you already hold becomes a Buy of it", async () => {
  const { calls, user } = open(
    { mode: "trade" },
    {
      search: [
        listingFixture({
          name: "Global Index Fund Acc",
          symbol: "GIA",
          isin: "IE0000000001",
        }),
        listingFixture(),
      ],
    },
  );
  const dialog = await dialogNamed("Trade");
  const search = await dialog.findByRole("combobox", {
    name: "What did you buy?",
  });
  await waitFor(() => expect(search).toHaveFocus());
  expect(
    dialog.getByText(
      "A name, ticker or ISIN, like Vanguard FTSE All-World, AAPL or IE00B3RBWM25.",
    ),
  ).toBeInTheDocument();
  await user.type(search, "glo");
  const options = await dialog.findAllByRole("option");
  // What is held comes first, and says so.
  expect(options[0]).toHaveTextContent("Global Index Fund · GIX");
  expect(options[0]).toHaveTextContent("ETF");
  expect(options[0]).toHaveTextContent("Xetra · EUR · You hold 12");
  expect(options[1]).toHaveTextContent("Xetra · EUR · IE0000000001");
  expect(
    dialog.getByText(
      "Pick the market you bought on: its price is the one finpanel follows. Coins are in the same search.",
    ),
  ).toBeInTheDocument();
  await user.click(options[0]!);
  await waitFor(() =>
    expect(calls.instruments).toEqual([
      expect.objectContaining({ symbol: "GIX", exchange: "GER" }),
    ]),
  );
  // The pick takes the list's place, with what is held; then Buy's fields.
  expect(dialog.queryByRole("listbox")).not.toBeInTheDocument();
  expect(dialog.getByText(/You hold 12 ·/)).toHaveTextContent(
    "You hold 12 · today €100.00",
  );
  expect(dialog.getByRole("button", { name: "Change" })).toBeInTheDocument();
  const units = dialog.getByLabelText("Units");
  await waitFor(() => expect(units).toHaveFocus());
  expect(dialog.queryByLabelText("Bought at")).not.toBeInTheDocument();
  // The title stays: changing it under the person is disorienting.
  expect(screen.getByRole("dialog")).toHaveAccessibleName("Trade");
  await user.type(units, "3");
  const save = dialog.getByRole("button", { name: "Save" });
  await waitFor(() =>
    expect(summaryOf(save)).toHaveTextContent(
      "You'll hold 15 GIX · at Broker One",
    ),
  );
  await user.click(save);
  await waitFor(() =>
    expect(calls.record).toEqual([
      {
        type: "buy",
        instrument_id: "i-gix",
        account_id: "a-broker",
        day: "2026-10-24",
        units: "3",
      },
    ]),
  );
});

test("a new holding lists every account it can go into, by-hand cash first", async () => {
  const { calls, user } = open(
    { mode: "trade" },
    {
      accounts: [
        accountFixture({
          id: "a-bank",
          kind: "bank",
          manual_kind: null,
          display_name: "Main bank",
        }),
        accountFixture({
          id: "a-jar",
          manual_kind: "cash",
          display_name: "Cash jar",
        }),
        coinExchange,
        accountFixture(),
        accountFixture({
          id: "a-kraken",
          kind: "exchange",
          manual_kind: null,
          display_name: "Synced exchange",
        }),
      ],
      search: [
        listingFixture({
          kind: "stock",
          name: "Example Motors",
          symbol: "EXM",
          exchange: "NMS",
          exchange_name: "NASDAQ",
          currency: "USD",
        }),
      ],
      preview: () => ({
        units_after: "3",
        cash: {
          account_id: "a-broker",
          currency: "EUR",
          before: "350.00",
          after: "50.00",
        },
        converted: true,
      }),
    },
  );
  const dialog = await dialogNamed("Trade");
  await user.type(
    await dialog.findByRole("combobox", { name: "What did you buy?" }),
    "exm",
  );
  await user.click(await dialog.findByRole("option"));
  // The picked listing: name · symbol, its kind, and where it trades.
  expect(dialog.getByText("Example Motors · EXM")).toBeInTheDocument();
  expect(dialog.getByText("Stock")).toBeInTheDocument();
  expect(dialog.getByText("NASDAQ · USD")).toBeInTheDocument();
  const where = dialog.getByLabelText("Bought at");
  expect(
    within(where)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual([
    "Broker One · EUR",
    "Coin exchange · EUR",
    "Cash jar · EUR",
    "Main bank · EUR",
  ]);
  expect(where).toHaveValue("a-broker");
  expect(
    dialog.getByText(/Not in the list\? Add the account on/),
  ).toHaveTextContent(
    "Not in the list? Add the account on Admin → Accounts first.",
  );
  expect(
    dialog.getByText(
      "The day you bought it. For a holding you've had for a while, an older date keeps this year's figures right.",
    ),
  ).toBeInTheDocument();
  expect(
    dialog.getByLabelText("Price per unit in USD (optional)"),
  ).toBeInTheDocument();
  await user.selectOptions(where, "a-exchange");
  await user.selectOptions(where, "a-broker");
  await user.type(dialog.getByLabelText("Units"), "3");
  await user.type(
    dialog.getByLabelText("Price per unit in USD (optional)"),
    "110",
  );
  const save = dialog.getByRole("button", { name: "Save" });
  await waitFor(() =>
    expect(summaryOf(save)).toHaveTextContent(
      "New holding: 3 EXM at Broker One · about €300.00 comes off the cash at Broker One (€350.00 → €50.00)",
    ),
  );
  await user.click(save);
  await waitFor(() =>
    expect(calls.record).toEqual([
      expect.objectContaining({
        instrument_id: "i-exm",
        account_id: "a-broker",
      }),
    ]),
  );
  // The next new holding starts from this choice.
  expect(localStorage.getItem("finpanel.investments.boughtAt")).toBe(
    "a-broker",
  );
});

describe("a crypto wallet in the forms", () => {
  const cold = accountFixture({
    id: "a-cold",
    display_name: "Cold wallet",
    manual_kind: "crypto_wallet",
    balance: null,
  });
  const accounts = [
    accountFixture({
      id: "a-jar",
      manual_kind: "cash",
      display_name: "Cash jar",
    }),
    cold,
    accountFixture(),
  ];
  const BUY_HINT =
    "Leave it empty if you don't know it: the cash at the account then stays as it is.";
  const WALLET_HINT =
    "Optional. A crypto wallet holds no money, so no cash moves either way.";

  test("a coin can go into it: ranked with the cash at brokers, named by its type, and the price hint follows the account", async () => {
    const { calls, user } = open(
      { mode: "trade" },
      {
        accounts,
        search: [
          listingFixture({
            kind: "crypto",
            name: "Example Coin",
            symbol: "EXC",
            exchange: "CRYPTO",
            exchange_name: "CoinGecko",
            yahoo_symbol: null,
            coingecko_id: "example-coin",
          }),
        ],
      },
    );
    const dialog = await dialogNamed("Trade");
    await user.type(
      await dialog.findByRole("combobox", { name: "What did you buy?" }),
      "exc",
    );
    await user.click(await dialog.findByRole("option"));
    const where = dialog.getByLabelText("Bought at");
    expect(
      within(where)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      "Broker One · EUR",
      "Cold wallet · Crypto wallet",
      "Cash jar · EUR",
    ]);
    expect(dialog.getByText(BUY_HINT)).toBeInTheDocument();
    await user.selectOptions(where, "a-cold");
    expect(dialog.getByText(WALLET_HINT)).toBeInTheDocument();
    expect(dialog.queryByText(BUY_HINT)).not.toBeInTheDocument();
    await user.type(dialog.getByLabelText("Units"), "0.5");
    await user.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.record).toEqual([
        expect.objectContaining({ account_id: "a-cold" }),
      ]),
    );
  });

  test("with only a wallet, the search still opens; a fund picked says where to record it", async () => {
    const { user } = open(
      { mode: "trade" },
      {
        accounts: [cold],
        search: [listingFixture({ symbol: "NEW", name: "New Fund" })],
      },
    );
    const dialog = await dialogNamed("Trade");
    await user.type(
      await dialog.findByRole("combobox", { name: "What did you buy?" }),
      "new",
    );
    await user.click(await dialog.findByRole("option"));
    expect(dialog.getByText("New Fund · NEW")).toBeInTheDocument();
    expect(
      dialog.getByText(/There's no account to record it in yet/),
    ).toBeInTheDocument();
    expect(dialog.queryByLabelText("Units")).not.toBeInTheDocument();
    expect(
      dialog.queryByRole("button", { name: "Save" }),
    ).not.toBeInTheDocument();
    // Change picks another listing.
    expect(dialog.getByRole("button", { name: /change/i })).toBeInTheDocument();
  });

  test("a fund never offers it", async () => {
    const { user } = open(
      { mode: "trade" },
      {
        accounts,
        search: [listingFixture({ symbol: "NEW", name: "New Fund" })],
      },
    );
    const dialog = await dialogNamed("Trade");
    await user.type(
      await dialog.findByRole("combobox", { name: "What did you buy?" }),
      "new",
    );
    await user.click(await dialog.findByRole("option"));
    const where = dialog.getByLabelText("Bought at");
    expect(
      within(where)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Broker One · EUR", "Cash jar · EUR"]);
  });
});

test("with one account to go into, it is named rather than offered", async () => {
  const { user } = open(
    { mode: "trade" },
    { search: [listingFixture({ symbol: "NEW", name: "New Fund" })] },
  );
  const dialog = await dialogNamed("Trade");
  await user.type(
    await dialog.findByRole("combobox", { name: "What did you buy?" }),
    "new",
  );
  await user.click(await dialog.findByRole("option"));
  expect(dialog.queryByLabelText("Bought at")).not.toBeInTheDocument();
  expect(dialog.getByText("Bought at")).toBeInTheDocument();
  expect(dialog.getAllByText("Broker One").length).toBeGreaterThan(0);
});

test("with no account to record it in, it says where to add one", async () => {
  open({ mode: "trade" }, { accounts: [] });
  const dialog = await dialogNamed("Trade");
  expect(
    await dialog.findByText(/There's no account to record it in yet/),
  ).toHaveTextContent(
    "There's no account to record it in yet. Add one on Admin → Accounts: Cash at a broker for shares and funds, or a Crypto wallet for coins you keep yourself. Then come back.",
  );
  expect(
    dialog.getByRole("link", { name: "Admin → Accounts" }),
  ).toBeInTheDocument();
  expect(
    dialog.queryByRole("button", { name: "Save" }),
  ).not.toBeInTheDocument();
  expect(dialog.queryByRole("combobox")).not.toBeInTheDocument();
});

test("the search: arrows and Enter pick, Escape closes the list first, and its states say what happened", async () => {
  const { calls, user } = open(
    { mode: "trade" },
    {
      search: (q) =>
        q === "zzz"
          ? []
          : q === "busy"
            ? problem(429, "too-many-requests", "Too many requests")
            : [
                listingFixture({ symbol: "AAA", name: "Alpha" }),
                listingFixture({ symbol: "BBB", name: "Beta" }),
              ],
    },
  );
  const dialog = await dialogNamed("Trade");
  const search = await dialog.findByRole("combobox", {
    name: "What did you buy?",
  });
  // Save before a pick says what to do.
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(
    dialog.getByText(
      "Pick what you bought from the list: search by name, ticker or ISIN.",
    ),
  ).toBeInTheDocument();
  expect(search).toHaveFocus();

  await user.type(search, "zzz");
  expect(
    await dialog.findByText(
      'Nothing found for "zzz". Try the ticker or the ISIN: both are on your broker\'s statement.',
    ),
  ).toBeInTheDocument();
  expect(dialog.getByText("No results")).toBeInTheDocument();

  await user.clear(search);
  await user.type(search, "busy");
  expect(
    await dialog.findByText(
      "That's a lot of searches in a row: wait a minute, then search again.",
    ),
  ).toBeInTheDocument();

  await user.clear(search);
  await user.type(search, "al");
  expect(await dialog.findAllByRole("option")).toHaveLength(2);
  expect(dialog.getByText("2 results")).toBeInTheDocument();
  expect(search).toHaveAttribute("aria-expanded", "true");
  await user.keyboard("{ArrowDown}{ArrowDown}");
  const active = dialog.getAllByRole("option")[1]!;
  expect(active).toHaveAttribute("aria-selected", "true");
  expect(search).toHaveAttribute("aria-activedescendant", active.id);
  // Up from the top wraps to the bottom.
  await user.keyboard("{ArrowUp}{ArrowUp}");
  expect(dialog.getAllByRole("option")[1]).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // Escape closes the list, not the dialog.
  await user.keyboard("{Escape}");
  expect(dialog.queryByRole("listbox")).not.toBeInTheDocument();
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  await user.keyboard("{ArrowDown}");
  expect(await dialog.findAllByRole("option")).toHaveLength(2);
  await user.keyboard("{Enter}");
  expect(await dialog.findByText("Alpha · AAA")).toBeInTheDocument();
  // Change goes back to the search, the query kept.
  await user.click(dialog.getByRole("button", { name: "Change" }));
  const again = dialog.getByRole("combobox", { name: "What did you buy?" });
  expect(again).toHaveValue("al");
  expect(again).toHaveFocus();
  expect(calls.record).toEqual([]);
});

test("Edit units sets a total, adds or takes off, and sends the change", async () => {
  const { calls, user } = open(
    { mode: "edit", line: coinLine() },
    {
      accounts: [wallet, coinExchange, accountFixture()],
      preview: (body) => ({
        units_after: addUnits("0.9936", String(body.units)),
        cash: null,
        converted: false,
      }),
    },
  );
  const dialog = await editUnitsNamed("Edit units of EXC");
  expect(dialog.getByText(/Example Coin/)).toHaveTextContent(
    "Example Coin · You hold 1.204",
  );
  const account = await dialog.findByLabelText("Account");
  expect(account).toHaveValue("a-wallet");
  // The accounts holding it, then every other one it could move to.
  expect(
    within(account).getByRole("group", { name: "Other accounts" }),
  ).toHaveTextContent("Broker One · EUR");
  const how = dialog.getByRole("group", { name: "How" });
  expect(
    within(how).getByRole("button", { name: "Set total to" }),
  ).toHaveAttribute("aria-pressed", "true");
  const total = dialog.getByLabelText("Units you hold now");
  expect(total).toHaveValue("0.9936");
  await waitFor(() => expect(total).toHaveFocus());
  expect(
    dialog.getByText(
      "Why it changed, like a move to a hardware wallet or a staking reward.",
    ),
  ).toBeInTheDocument();
  const save = dialog.getByRole("button", { name: "Save" });
  await user.click(save);
  expect(
    dialog.getByText("That's what you hold already: enter the new figure."),
  ).toBeInTheDocument();
  await user.clear(total);
  await user.type(total, "1");
  await waitFor(() =>
    expect(summaryOf(save)).toHaveTextContent(
      "You'll hold 1 EXC at Hardware wallet (+0.0064) · cash isn't touched",
    ),
  );

  await user.click(within(how).getByRole("button", { name: "Take off" }));
  const take = dialog.getByLabelText("Units to take off");
  await user.type(take, "2");
  await user.tab();
  expect(
    dialog.getByText(
      "You hold 0.9936 at Hardware wallet: take off at most that.",
    ),
  ).toBeInTheDocument();

  await user.click(within(how).getByRole("button", { name: "Add" }));
  const add = dialog.getByLabelText("Units to add");
  await user.click(save);
  expect(
    dialog.getByText("Enter how many units to add, like 0.01."),
  ).toBeInTheDocument();
  await user.type(add, "0.01");
  await user.type(dialog.getByLabelText("Note (optional)"), "Staking reward");
  await user.click(save);
  await waitFor(() =>
    expect(calls.record).toEqual([
      {
        type: "adjust",
        instrument_id: "i-coin",
        account_id: "a-wallet",
        day: "2026-10-24",
        units: "0.01",
        note: "Staking reward",
      },
    ]),
  );
  expect(
    await screen.findByText(
      "Saved: you now hold 1.0036 EXC at Hardware wallet.",
    ),
  ).toBeInTheDocument();
});

test("Edit units can move units into an account that doesn't hold them yet", async () => {
  const { calls, user } = open(
    { mode: "edit", line: coinLine() },
    { accounts: [wallet, coinExchange, accountFixture()] },
  );
  const dialog = await editUnitsNamed("Edit units of EXC");
  const account = await dialog.findByLabelText("Account");
  await user.selectOptions(account, "a-broker");
  // Nothing held there: the total starts at 0.
  expect(dialog.getByLabelText("Units you hold now")).toHaveValue("0");
  await user.clear(dialog.getByLabelText("Units you hold now"));
  await user.type(dialog.getByLabelText("Units you hold now"), "0,5");
  await user.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(calls.record).toEqual([
      expect.objectContaining({
        type: "adjust",
        account_id: "a-broker",
        units: "0.5",
      }),
    ]),
  );
});

describe("east of UTC, just after midnight", () => {
  beforeEach(() => {
    env.TZ = "Asia/Tokyo";
    // 05:00 on 25 Oct in Tokyo; still 24 Oct in UTC.
    vi.setSystemTime(new Date("2026-10-24T20:00:00Z"));
  });
  afterEach(() => {
    env.TZ = "Europe/Lisbon";
  });

  test("an entry dated after the UTC day is confirmed in the dialog, not with a toast", async () => {
    const { calls, user } = open({ mode: "more", line: lineFixture() });
    const dialog = await dialogNamed("Buy GIX");
    expect(dialog.getByLabelText("Date")).toHaveValue("2026-10-25");
    await user.type(await dialog.findByLabelText("Units"), "2");
    await user.click(dialog.getByRole("button", { name: "Save" }));
    const first = await dialog.findByText("Saved: bought 2 GIX on 25 Oct.");
    await waitFor(() => expect(first).toHaveFocus());
    const panel = first.closest<HTMLElement>('[role="status"]')!;
    expect(panel.closest("[data-toasts]")).toBeNull();
    expect(panel).toHaveTextContent(
      "finpanel's days run on UTC, so it shows on this page from 09:00. Until then the page still shows what you held before: there's no need to record it again.",
    );
    // No toast, and the form has gone.
    expect(
      screen.queryAllByText("Saved: bought 2 GIX on 25 Oct."),
    ).toHaveLength(1);
    expect(dialog.queryByLabelText("Units")).not.toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Done" })).toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(calls.undone).toEqual([{ ids: ["e-new"], owner: null }]),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  test("Done closes the confirmation", async () => {
    const { calls, user } = open({ mode: "more", line: lineFixture() });
    const dialog = await dialogNamed("Buy GIX");
    await user.type(await dialog.findByLabelText("Units"), "2");
    await user.click(dialog.getByRole("button", { name: "Save" }));
    await user.click(await dialog.findByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(calls.undone).toEqual([]);
  });
});

test("deleting an entry offers Undo, which puts it back", async () => {
  let entries = [
    entryFixture({ id: "e-2" }),
    entryFixture({
      id: "e-1",
      day: "2026-08-02",
      units: "10.0000000000",
      price: null,
      fees: null,
      cash_amount: null,
      cash_currency: null,
      note: "Moved from another broker",
    }),
  ];
  let balance = "149.0000";
  const { calls, user } = open(
    { mode: "history", line: lineFixture() },
    {
      entries: () => entries,
      accounts: () => [
        accountFixture({
          balance: {
            ...accountFixture().balance!,
            amount: balance,
          },
        }),
      ],
      remove: (id) => {
        entries = entries.filter((e) => e.id !== id);
        balance = "350.0000";
        return deletedFixture(id);
      },
    },
  );
  const dialog = await dialogNamed("History of GIX");
  expect(dialog.getByText("Global Index Fund · Xetra")).toBeInTheDocument();
  const items = await dialog.findAllByRole("listitem");
  expect(items).toHaveLength(2);
  expect(items[0]).toHaveTextContent("Bought 2 at €100.00 · fees €1.00");
  expect(items[0]).toHaveTextContent("23 Oct 2026 · Broker One");
  expect(items[0]).toHaveTextContent("−€201.00");
  expect(items[1]).toHaveTextContent("Bought 10");
  expect(items[1]).toHaveTextContent(
    "2 Aug 2026 · Broker One · Moved from another broker",
  );
  expect(items[1]).toHaveTextContent("No cash moved");
  await user.click(
    within(items[0]!).getByRole("button", {
      name: "Delete: bought 2 on 23 Oct at Broker One",
    }),
  );
  await waitFor(() => expect(calls.deleted).toEqual(["e-2"]));
  expect(
    await screen.findByText(
      "Deleted: bought 2 GIX on 23 Oct. Cash at Broker One is back to €350.00.",
    ),
  ).toBeInTheDocument();
  await waitFor(() => expect(dialog.getAllByRole("listitem")).toHaveLength(1));
  // Focus moves to the next row's Delete.
  await waitFor(() =>
    expect(
      dialog.getByRole("button", {
        name: "Delete: bought 10 on 2 Aug at Broker One",
      }),
    ).toHaveFocus(),
  );
  await user.click(screen.getByRole("button", { name: "Undo" }));
  // The delete's own answer goes back whole.
  await waitFor(() => expect(calls.restored).toEqual([deletedFixture("e-2")]));
});

test("a delete the ledger refuses says why under its row", async () => {
  const { user } = open(
    { mode: "history", line: lineFixture() },
    {
      entries: [entryFixture()],
      remove: () =>
        problem(
          409,
          "conflict",
          "Later sales or edits took some of these units (you hold 1 there): delete those first, then this one",
        ),
    },
  );
  const dialog = await dialogNamed("History of GIX");
  const [item] = await dialog.findAllByRole("listitem");
  await user.click(within(item!).getByRole("button", { name: /^Delete:/ }));
  expect(
    await within(item!).findByText(
      "Later sales or edits took some of these units (you hold 1 there): delete those first, then this one",
    ),
  ).toBeInTheDocument();
  expect(dialog.getAllByRole("listitem")).toHaveLength(1);
});

test("a refusal goes once another delete has changed what it rested on", async () => {
  // A sold-out line: its buy can't go while the sale stands; deleting the sale first
  // leaves the buy deletable, and the old refusal would now be wrong.
  let entries = [
    entryFixture({ id: "e-sale", type: "sell", units: "-2.0000000000" }),
    entryFixture({ id: "e-buy", day: "2026-10-01" }),
  ];
  const { user } = open(
    { mode: "history", line: lineFixture() },
    {
      entries: () => entries,
      remove: (id) => {
        if (id === "e-buy")
          return problem(
            409,
            "conflict",
            "Later sales or edits took some of these units (you hold 0 there): delete those first, then this one",
          );
        entries = entries.filter((e) => e.id !== id);
        return deletedFixture(id);
      },
    },
  );
  const dialog = await dialogNamed("History of GIX");
  const items = await dialog.findAllByRole("listitem");
  await user.click(within(items[1]!).getByRole("button", { name: /^Delete:/ }));
  const refusal = await within(items[1]!).findByText(/Later sales or edits/);
  await user.click(within(items[0]!).getByRole("button", { name: /^Delete:/ }));
  await waitFor(() => expect(dialog.getAllByRole("listitem")).toHaveLength(1));
  expect(refusal).not.toBeInTheDocument();
  expect(dialog.queryByText(/Later sales or edits/)).not.toBeInTheDocument();
});

test("History lists sales and edits in words, and says when none is left", async () => {
  const { user } = open(
    { mode: "history", line: lineFixture() },
    {
      entries: [
        entryFixture({
          id: "e-3",
          type: "sell",
          units: "-3.0000000000",
          price: "101.0000000000",
          fees: null,
          cash_amount: "303.0000",
        }),
        entryFixture({
          id: "e-2",
          type: "adjust",
          units: "0.0100000000",
          price: null,
          fees: null,
          cash_amount: null,
          cash_currency: null,
        }),
      ],
      remove: (id) => deletedFixture(id),
    },
  );
  const dialog = await dialogNamed("History of GIX");
  const items = await dialog.findAllByRole("listitem");
  expect(items[0]).toHaveTextContent("Sold 3 at €101.00");
  expect(items[0]).toHaveTextContent("+€303.00");
  expect(items[1]).toHaveTextContent("Units edited +0.01");
  // The title's close and the footer's: no Save, no primary.
  expect(dialog.getAllByRole("button", { name: "Close" })).toHaveLength(2);
  expect(
    dialog.queryByRole("button", { name: "Save" }),
  ).not.toBeInTheDocument();
  void user;
});

test("Change market follows the picked listing for everything held", async () => {
  const abc = lineFixture({
    instrument: {
      id: "i-abc",
      kind: "stock",
      name: "Alpha Beta Corp",
      symbol: "ABC",
      exchange: "GER",
      exchange_name: "Xetra",
      currency: "EUR",
      isin: "US0000000001",
      coingecko_id: null,
      has_logo: false,
    },
    price: null,
    value: null,
  });
  const listing = listingFixture({
    kind: "stock",
    name: "Alpha Beta Corp",
    symbol: "ABCD",
    exchange: "NMS",
    exchange_name: "NASDAQ",
    currency: "USD",
    isin: "US0000000001",
    coingecko_id: null,
  });
  const { calls, user } = open(
    { mode: "relist", line: abc },
    { search: [listing] },
  );
  const dialog = await dialogNamed("Change market for ABC");
  expect(
    dialog.getByText(
      "finpanel will follow the market you pick for everything you hold of ABC, history included.",
    ),
  ).toBeInTheDocument();
  const search = dialog.getByRole("combobox", {
    name: "Which market do you want to follow?",
  });
  // Prefilled with the ISIN, so the other markets are one look away.
  expect(search).toHaveValue("US0000000001");
  await user.click(await dialog.findByRole("option"));
  expect(dialog.getByText("Alpha Beta Corp · ABCD")).toBeInTheDocument();
  await user.click(dialog.getByRole("button", { name: "Follow this market" }));
  await waitFor(() =>
    expect(calls.relist).toEqual([{ instrument_id: "i-abc", listing }]),
  );
  expect(
    await screen.findByText("ABC now follows ABCD on NASDAQ."),
  ).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("Change market on a coin held in a crypto wallet offers coins only", async () => {
  const unpriced = coinLine({ price: null, value: null });
  const { user } = open(
    { mode: "relist", line: unpriced },
    {
      accounts: [
        accountFixture({
          id: "a-wallet",
          display_name: "Hardware wallet",
          manual_kind: "crypto_wallet",
          balance: null,
        }),
      ],
      search: [
        listingFixture({ kind: "etf", symbol: "EXCE", name: "Example ETF" }),
        listingFixture({
          kind: "crypto",
          symbol: "EXC",
          name: "Example Coin",
          exchange: "CRYPTO",
          exchange_name: "CoinGecko",
          yahoo_symbol: null,
          coingecko_id: "example-coin-2",
        }),
      ],
    },
  );
  const dialog = await dialogNamed("Change market for EXC");
  await user.clear(dialog.getByRole("combobox"));
  await user.type(dialog.getByRole("combobox"), "example");
  const options = await dialog.findAllByRole("option");
  expect(options).toHaveLength(1);
  expect(options[0]).toHaveTextContent("Example Coin");
});

test("a market the server refuses to follow says why in the dialog", async () => {
  const { user } = open(
    {
      mode: "relist",
      line: lineFixture({ price: null, value: null }),
    },
    {
      search: [listingFixture({ symbol: "GIY" })],
      relist: () =>
        problem(
          409,
          "conflict",
          "That market already holds the same imported entries in this account: delete one of them first",
        ),
    },
  );
  const dialog = await dialogNamed("Change market for GIX");
  // No ISIN: the name instead.
  expect(dialog.getByRole("combobox")).toHaveValue("Global Index Fund");
  await user.click(await dialog.findByRole("option"));
  await user.click(dialog.getByRole("button", { name: "Follow this market" }));
  expect(
    await dialog.findByText(
      "That market already holds the same imported entries in this account: delete one of them first",
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole("dialog")).toBeInTheDocument();
});

describe("the server's refusals show in the form's own words", () => {
  const sold = { mode: "sold" as const, line: lineFixture() };
  const more = { mode: "more" as const, line: lineFixture() };
  const cases: [
    string,
    HoldingRequest,
    () => Response,
    string | null,
    string,
  ][] = [
    [
      "a sale beyond what the account holds",
      sold,
      () => problem(409, "conflict", "You hold 3 there"),
      "Units",
      "You hold 3 at Broker One: enter 3 or fewer.",
    ],
    [
      "a day still to come",
      more,
      () =>
        problem(
          422,
          "unprocessable",
          "The date is in the future: pick today or an earlier day",
        ),
      "Date",
      "That's a day still to come: pick today or an earlier day.",
    ],
    [
      "fees without a price",
      more,
      () =>
        HttpResponse.json(
          {
            type: "https://finpanel.dev/problems/validation-error",
            title: "Invalid request",
            status: 422,
            detail:
              "request: Fees go with a price: enter the price too, or leave fees empty",
            errors: [
              {
                field: "request",
                message:
                  "Fees go with a price: enter the price too, or leave fees empty",
              },
            ],
          },
          { status: 422 },
        ),
      "Fees in EUR (optional)",
      "Fees go with a price: enter the price per unit too, or leave fees empty.",
    ],
    [
      "an archived account",
      more,
      () =>
        problem(
          409,
          "conflict",
          "The account is archived: restore it to record entries",
        ),
      null,
      "The account is archived: restore it to record entries",
    ],
    [
      "a Kraken account",
      more,
      () => problem(409, "conflict", "Kraken's units come from Kraken"),
      null,
      "Kraken's units come from Kraken",
    ],
  ];

  test.each(cases)("%s", async (_, request, refusal, field, message) => {
    const { user } = open(request, { record: refusal });
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(await dialog.findByLabelText("Units"), "2");
    await user.click(dialog.getByRole("button", { name: "Save" }));
    const shown = await dialog.findByText(message);
    if (field) {
      const input = dialog.getByLabelText(field);
      expect(input).toHaveAttribute("aria-invalid", "true");
      expect(input).toHaveAccessibleDescription(message);
    } else {
      expect(shown.closest('[role="alert"]')).not.toBeNull();
    }
    // The dialog stays open with what was typed.
    expect(dialog.getByLabelText("Units")).toHaveValue("2");
  });

  test("taking off more than an account holds", async () => {
    const { user } = open(
      { mode: "edit", line: coinLine() },
      {
        accounts: [wallet, coinExchange],
        record: () => problem(409, "conflict", "You hold 0.5 there"),
      },
    );
    const dialog = await editUnitsNamed("Edit units of EXC");
    await user.click(await dialog.findByRole("button", { name: "Take off" }));
    await user.type(dialog.getByLabelText("Units to take off"), "0.9");
    await user.click(dialog.getByRole("button", { name: "Save" }));
    expect(
      await dialog.findByText(
        "You hold 0.5 at Hardware wallet: take off at most that.",
      ),
    ).toBeInTheDocument();
  });
});

test("Hide amounts blurs the units and money in the subtitle and the summary", async () => {
  localStorage.setItem("finpanel.hideAmounts", "true");
  const { user } = open(
    { mode: "more", line: lineFixture() },
    {
      preview: () => ({
        units_after: "14",
        cash: {
          account_id: "a-broker",
          currency: "EUR",
          before: "350.00",
          after: "149.00",
        },
        converted: false,
      }),
    },
  );
  const dialog = await dialogNamed("Buy GIX");
  await user.type(await dialog.findByLabelText("Units"), "2");
  await user.type(
    dialog.getByLabelText("Price per unit in EUR (optional)"),
    "100",
  );
  const save = dialog.getByRole("button", { name: "Save" });
  await waitFor(() =>
    expect(summaryOf(save)).toHaveTextContent(/comes off the cash/),
  );
  for (const figure of ["14", "€201.00", "€350.00", "€149.00"]) {
    const node = within(summaryOf(save)).getByText(figure);
    expect(node.closest('[aria-hidden="true"]')).not.toBeNull();
  }
});

// The browser pass (QA): what jsdom can hold to.

const twoPlaces = [
  entryFixture({
    id: "e-2",
    instrument_id: "i-coin",
    account_id: "a-exchange",
    account_name: "Coin exchange",
  }),
  entryFixture({
    id: "e-1",
    instrument_id: "i-coin",
    account_id: "a-wallet",
    account_name: "Hardware wallet",
    day: "2026-08-02",
  }),
];

test("Sold from asks for the account the sale came from, in its own words", async () => {
  open(
    { mode: "sold", line: coinLine() },
    { accounts: [wallet, coinExchange], entries: twoPlaces },
  );
  const dialog = await dialogNamed("Sell EXC");
  expect(
    await dialog.findByText(
      "You hold it in 2 accounts: pick the one this sale came from.",
    ),
  ).toBeInTheDocument();
  expect(dialog.queryByText(/this buy went into/)).not.toBeInTheDocument();
});

test("a holding in two accounts opens once its newest entry is known, on that entry's account", async () => {
  let release = () => {};
  const arrived = new Promise<void>((r) => (release = r));
  const { user } = open(
    { mode: "more", line: coinLine() },
    {
      accounts: [wallet, coinExchange],
      entries: async () => {
        await arrived;
        return twoPlaces;
      },
    },
  );
  // The dialog loads, with nothing to type into yet: no default that could change under the
  // person.
  const loading = await dialogNamed("Buy EXC");
  expect(
    screen.getByRole("dialog").querySelector('[aria-busy="true"]'),
  ).not.toBeNull();
  expect(loading.queryByLabelText("Units")).not.toBeInTheDocument();
  release();
  const dialog = within(
    await waitFor(() => {
      const d = screen.getByRole("dialog", { name: "Buy EXC" });
      expect(within(d).getByLabelText("Units")).toBeInTheDocument();
      return d;
    }),
  );
  const where = await dialog.findByLabelText("Bought at");
  expect(where).toHaveValue("a-exchange");
  await user.type(dialog.getByLabelText("Units"), "1");
  expect(where).toHaveValue("a-exchange");
});

test("Trade keeps the account shown once typing starts, whatever arrives later", async () => {
  let release = () => {};
  const arrived = new Promise<void>((r) => (release = r));
  const held = coinLine({
    instrument: { ...lineFixture().instrument },
  });
  const { user } = open(
    { mode: "trade" },
    {
      accounts: [wallet, coinExchange],
      overview: overviewFixture({
        groups: [{ kind: "etf", value: "1200.00", lines: [held] }],
      }),
      search: [listingFixture()],
      entries: async () => {
        await arrived;
        return twoPlaces.map((e) => ({ ...e, instrument_id: "i-gix" }));
      },
    },
  );
  const dialog = await dialogNamed("Trade");
  await user.type(
    await dialog.findByRole("combobox", { name: "What did you buy?" }),
    "glo",
  );
  await user.click(await dialog.findByRole("option"));
  const where = await dialog.findByLabelText("Bought at");
  expect(where).toHaveValue("a-wallet");
  await user.type(dialog.getByLabelText("Units"), "1");
  // The newest entry was at the exchange: too late, the person is already typing.
  release();
  await new Promise((r) => setTimeout(r, 50));
  expect(where).toHaveValue("a-wallet");
});

test("Change, then another listing, starts from that listing's own default account", async () => {
  const held = coinLine({ instrument: { ...lineFixture().instrument } });
  // The held listing's newest entry went to the wallet.
  const newestAtWallet = [twoPlaces[1]!, twoPlaces[0]!].map((e, i) => ({
    ...e,
    instrument_id: "i-gix",
    day: i === 0 ? "2026-10-20" : "2026-08-02",
  }));
  const { user } = open(
    { mode: "trade" },
    {
      accounts: [wallet, coinExchange],
      overview: overviewFixture({
        groups: [{ kind: "etf", value: "1200.00", lines: [held] }],
      }),
      search: [
        listingFixture(),
        listingFixture({
          symbol: "NEW",
          name: "New Fund",
          yahoo_symbol: "NEW.DE",
        }),
      ],
      entries: newestAtWallet,
    },
  );
  const dialog = await dialogNamed("Trade");
  await user.type(
    await dialog.findByRole("combobox", { name: "What did you buy?" }),
    "fund",
  );
  await user.click(
    await dialog.findByRole("option", { name: /Global Index Fund/ }),
  );
  await waitFor(() =>
    expect(dialog.getByLabelText("Bought at")).toHaveValue("a-wallet"),
  );
  // Typing keeps it there for this listing.
  await user.type(dialog.getByLabelText("Units"), "1");
  // Another listing starts from its own default: by-hand cash at an exchange first.
  await user.click(dialog.getByRole("button", { name: "Change" }));
  await user.click(await dialog.findByRole("option", { name: /New Fund/ }));
  expect(await dialog.findByLabelText("Bought at")).toHaveValue("a-exchange");
});

test("with one account it names it, and says how to record elsewhere rather than 'Not in the list'", async () => {
  const { user } = open(
    { mode: "trade" },
    { search: [listingFixture({ symbol: "NEW", name: "New Fund" })] },
  );
  const dialog = await dialogNamed("Trade");
  await user.type(
    await dialog.findByRole("combobox", { name: "What did you buy?" }),
    "new",
  );
  await user.click(await dialog.findByRole("option"));
  expect(
    await dialog.findByText(/To record it in another account/),
  ).toHaveTextContent(
    "To record it in another account, add it on Admin → Accounts first.",
  );
  expect(dialog.queryByText(/Not in the list/)).not.toBeInTheDocument();
});

test("accounts that fail to load say why, never 'no account yet'", async () => {
  for (const request of [
    { mode: "trade" } as const,
    { mode: "edit", line: lineFixture() } as const,
  ]) {
    serve();
    server.use(
      http.get("/api/v1/accounts", () =>
        problem(503, "unavailable", "finpanel isn't answering"),
      ),
    );
    const { unmount } = render(<Host request={request} />, {
      wrapper: TestProviders,
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toBeInTheDocument();
    expect(
      screen.queryByText(/There's no account to record it in yet/),
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("dialog")).getAllByRole("button", {
        name: "Close",
      }).length,
    ).toBeGreaterThan(0);
    unmount();
  }
});

test("two coins with one ticker: only the one held, by its CoinGecko id, reads 'You hold'", async () => {
  const coin = (id: string, name: string) =>
    listingFixture({
      kind: "crypto",
      name,
      symbol: "EXC",
      exchange: "CoinGecko",
      exchange_name: "Crypto",
      yahoo_symbol: null,
      coingecko_id: id,
    });
  const { user } = open(
    { mode: "trade" },
    {
      accounts: [wallet],
      overview: overviewFixture({
        groups: [{ kind: "crypto", value: "500.00", lines: [coinLine()] }],
      }),
      search: [
        coin("other-coin", "Other Coin"),
        coin("example-coin", "Example Coin"),
      ],
    },
  );
  const dialog = await dialogNamed("Trade");
  await user.type(
    await dialog.findByRole("combobox", { name: "What did you buy?" }),
    "exc",
  );
  const options = await dialog.findAllByRole("option");
  expect(options).toHaveLength(2);
  // The held coin comes first and says so; the other, with the same ticker, doesn't.
  expect(options[0]).toHaveTextContent("Example Coin · EXC");
  expect(options[0]).toHaveTextContent("Crypto · EUR · You hold 1.204");
  expect(options[1]).toHaveTextContent("Other Coin · EXC");
  expect(options[1]).not.toHaveTextContent("You hold");
  // Picking the other is a new holding, not a Buy of the held one.
  await user.click(options[1]!);
  await dialog.findByLabelText("Units");
  expect(dialog.queryByText(/You hold/)).not.toBeInTheDocument();
});

test("a refusal no field can point at, like rates not loaded yet, is said before Save and on Save", async () => {
  const message = "Exchange rates aren't loaded yet: try again in a minute";
  const { user } = open(
    { mode: "more", line: lineFixture() },
    {
      preview: () => problem(409, "conflict", message),
      record: () => problem(409, "conflict", message),
    },
  );
  const dialog = await dialogNamed("Buy GIX");
  await user.type(dialog.getByLabelText("Units"), "2");
  await user.type(dialog.getByLabelText(/Price per unit/), "50");
  const save = dialog.getByRole("button", { name: "Save" });
  await waitFor(() => expect(summaryOf(save)).toHaveTextContent(message));
  await user.click(save);
  expect(await dialog.findByRole("alert")).toHaveTextContent(message);
});

test("a dry-run that fails some other way says the cash effect is unknown, and Save still checks it", async () => {
  const { user } = open(
    { mode: "more", line: lineFixture() },
    { preview: () => problem(500, "internal", "Internal error") },
  );
  const dialog = await dialogNamed("Buy GIX");
  await user.type(dialog.getByLabelText("Units"), "2");
  const save = dialog.getByRole("button", { name: "Save" });
  // Without a price nothing moves the cash: there is no cash effect to miss.
  await waitFor(() =>
    expect(summaryOf(save)).toHaveTextContent("You'll hold 14 GIX"),
  );
  expect(summaryOf(save)).not.toHaveTextContent(/cash effect/);
  await user.type(dialog.getByLabelText(/Price per unit/), "50");
  const note = await within(summaryOf(save)).findByText(
    "Couldn't work out the cash effect. Save still checks it.",
  );
  expect(note).toHaveClass("text-text-muted");
  expect(summaryOf(save)).toHaveTextContent("You'll hold 14 GIX");
});

test("the summary sits in the footer with Save, so it never scrolls under it", async () => {
  const { user } = open({ mode: "more", line: lineFixture() });
  const dialog = await dialogNamed("Buy GIX");
  const save = dialog.getByRole("button", { name: "Save" });
  await user.type(dialog.getByLabelText("Units"), "2");
  await waitFor(() =>
    expect(summaryOf(save)).toHaveTextContent("You'll hold 14 GIX"),
  );
  // The same Save as before the summary came: it never remounts under the pointer.
  expect(save).toBeInTheDocument();
  const footer = save.closest(".sticky")!;
  expect(footer).toContainElement(summaryOf(save));
});

test("Edit units: leaving the total it opens with says nothing, and the first press on Add switches", async () => {
  const { user } = open(
    { mode: "edit", line: coinLine() },
    { accounts: [wallet, coinExchange] },
  );
  const dialog = await editUnitsNamed("Edit units of EXC");
  const total = dialog.getByLabelText("Units you hold now");
  await waitFor(() => expect(total).toHaveFocus());
  await user.tab();
  expect(
    dialog.queryByText("That's what you hold already: enter the new figure."),
  ).not.toBeInTheDocument();
  const how = dialog.getByRole("group", { name: "How" });
  await user.click(total);
  await user.click(within(how).getByRole("button", { name: "Add" }));
  expect(within(how).getByRole("button", { name: "Add" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(dialog.getByLabelText("Units to add")).toBeInTheDocument();
  // Typed, then left: that is an attempt, and it is checked.
  await user.click(within(how).getByRole("button", { name: "Set total to" }));
  const again = dialog.getByLabelText("Units you hold now");
  await user.clear(again);
  await user.type(again, "0.9936");
  await user.tab();
  expect(
    dialog.getByText("That's what you hold already: enter the new figure."),
  ).toBeInTheDocument();
});

test("md dialogs are held at the top of the window, so they grow downward", async () => {
  open({ mode: "more", line: lineFixture() });
  await dialogNamed("Buy GIX");
  expect(screen.getByRole("dialog")).toHaveClass("mt-[8vh]", "mb-auto");
});

// Trade's Buy | Sell (UX review feedback-1 §7).

test("Trade opens on Buy, with a Buy | Sell switch above the search", async () => {
  open({ mode: "trade" });
  const dialog = await dialogNamed("Trade");
  // Once the overview says what is held.
  const sides = within(await dialog.findByRole("group", { name: "Trade" }));
  expect(
    sides
      .getAllByRole("button")
      .map((b) => [b.textContent, b.getAttribute("aria-pressed")]),
  ).toEqual([
    ["Buy", "true"],
    ["Sell", "false"],
  ]);
  // Focus still starts in the search.
  await waitFor(() =>
    expect(
      dialog.getByRole("combobox", { name: "What did you buy?" }),
    ).toHaveFocus(),
  );
});

test("Trade → Sell picks from what is held, largest first, then records a sale", async () => {
  const { calls, user } = open(
    { mode: "trade" },
    {
      preview: (body) => ({
        units_after: addUnits("12", `-${String(body.units)}`),
        cash: null,
        converted: false,
      }),
    },
  );
  const dialog = await dialogNamed("Trade");
  await user.click(await dialog.findByRole("button", { name: "Sell" }));
  const picker = dialog.getByRole("combobox", { name: "What did you sell?" });
  await waitFor(() => expect(picker).toHaveFocus());
  // No search goes out: the held lines are filtered here.
  const options = dialog.getAllByRole("option");
  expect(options.map((o) => o.textContent)).toEqual([
    "GGlobal Index Fund · GIXYou hold 12",
    "EExample Coin · EXCYou hold 1.204",
  ]);
  await user.type(picker, "coin");
  expect(dialog.getAllByRole("option")).toHaveLength(1);
  await user.clear(picker);
  await user.click(dialog.getAllByRole("option")[0]!);
  expect(calls.searches).toEqual([]);

  // The pick takes the list's place, then Sell's fields.
  expect(dialog.queryByRole("listbox")).not.toBeInTheDocument();
  expect(dialog.getByRole("button", { name: "Change" })).toBeInTheDocument();
  const units = dialog.getByLabelText("Units");
  await waitFor(() => expect(units).toHaveFocus());
  expect(dialog.getByText("You hold 12 at Broker One.")).toBeInTheDocument();
  await user.type(units, "5");
  await user.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(calls.record).toEqual([
      {
        type: "sell",
        instrument_id: "i-gix",
        account_id: "a-broker",
        day: "2026-10-24",
        units: "5",
      },
    ]),
  );
  expect(
    await screen.findByText("Saved: sold 5 GIX on 24 Oct."),
  ).toBeInTheDocument();
});

test("switching sides keeps the figures typed, drops the pick and goes back to the search", async () => {
  const { calls, user } = open(
    { mode: "trade" },
    { search: [listingFixture({ name: "Other Fund", symbol: "OTF" })] },
  );
  const dialog = await dialogNamed("Trade");
  await user.type(
    dialog.getByRole("combobox", { name: "What did you buy?" }),
    "oth",
  );
  await user.click((await dialog.findAllByRole("option"))[0]!);
  const units = dialog.getByLabelText("Units");
  await user.type(units, "3");

  await user.click(dialog.getByRole("button", { name: "Sell" }));
  const picker = dialog.getByRole("combobox", { name: "What did you sell?" });
  await waitFor(() => expect(picker).toHaveFocus());
  expect(dialog.queryByLabelText("Units")).not.toBeInTheDocument();
  // Save before a pick says what to do.
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(
    dialog.getByText("Pick what you sold from the list."),
  ).toBeInTheDocument();
  await user.click(dialog.getAllByRole("option")[0]!);
  expect(dialog.getByLabelText("Units")).toHaveValue("3");

  await user.click(dialog.getByRole("button", { name: "Buy" }));
  await waitFor(() =>
    expect(
      dialog.getByRole("combobox", { name: "What did you buy?" }),
    ).toHaveFocus(),
  );
  expect(calls.record).toEqual([]);
});

test("with nothing to sell, Trade has no switch: a Sell that leads nowhere never shows", async () => {
  open(
    { mode: "trade" },
    { overview: overviewFixture({ groups: [], split: [], accounts: [] }) },
  );
  const dialog = await dialogNamed("Trade");
  await dialog.findByRole("combobox", { name: "What did you buy?" });
  expect(
    dialog.queryByRole("group", { name: "Trade" }),
  ).not.toBeInTheDocument();
  expect(
    dialog.queryByRole("button", { name: "Sell" }),
  ).not.toBeInTheDocument();
});

test("a row's Buy and Sell come with their side chosen: no switch", async () => {
  open({ mode: "sold", line: lineFixture() });
  const dialog = await dialogNamed("Sell GIX");
  await dialog.findByLabelText("Units");
  expect(
    dialog.queryByRole("group", { name: /Trade|Sell GIX/ }),
  ).not.toBeInTheDocument();
  expect(dialog.queryByRole("button", { name: "Buy" })).not.toBeInTheDocument();
});

// ── Children (phase 2): the household's split buy, and a child's own page ──────────────────

const MIRA = { id: "c-1", name: "Mira", holdings: 0, accounts: 0 };
const MARIA = { id: "c-2", name: "Maria", holdings: 0, accounts: 0 };

/** Children's savings on, with these children (or off). */
function childrenOn(children = [MIRA], enabled = true) {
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
          value: enabled
            ? ["home", "expenses", "plan", "investments", "children"]
            : ["home", "expenses", "plan", "investments"],
        },
      ]),
    ),
    http.get("/api/v1/household/children", () =>
      HttpResponse.json({ enabled, children }),
    ),
  );
}

describe("For <name> on a household buy", () => {
  test("Record a buy offers 'For Mira' only while a child exists", async () => {
    childrenOn([]);
    const first = open({ mode: "more", line: lineFixture() });
    const empty = await dialogNamed("Buy GIX");
    await empty.findByLabelText("Units");
    // Nothing to split with: no field.
    await waitFor(() =>
      expect(empty.queryByLabelText("For Mira")).not.toBeInTheDocument(),
    );
    await first.user.click(empty.getByRole("button", { name: "Cancel" }));

    childrenOn([MIRA]);
    open({ mode: "more", line: lineFixture() });
    const dialog = await dialogNamed("Buy GIX");
    const field = await dialog.findByLabelText("For Mira");
    expect(field).toHaveAccessibleDescription(
      "Of the units above. The rest is yours.",
    );
  });

  test("never on a sale, and not while the switch is off", async () => {
    childrenOn([MIRA]);
    const sale = open({ mode: "sold", line: lineFixture() });
    const dialog = await dialogNamed("Sell GIX");
    await dialog.findByLabelText("Units");
    await new Promise((r) => setTimeout(r, 50));
    expect(dialog.queryByLabelText("For Mira")).not.toBeInTheDocument();
    await sale.user.click(dialog.getByRole("button", { name: "Cancel" }));

    childrenOn([MIRA], false);
    open({ mode: "more", line: lineFixture() });
    const off = await dialogNamed("Buy GIX");
    await off.findByLabelText("Units");
    await new Promise((r) => setTimeout(r, 50));
    expect(off.queryByLabelText("For Mira")).not.toBeInTheDocument();
  });

  test("a split buy: the summary, the body, the toast, and an Undo of every entry", async () => {
    childrenOn([MIRA, MARIA]);
    const { calls, user } = open(
      { mode: "more", line: lineFixture() },
      {
        record: (body) => ({
          entries: [
            entryFixture({ id: "e-house", units: "2.0000000000" }),
            entryFixture({
              id: "e-mira",
              units: "6.0000000000",
              owner_child_id: "c-1",
            }),
          ],
          cash: null,
          ...(body ? {} : {}),
        }),
        preview: () => ({
          units_after: "14.0000000000",
          cash: null,
          converted: false,
        }),
      },
    );
    const dialog = await dialogNamed("Buy GIX");
    await user.type(await dialog.findByLabelText("Units"), "8");
    await user.type(await dialog.findByLabelText("For Mira"), "6");
    const save = dialog.getByRole("button", { name: "Save" });
    // 12 held + the 2 left for the household; Mira's 6 said on their own.
    await waitFor(() =>
      expect(summaryOf(save)).toHaveTextContent(
        /^You'll hold 14 GIX · 6 for Mira$/,
      ),
    );
    await waitFor(() =>
      expect(calls.preview.at(-1)).toMatchObject({
        units: "8",
        children: [{ child_id: "c-1", units: "6" }],
      }),
    );
    await user.click(save);
    await waitFor(() =>
      expect(calls.record).toEqual([
        {
          type: "buy",
          instrument_id: "i-gix",
          account_id: "a-broker",
          day: "2026-10-24",
          units: "8",
          children: [{ child_id: "c-1", units: "6" }],
        },
      ]),
    );
    expect(
      await screen.findByText("Saved: bought 8 GIX on 24 Oct · 6 for Mira."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(calls.undone).toEqual([
        { ids: ["e-house", "e-mira"], owner: null },
      ]),
    );
  });

  test("all to the children: no household part in the summary", async () => {
    childrenOn([MIRA, MARIA]);
    const { user } = open({ mode: "more", line: lineFixture() });
    const dialog = await dialogNamed("Buy GIX");
    await user.type(await dialog.findByLabelText("Units"), "8");
    await user.type(await dialog.findByLabelText("For Mira"), "6");
    await user.type(await dialog.findByLabelText("For Maria"), "2");
    const save = dialog.getByRole("button", { name: "Save" });
    await waitFor(() =>
      expect(summaryOf(save)).toHaveTextContent(/^6 for Mira · 2 for Maria$/),
    );
  });

  test("checked on leaving a field: one child above the buy, then together, then a new Units", async () => {
    childrenOn([MIRA, MARIA]);
    const { calls, user } = open({ mode: "more", line: lineFixture() });
    const dialog = await dialogNamed("Buy GIX");
    const units = await dialog.findByLabelText("Units");
    await user.type(units, "8");
    const mira = await dialog.findByLabelText("For Mira");
    await user.type(mira, "9");
    // Typing says nothing yet.
    expect(
      dialog.queryByText(/More than the 8 bought/),
    ).not.toBeInTheDocument();
    await user.tab();
    expect(
      await dialog.findByText("More than the 8 bought: enter 8 or fewer."),
    ).toBeInTheDocument();
    await user.clear(mira);
    expect(
      dialog.queryByText(/More than the 8 bought/),
    ).not.toBeInTheDocument();
    await user.type(mira, "6");
    const maria = dialog.getByLabelText("For Maria");
    await user.type(maria, "3");
    await user.tab();
    expect(
      await dialog.findByText("Together that's more than the 8 bought."),
    ).toBeInTheDocument();
    expect(maria).toHaveAttribute("aria-invalid", "true");
    // A bigger buy: leaving Units checks the children again.
    await user.clear(units);
    await user.type(units, "10");
    await user.tab();
    await waitFor(() =>
      expect(
        dialog.queryByText("Together that's more than the 8 bought."),
      ).not.toBeInTheDocument(),
    );
    // Lowering the other child's figure clears the "together" error it caused.
    await user.clear(units);
    await user.type(units, "8");
    await user.tab();
    // Units checks the children again: both now go over together.
    expect(
      await dialog.findAllByText("Together that's more than the 8 bought."),
    ).toHaveLength(2);
    await user.clear(mira);
    await user.type(mira, "2");
    await user.tab();
    await waitFor(() =>
      expect(
        dialog.queryByText("Together that's more than the 8 bought."),
      ).not.toBeInTheDocument(),
    );
    // Save checks everything again: a figure that doesn't read keeps it from going.
    await user.clear(maria);
    await user.type(maria, "x");
    await user.click(dialog.getByRole("button", { name: "Save" }));
    expect(
      await dialog.findByText("Enter units like 2 or 0.5, or leave it empty."),
    ).toBeInTheDocument();
    expect(maria).toHaveFocus();
    expect(calls.record).toEqual([]);
  });

  test("Trade's Sell hides the fields and keeps what was typed for Buy", async () => {
    childrenOn([MIRA]);
    const { user } = open(
      { mode: "trade" },
      { search: [listingFixture({ symbol: "NEWX", name: "New Example" })] },
    );
    const dialog = await dialogNamed("Trade");
    await user.type(
      await dialog.findByRole("combobox", { name: "What did you buy?" }),
      "newx",
    );
    await user.click(
      await dialog.findByRole("option", { name: /New Example/ }),
    );
    await user.type(await dialog.findByLabelText("Units"), "4");
    await user.type(await dialog.findByLabelText("For Mira"), "1");
    await user.click(dialog.getByRole("button", { name: "Sell" }));
    expect(dialog.queryByLabelText("For Mira")).not.toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Buy" }));
    await user.type(
      await dialog.findByRole("combobox", { name: "What did you buy?" }),
      "newx",
    );
    await user.click(
      await dialog.findByRole("option", { name: /New Example/ }),
    );
    expect(await dialog.findByLabelText("For Mira")).toHaveValue("1");
  });
});

describe("on a child's page", () => {
  const owner = { id: "c-1", name: "Mira" };

  test("a buy from a child's page belongs to that child", async () => {
    childrenOn([MIRA]);
    const { calls, user } = open(
      { mode: "more", line: lineFixture() },
      {
        owner,
        preview: () => ({
          units_after: "14.0000000000",
          cash: null,
          converted: false,
        }),
      },
    );
    const dialog = await dialogNamed("Buy GIX · Mira");
    await user.type(await dialog.findByLabelText("Units"), "2");
    // The whole buy is Mira's: nothing to split.
    expect(dialog.queryByLabelText("For Mira")).not.toBeInTheDocument();
    const save = dialog.getByRole("button", { name: "Save" });
    await waitFor(() =>
      expect(summaryOf(save)).toHaveTextContent(
        "Mira will hold 14 GIX · at Broker One",
      ),
    );
    await user.click(save);
    await waitFor(() =>
      expect(calls.record).toEqual([
        {
          type: "buy",
          instrument_id: "i-gix",
          account_id: "a-broker",
          day: "2026-10-24",
          units: "2",
          owner_child_id: "c-1",
        },
      ]),
    );
    expect(calls.owners).toContain("overview:c-1");
    expect(calls.owners).not.toContain("overview:household");
    expect(
      await screen.findByText("Saved: bought 2 GIX for Mira on 24 Oct."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(calls.undone).toEqual([{ ids: ["e-new"], owner: "c-1" }]),
    );
  });

  test("a sale says what the child holds, and refuses more", async () => {
    const { calls, user } = open(
      { mode: "sold", line: lineFixture() },
      { owner },
    );
    const dialog = await dialogNamed("Sell GIX · Mira");
    const units = await dialog.findByLabelText("Units");
    expect(units).toHaveAccessibleDescription("Mira holds 12 at Broker One.");
    await user.type(units, "13");
    await user.tab();
    expect(
      await dialog.findByText(
        "Mira holds 12 at Broker One: enter 12 or fewer.",
      ),
    ).toBeInTheDocument();
    await user.clear(units);
    await user.type(units, "2");
    await user.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.record[0]).toMatchObject({
        type: "sell",
        owner_child_id: "c-1",
      }),
    );
    expect(
      await screen.findByText("Saved: sold 2 of Mira's GIX on 24 Oct."),
    ).toBeInTheDocument();
  });

  test("Bought at groups the child's accounts, then the household's; another child's never", async () => {
    const theirs = accountFixture({
      id: "a-junior",
      display_name: "Junior savings",
      owner_child_id: "c-1",
    });
    const marias = accountFixture({
      id: "a-maria",
      display_name: "Maria's broker",
      owner_child_id: "c-2",
    });
    const { user } = open(
      { mode: "trade" },
      {
        owner,
        accounts: [accountFixture(), theirs, marias],
        search: [listingFixture({ symbol: "NEWX", name: "New Example" })],
      },
    );
    const dialog = await dialogNamed("Trade · Mira");
    await user.type(
      await dialog.findByRole("combobox", { name: "What did you buy?" }),
      "newx",
    );
    await user.click(
      await dialog.findByRole("option", { name: /New Example/ }),
    );
    const where = await dialog.findByLabelText("Bought at");
    const groups = within(where).getAllByRole("group");
    expect(groups.map((g) => g.getAttribute("label"))).toEqual([
      "Mira",
      "Household",
    ]);
    expect(within(groups[0]!).getByRole("option")).toHaveTextContent(
      "Junior savings · EUR",
    );
    expect(within(groups[1]!).getByRole("option")).toHaveTextContent(
      "Broker One · EUR",
    );
    expect(
      within(where).queryByRole("option", { name: /Maria's broker/ }),
    ).not.toBeInTheDocument();
  });

  test("History lists, deletes and restores the child's entries only", async () => {
    const { calls, user } = open(
      { mode: "history", line: lineFixture() },
      { owner, entries: [entryFixture({ id: "e-2" })] },
    );
    const dialog = await dialogNamed("History of GIX · Mira");
    await user.click(
      await dialog.findByRole("button", { name: /^Delete: bought 2/ }),
    );
    await waitFor(() => expect(calls.owners).toContain("delete:c-1"));
    expect(calls.owners[0]).toBe("entries:c-1");
    // The toast's Undo puts it back from the same view.
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls.owners).toContain("restore:c-1"));
    expect(calls.owners).not.toContain("restore:household");
  });

  test('the dialogs say whose units these are: the child\'s, never "You"', async () => {
    const sale = open({ mode: "sold", line: lineFixture() }, { owner });
    const dialog = await dialogNamed("Sell GIX · Mira");
    expect(dialog.getByText(/Global Index Fund · Xetra/)).toHaveTextContent(
      "Global Index Fund · Xetra · Mira holds 12 · today €100.00",
    );
    expect(dialog.queryByText(/You hold/)).not.toBeInTheDocument();
    await sale.user.click(dialog.getByRole("button", { name: "Cancel" }));

    const { user } = open({ mode: "edit", line: lineFixture() }, { owner });
    const edit = await editUnitsNamed("Edit units of GIX · Mira");
    expect(edit.getByText(/Global Index Fund/)).toHaveTextContent(
      "Global Index Fund · Mira holds 12",
    );
    await user.click(edit.getByRole("button", { name: "Take off" }));
    const units = edit.getByLabelText("Units to take off");
    await user.type(units, "13");
    await user.tab();
    expect(
      await edit.findByText(
        "Mira holds 12 at Broker One: take off at most that.",
      ),
    ).toBeInTheDocument();
    expect(edit.queryByText(/You hold/)).not.toBeInTheDocument();
  });
});

test("History marks Kraken's entries as from Kraken, with a lock where Delete would be", async () => {
  const kraken = accountFixture({
    id: "a-kraken",
    kind: "exchange",
    display_name: "Kraken",
    manual_kind: null,
  });
  open(
    { mode: "history", line: lineFixture() },
    {
      accounts: [accountFixture(), kraken],
      entries: [
        entryFixture(),
        entryFixture({
          id: "e-k",
          account_id: "a-kraken",
          account_name: "Kraken",
          type: "opening",
          units: "3.0000000000",
          price: null,
          fees: null,
          cash_amount: null,
          cash_currency: null,
          source: "kraken",
        }),
      ],
    },
  );
  const dialog = await dialogNamed("History of GIX");
  const items = await dialog.findAllByRole("listitem");
  expect(items[1]).toHaveTextContent("Kraken · From Kraken");
  expect(
    within(items[1]!).getByRole("img", { name: "Changes only at Kraken" }),
  ).toBeInTheDocument();
  expect(within(items[1]!).queryByRole("button")).not.toBeInTheDocument();
  // The entry made by hand keeps its Delete.
  expect(within(items[0]!).getByRole("button")).toBeInTheDocument();
});

// ── Edit units shared with children: one figure per owner on the household's page ─────────

const LEO = { id: "c-3", name: "Leo", holdings: 0, accounts: 0 };

type OwnersAnswer = {
  household: string;
  children: { child_id: string; units: string }[];
};

/** `GET …/owners`: what each owner holds in the account asked about. Records the accounts. */
function owners(
  answer: (
    accountId: string,
  ) => OwnersAnswer | Response | Promise<Response> = () => ({
    household: "12.0000000000",
    children: [
      { child_id: "c-1", units: "0.0000000000" },
      { child_id: "c-3", units: "1.0000000000" },
    ],
  }),
) {
  const asked: string[] = [];
  server.use(
    http.get(
      "/api/v1/investments/instruments/:id/owners",
      async ({ request }) => {
        const id = new URL(request.url).searchParams.get("account_id") ?? "";
        asked.push(id);
        const out = await answer(id);
        return out instanceof Response
          ? out
          : HttpResponse.json({ account_id: id, ...out });
      },
    ),
  );
  return asked;
}

/** The page's part, with a way to open the dialog again in the same session (cache). */
function Reopenable({ request }: { request: Opened }) {
  const [open, setOpen] = useState(true);
  return open ? (
    <Shown request={request} onClose={() => setOpen(false)} />
  ) : (
    <button type="button" onClick={() => setOpen(true)}>
      Open again
    </button>
  );
}

/** The two entries a move writes, as the save answers them. */
const moved = () => ({
  entries: [
    entryFixture({ id: "e-you", type: "adjust", units: "-2.0000000000" }),
    entryFixture({
      id: "e-mira",
      type: "adjust",
      units: "2.0000000000",
      owner_child_id: "c-1",
    }),
  ],
  cash: null,
});

describe("Edit units with children, on the household's page", () => {
  test("children's savings off, or no child: today's form, and nobody is asked who holds what", async () => {
    childrenOn([MIRA], false);
    const asked = owners();
    const off = open({ mode: "edit", line: lineFixture() });
    const dialog = await editUnitsNamed("Edit units of GIX");
    expect(await dialog.findByLabelText("Units you hold now")).toHaveValue(
      "12",
    );
    await off.user.click(dialog.getByRole("button", { name: "Cancel" }));

    childrenOn([]);
    open({ mode: "edit", line: lineFixture() });
    const none = await editUnitsNamed("Edit units of GIX");
    expect(await none.findByLabelText("Units you hold now")).toHaveValue("12");
    expect(asked).toEqual([]);
  });

  test("a child's page keeps the one figure, that child's", async () => {
    childrenOn([MIRA, LEO]);
    const asked = owners();
    const { calls, user } = open(
      { mode: "edit", line: lineFixture() },
      { owner: { id: "c-1", name: "Mira" } },
    );
    const dialog = await editUnitsNamed("Edit units of GIX · Mira");
    const total = await dialog.findByLabelText("Units you hold now");
    await user.clear(total);
    await user.type(total, "13");
    await user.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.record).toEqual([
        expect.objectContaining({ units: "1", owner_child_id: "c-1" }),
      ]),
    );
    expect(calls.record[0]).not.toHaveProperty("children");
    expect(asked).toEqual([]);
  });

  test("units moved to a child: the rows, the summary, the body, the toast and an Undo of both", async () => {
    childrenOn([MIRA, LEO]);
    const asked = owners();
    const { calls, user } = open(
      { mode: "edit", line: lineFixture() },
      {
        preview: () => ({
          units_after: "10",
          cash: null,
          converted: false,
          children_after: [{ child_id: "c-1", units_after: "2" }],
        }),
        record: moved,
      },
    );
    const dialog = await editUnitsNamed("Edit units of GIX");
    const rows = within(
      await dialog.findByRole("group", { name: "Units now" }),
    );
    // The rows wait for a fresh read: the group holds skeletons until then.
    const you = await rows.findByLabelText("You");
    expect(you).toHaveValue("12");
    await waitFor(() => expect(you).toHaveFocus());
    expect(rows.getByLabelText("Mira")).toHaveValue("0");
    expect(rows.getByLabelText("Leo")).toHaveValue("1");
    expect(you).toHaveAccessibleDescription("now 12");
    expect(rows.getByLabelText("Leo")).toHaveAccessibleDescription("now 1");
    expect(rows.getByText(/^In all/)).toHaveTextContent("In all 13");
    expect(asked).toEqual(["a-broker"]);

    await user.clear(you);
    await user.type(you, "10");
    await user.clear(rows.getByLabelText("Mira"));
    await user.type(rows.getByLabelText("Mira"), "2");
    expect(rows.getByText(/^In all/)).toHaveTextContent("In all 13 → 13");
    const save = dialog.getByRole("button", { name: "Save" });
    await waitFor(() =>
      expect(summaryOf(save)).toHaveTextContent(
        "2 GIX from you to Mira · cash isn't touched",
      ),
    );
    await user.type(dialog.getByLabelText("Note (optional)"), "Birthday");
    await user.click(save);
    await waitFor(() =>
      expect(calls.record).toEqual([
        {
          type: "adjust",
          instrument_id: "i-gix",
          account_id: "a-broker",
          day: "2026-10-24",
          units: "0",
          children: [{ child_id: "c-1", units: "2" }],
          note: "Birthday",
        },
      ]),
    );
    expect(
      await screen.findByText(
        "Saved: 2 GIX moved from you to Mira at Broker One.",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(calls.undone).toEqual([{ ids: ["e-you", "e-mira"], owner: null }]),
    );
  });

  test("a child's units alone, with Add: the child's summary and toast", async () => {
    childrenOn([MIRA, LEO]);
    owners();
    const { calls, user } = open(
      { mode: "edit", line: lineFixture() },
      {
        preview: () => ({
          units_after: "12",
          cash: null,
          converted: false,
          children_after: [{ child_id: "c-3", units_after: "1.5" }],
        }),
      },
    );
    const dialog = await editUnitsNamed("Edit units of GIX");
    await dialog.findByLabelText("You");
    await user.click(dialog.getByRole("button", { name: "Add" }));
    const rows = within(dialog.getByRole("group", { name: "Units to add" }));
    // Empty, each one: an empty row changes nothing.
    expect(rows.getByLabelText("You")).toHaveValue("");
    expect(rows.getByLabelText("Leo")).toHaveAttribute("placeholder", "0");
    await user.type(rows.getByLabelText("Leo"), "0,5");
    const save = dialog.getByRole("button", { name: "Save" });
    await waitFor(() =>
      expect(summaryOf(save)).toHaveTextContent(
        "Leo will hold 1.5 GIX at Broker One (+0.5) · cash isn't touched",
      ),
    );
    await user.click(save);
    await waitFor(() =>
      expect(calls.record).toEqual([
        expect.objectContaining({
          units: "0.5",
          children: [{ child_id: "c-3", units: "0.5" }],
        }),
      ]),
    );
    expect(
      await screen.findByText("Saved: Leo now holds 1.5 GIX at Broker One."),
    ).toBeInTheDocument();
  });

  test("Take off from the household alone sends today's body", async () => {
    childrenOn([MIRA]);
    owners();
    const { calls, user } = open({ mode: "edit", line: lineFixture() });
    const dialog = await editUnitsNamed("Edit units of GIX");
    await dialog.findByLabelText("You");
    await user.click(dialog.getByRole("button", { name: "Take off" }));
    const rows = within(
      dialog.getByRole("group", { name: "Units to take off" }),
    );
    await user.type(rows.getByLabelText("You"), "1");
    const save = dialog.getByRole("button", { name: "Save" });
    await waitFor(() =>
      expect(summaryOf(save)).toHaveTextContent(
        "You'll hold 11 GIX at Broker One (−1) · cash isn't touched",
      ),
    );
    await user.click(save);
    await waitFor(() =>
      expect(calls.record).toEqual([
        {
          type: "adjust",
          instrument_id: "i-gix",
          account_id: "a-broker",
          day: "2026-10-24",
          units: "-1",
        },
      ]),
    );
    expect(
      await screen.findByText("Saved: you now hold 11 GIX at Broker One."),
    ).toBeInTheDocument();
  });

  test("every owner at once: each one's total, and the split in the toast", async () => {
    childrenOn([MIRA, LEO]);
    owners();
    const { calls, user } = open({ mode: "edit", line: lineFixture() });
    const dialog = await editUnitsNamed("Edit units of GIX");
    const rows = within(
      await dialog.findByRole("group", { name: "Units now" }),
    );
    await rows.findByLabelText("You");
    for (const [name, figure] of [
      ["You", "9"],
      ["Mira", "2"],
      ["Leo", "2"],
    ] as const) {
      await user.clear(rows.getByLabelText(name));
      await user.type(rows.getByLabelText(name), figure);
    }
    const save = dialog.getByRole("button", { name: "Save" });
    await waitFor(() =>
      expect(summaryOf(save)).toHaveTextContent(
        "You 9 · Mira 2 · Leo 2 at Broker One · cash isn't touched",
      ),
    );
    await user.click(save);
    await waitFor(() =>
      expect(calls.record).toEqual([
        expect.objectContaining({
          units: "0",
          children: [
            { child_id: "c-1", units: "2" },
            { child_id: "c-3", units: "1" },
          ],
        }),
      ]),
    );
    expect(
      await screen.findByText(
        "Saved: at Broker One you hold 9 GIX · Mira 2 · Leo 2.",
      ),
    ).toBeInTheDocument();
  });

  test("checked per row on leaving it, and on Save when nothing changes", async () => {
    childrenOn([MIRA, LEO]);
    owners();
    const { calls, user } = open({ mode: "edit", line: lineFixture() });
    const dialog = await editUnitsNamed("Edit units of GIX");
    await dialog.findByLabelText("You");
    const save = dialog.getByRole("button", { name: "Save" });
    await user.click(save);
    expect(
      dialog.getByText("Nothing changes: edit at least one figure."),
    ).toBeInTheDocument();
    expect(dialog.getByLabelText("You")).toHaveFocus();

    await user.click(dialog.getByRole("button", { name: "Take off" }));
    const leo = dialog.getByLabelText("Leo");
    await user.type(leo, "2");
    // Not before leaving the row.
    expect(dialog.queryByText(/take off at most that/)).not.toBeInTheDocument();
    await user.tab();
    expect(
      dialog.getByText("Leo holds 1 at Broker One: take off at most that."),
    ).toBeInTheDocument();
    expect(leo).toHaveAccessibleDescription(
      "Leo holds 1 at Broker One: take off at most that.",
    );

    await user.click(dialog.getByRole("button", { name: "Set total to" }));
    const mira = dialog.getByLabelText("Mira");
    await user.clear(mira);
    await user.type(mira, "x");
    await user.click(save);
    expect(
      dialog.getByText("Enter a number, like 1.2 or 0."),
    ).toBeInTheDocument();
    expect(mira).toHaveFocus();
    expect(calls.record).toEqual([]);
  });

  test("the server's refusal about a child lands on that child's row, by the child's id", async () => {
    childrenOn([MIRA, LEO]);
    owners(() => ({
      household: "12.0000000000",
      children: [
        { child_id: "c-1", units: "2.0000000000" },
        { child_id: "c-3", units: "0.0000000000" },
      ],
    }));
    const conflict = (detail: string, extra: Record<string, string> = {}) =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/conflict",
          title: "Conflict",
          status: 409,
          detail,
          ...extra,
        },
        { status: 409 },
      );
    const refusals = [
      conflict("Mira holds 1 there", { child_id: "c-1" }),
      conflict(
        "Mira held 0 there on that date: take off less, or change the date",
        { child_id: "c-1" },
      ),
      // The household's own dated refusal: no field to point at, said under the form.
      conflict(
        "Later sales or edits need some of these units: on that date you can take at most 0 there",
      ),
    ];
    const { user } = open(
      { mode: "edit", line: lineFixture() },
      { record: () => refusals.shift() },
    );
    const dialog = await editUnitsNamed("Edit units of GIX");
    const mira = await dialog.findByLabelText("Mira");
    await user.clear(mira);
    await user.type(mira, "0");
    await user.click(dialog.getByRole("button", { name: "Save" }));
    expect(
      await dialog.findByText(
        "Mira holds 1 at Broker One: take off at most that.",
      ),
    ).toBeInTheDocument();
    expect(mira).toHaveFocus();
    await user.type(mira, "0");
    await user.click(dialog.getByRole("button", { name: "Save" }));
    expect(
      await dialog.findByText(
        "Mira held 0 there on that date: take off less, or change the date",
      ),
    ).toBeInTheDocument();
    expect(mira).toHaveAccessibleDescription(
      "Mira held 0 there on that date: take off less, or change the date",
    );
    await user.type(mira, "0");
    await user.click(dialog.getByRole("button", { name: "Save" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(
      "Later sales or edits need some of these units: on that date you can take at most 0 there",
    );
  });

  test("an emptied Set row says so on leaving it, and Nothing changes goes once a figure does", async () => {
    childrenOn([MIRA]);
    owners();
    const { user } = open({ mode: "edit", line: lineFixture() });
    const dialog = await editUnitsNamed("Edit units of GIX");
    const mira = await dialog.findByLabelText("Mira");
    await user.click(dialog.getByRole("button", { name: "Save" }));
    expect(
      dialog.getByText("Nothing changes: edit at least one figure."),
    ).toBeInTheDocument();
    await user.clear(mira);
    // A figure changed (cleared): the You row's "nothing changes" no longer holds.
    expect(
      dialog.queryByText("Nothing changes: edit at least one figure."),
    ).not.toBeInTheDocument();
    await user.tab();
    expect(
      dialog.getByText("Enter a number, like 1.2 or 0."),
    ).toBeInTheDocument();
  });

  test("while who holds what is read: rows shaped like the fields, and no Save", async () => {
    childrenOn([MIRA, LEO]);
    let answer!: () => void;
    const ready = new Promise<void>((r) => (answer = r));
    owners(async () => {
      await ready;
      return HttpResponse.json({
        account_id: "a-broker",
        household: "12.0000000000",
        children: [],
      });
    });
    open({ mode: "edit", line: lineFixture() });
    const dialog = await editUnitsNamed("Edit units of GIX");
    const group = await dialog.findByRole("group", { name: "Units now" });
    expect(group.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    answer();
    expect(await dialog.findByLabelText("You")).toHaveValue("12");
    expect(dialog.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  test("a read that fails says so, with Retry", async () => {
    childrenOn([MIRA]);
    let fail = true;
    owners(() =>
      fail
        ? problem(500, "internal", "Boom")
        : { household: "12.0000000000", children: [] },
    );
    const { user } = open({ mode: "edit", line: lineFixture() });
    const dialog = await editUnitsNamed("Edit units of GIX");
    expect(
      await dialog.findByText("Couldn't read who holds what here."),
    ).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    fail = false;
    await user.click(dialog.getByRole("button", { name: "Retry" }));
    expect(await dialog.findByLabelText("You")).toHaveValue("12");
  });

  test("another account: its owners are read and every row refilled", async () => {
    childrenOn([MIRA]);
    const asked = owners((id) =>
      id === "a-wallet"
        ? {
            household: "0.0000000000",
            children: [{ child_id: "c-1", units: "3.0000000000" }],
          }
        : {
            household: "12.0000000000",
            children: [{ child_id: "c-1", units: "0.0000000000" }],
          },
    );
    const { user } = open(
      { mode: "edit", line: lineFixture() },
      { accounts: [accountFixture(), wallet] },
    );
    const dialog = await editUnitsNamed("Edit units of GIX");
    const mira = await dialog.findByLabelText("Mira");
    await user.clear(mira);
    await user.type(mira, "5");
    await user.selectOptions(dialog.getByLabelText("Account"), "a-wallet");
    await waitFor(() => expect(dialog.getByLabelText("Mira")).toHaveValue("3"));
    expect(dialog.getByLabelText("You")).toHaveValue("0");
    expect(asked).toEqual(["a-broker", "a-wallet"]);
  });
});

describe("Edit units with children: the rows start from what is held now", () => {
  /** What the server holds, changed by the test as saves and Undo would change it. */
  const held = { you: "12.0000000000", mira: "0.0000000000" };
  beforeEach(() => {
    held.you = "12.0000000000";
    held.mira = "0.0000000000";
  });
  const serveHeld = () =>
    owners(() => ({
      household: held.you,
      children: [{ child_id: "c-1", units: held.mira }],
    }));

  test("reopened after a change made elsewhere: the rows are the fresh figures, never a cached read", async () => {
    childrenOn([MIRA]);
    serveHeld();
    const calls = serve();
    render(<Reopenable request={{ mode: "edit", line: lineFixture() }} />, {
      wrapper: TestProviders,
    });
    const user = userEvent.setup();
    let dialog = await editUnitsNamed("Edit units of GIX");
    expect(await dialog.findByLabelText("You")).toHaveValue("12");
    await user.click(dialog.getByRole("button", { name: "Cancel" }));

    // Moved in another tab, say: 2 to Mira.
    held.you = "10.0000000000";
    held.mira = "2.0000000000";
    await user.click(screen.getByRole("button", { name: "Open again" }));
    dialog = await editUnitsNamed("Edit units of GIX");
    await waitFor(() => expect(dialog.getByLabelText("You")).toHaveValue("10"));
    expect(dialog.getByLabelText("Mira")).toHaveValue("2");
    expect(dialog.getByLabelText("You")).toHaveAccessibleDescription("now 10");
    // Nothing typed, nothing to do: no summary, and Save writes nothing.
    const save = dialog.getByRole("button", { name: "Save" });
    expect(save).not.toHaveAttribute("aria-describedby");
    await user.click(save);
    expect(
      dialog.getByText("Nothing changes: edit at least one figure."),
    ).toBeInTheDocument();
    expect(calls.record).toEqual([]);
  });

  test("a move, its Undo, then Edit units again: the rows are the units as they are after the Undo", async () => {
    childrenOn([MIRA]);
    serveHeld();
    const calls = serve({
      record: () => {
        held.you = "10.0000000000";
        held.mira = "2.0000000000";
        return moved();
      },
    });
    server.use(
      http.post("/api/v1/investments/entries/undo", async ({ request }) => {
        const { entry_ids } = (await request.json()) as { entry_ids: string[] };
        calls.undone.push({ ids: entry_ids, owner: null });
        held.you = "12.0000000000";
        held.mira = "0.0000000000";
        return HttpResponse.json(entry_ids.map((id) => deletedFixture(id)));
      }),
    );
    render(<Reopenable request={{ mode: "edit", line: lineFixture() }} />, {
      wrapper: TestProviders,
    });
    const user = userEvent.setup();
    let dialog = await editUnitsNamed("Edit units of GIX");
    const you = await dialog.findByLabelText("You");
    await user.clear(you);
    await user.type(you, "10");
    await user.clear(dialog.getByLabelText("Mira"));
    await user.type(dialog.getByLabelText("Mira"), "2");
    await user.click(dialog.getByRole("button", { name: "Save" }));
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls.undone).toHaveLength(1));

    // Reopened at once: well inside any cache's life.
    await user.click(screen.getByRole("button", { name: "Open again" }));
    dialog = await editUnitsNamed("Edit units of GIX");
    await waitFor(() => expect(dialog.getByLabelText("You")).toHaveValue("12"));
    expect(dialog.getByLabelText("Mira")).toHaveValue("0");
    const save = dialog.getByRole("button", { name: "Save" });
    expect(save).not.toHaveAttribute("aria-describedby");
    await user.click(save);
    expect(
      dialog.getByText("Nothing changes: edit at least one figure."),
    ).toBeInTheDocument();
    expect(calls.record).toHaveLength(1);
  });
});

test("a newer read while some rows are typed in: the others follow it, the typed ones stay", async () => {
  childrenOn([MIRA]);
  const held = { you: "12.0000000000", mira: "0.0000000000" };
  owners(() => ({
    household: held.you,
    children: [{ child_id: "c-1", units: held.mira }],
  }));
  const { calls, user } = open({ mode: "edit", line: lineFixture() });
  const dialog = await editUnitsNamed("Edit units of GIX");
  const you = await dialog.findByLabelText("You");
  await user.clear(you);
  await user.type(you, "11");

  // Mira's units change elsewhere; the window is focused again and the owners read anew.
  held.mira = "3.0000000000";
  act(() => focusManager.setFocused(false));
  act(() => focusManager.setFocused(true));
  const mira = dialog.getByLabelText("Mira");
  await waitFor(() => expect(mira).toHaveAccessibleDescription("now 3"));
  focusManager.setFocused(undefined);
  // Her row follows what she holds now: no change of hers nobody typed.
  expect(mira).toHaveValue("3");
  expect(you).toHaveValue("11");
  const save = dialog.getByRole("button", { name: "Save" });
  await waitFor(() =>
    expect(summaryOf(save)).toHaveTextContent(
      "You'll hold 11 GIX at Broker One (−1) · cash isn't touched",
    ),
  );
  expect(dialog.getByText(/^In all/)).toHaveTextContent("In all 15 → 14");
  await user.click(save);
  await waitFor(() =>
    expect(calls.record).toEqual([
      {
        type: "adjust",
        instrument_id: "i-gix",
        account_id: "a-broker",
        day: "2026-10-24",
        units: "-1",
      },
    ]),
  );
});

test("Edit units says what it is at once, shaped like its form, while the accounts load", async () => {
  serve();
  server.use(
    http.get("/api/v1/accounts", () => new Promise<Response>(() => {})),
  );
  render(<Host request={{ mode: "edit", line: lineFixture() }} />, {
    wrapper: TestProviders,
  });
  const dialog = await screen.findByRole("dialog", {
    name: "Edit units of GIX",
  });
  expect(dialog.querySelector('[aria-busy="true"]')).not.toBeNull();
  expect(within(dialog).queryByRole("button", { name: "Save" })).toBeNull();
});
