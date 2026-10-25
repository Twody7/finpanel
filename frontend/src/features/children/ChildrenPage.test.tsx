import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  type RouterHistory,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, server } from "@/test/server";
import type { Overview, RecentEntry } from "@/features/investments/api";
import {
  accountFixture,
  coinLine,
  entryFixture,
  lineFixture,
  overviewFixture,
  recentFixture,
} from "@/features/investments/fixtures";
import type { Child } from "./api";
import { ChildrenPage } from "./ChildrenPage";

// Invented names and figures only.
const teo: Child = { id: "c-1", name: "Teo", holdings: 1, accounts: 1 };
const maria: Child = { id: "c-2", name: "Maria", holdings: 1, accounts: 0 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 24, 10, 0) });
});
afterEach(() => vi.useRealTimers());

const teoOverview = overviewFixture({
  worth: "1200.00",
  split: [{ kind: "etf", value: "1200.00", pct: "100.00" }],
  groups: [{ kind: "etf", value: "1200.00", lines: [lineFixture()] }],
  accounts: [{ account_id: "a-broker", value: "1200.00" }],
  owned_accounts: [
    {
      account_id: "a-junior",
      display_name: "Junior savings",
      cash: { amount: "2000.00", currency: "EUR" },
      holdings_value: "0.00",
    },
  ],
});
const mariaOverview = overviewFixture({
  worth: "500.00",
  split: [{ kind: "crypto", value: "500.00", pct: "100.00" }],
  groups: [{ kind: "crypto", value: "500.00", lines: [coinLine()] }],
  owned_accounts: [],
});

/** The server: children's savings on (or off), these children, and each one's overview. */
function serve(opts: {
  enabled?: boolean;
  children?: Child[];
  overviews?: Record<string, Overview>;
  /** Each child's buys and sales, newest first; paged as the API pages them. */
  recent?: Record<string, RecentEntry[]>;
  recentFails?: { count: number };
}) {
  const asked: string[] = [];
  const enabled = opts.enabled ?? true;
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
    http.get("/api/v1/investments/entries/recent", ({ request }) => {
      if (opts.recentFails && opts.recentFails.count > 0) {
        opts.recentFails.count -= 1;
        return HttpResponse.json(
          { title: "Server error", detail: "Something went wrong" },
          { status: 500 },
        );
      }
      const params = new URL(request.url).searchParams;
      const all = opts.recent?.[params.get("owner") ?? ""] ?? [];
      const limit = Number(params.get("limit") ?? "4");
      const from = Number(params.get("before") ?? "0");
      const items = all.slice(from, from + limit);
      const more = from + limit < all.length;
      return HttpResponse.json({
        items,
        next: more ? String(from + limit) : null,
      });
    }),
    http.get("/api/v1/household/children", () =>
      HttpResponse.json({ enabled, children: opts.children ?? [] }),
    ),
    http.get("/api/v1/investments/overview", ({ request }) => {
      const owner = new URL(request.url).searchParams.get("owner") ?? "";
      asked.push(owner);
      return HttpResponse.json(
        opts.overviews?.[owner] ?? overviewFixture({ groups: [], split: [] }),
      );
    }),
    http.get("/api/v1/accounts", () =>
      HttpResponse.json([
        accountFixture(),
        accountFixture({
          id: "a-junior",
          display_name: "Junior savings",
          kind: "manual",
          manual_kind: "cash",
          owner_child_id: "c-1",
        }),
      ]),
    ),
  );
  return asked;
}

function showAt(path: string, opts: Parameters<typeof serve>[0]) {
  const asked = serve(opts);
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <ChildrenPageRoute />
      </TestProviders>
    ),
  });
  const children = createRoute({
    getParentRoute: () => rootRoute,
    path: "/children/{-$tab}",
  });
  const admin = createRoute({
    getParentRoute: () => rootRoute,
    path: "/admin/{-$tab}",
  });
  const history: RouterHistory = createMemoryHistory({
    initialEntries: [path],
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([children, admin]),
    history,
  });
  render(<RouterProvider router={router} />);
  return { asked, history, user: userEvent.setup() };
}

/** The page under the root route, so it reads the URL's tab like it does in the app. */
function ChildrenPageRoute() {
  return <ChildrenPage />;
}

test("switched off, it says so and reads nothing", async () => {
  const { asked } = showAt("/children", { enabled: false, children: [teo] });
  expect(
    await screen.findByRole("heading", { name: "Children's savings is off" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Switch it on in Admin → General."),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open Admin" })).toHaveAttribute(
    "href",
    "/admin#children",
  );
  expect(asked).toEqual([]);
});

test("on with no children, it points to Admin to add one", async () => {
  showAt("/children", { children: [] });
  expect(
    await screen.findByRole("heading", { name: "No children yet" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("heading", { level: 1, name: "Children" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Add a child" })).toHaveAttribute(
    "href",
    "/admin#children",
  );
});

test("one child: the name is the heading, with no tabs, and the URL names them", async () => {
  const { asked, history } = showAt("/children", {
    children: [teo],
    overviews: { "c-1": teoOverview },
  });
  expect(
    await screen.findByRole("heading", { level: 1, name: "Teo" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  await waitFor(() => expect(history.location.pathname).toBe("/children/c-1"));
  await waitFor(() => expect(document.title).toMatch(/^Teo · Child — /));
  expect(asked).toContain("c-1");
  expect(asked).not.toContain("");
});

test("each child has a tab with worth, since January and holdings by kind", async () => {
  const { asked, history, user } = showAt("/children/c-2", {
    children: [teo, maria],
    overviews: { "c-1": teoOverview, "c-2": mariaOverview },
  });
  expect(
    await screen.findByRole("heading", { level: 1, name: "Children" }),
  ).toBeInTheDocument();
  const strip = await screen.findByRole("tablist", { name: "Children" });
  const tabs = within(strip).getAllByRole("tab");
  expect(tabs.map((t) => t.textContent)).toEqual(["TTeo", "MMaria"]);
  // The URL picks the tab.
  expect(within(strip).getByRole("tab", { name: "Maria" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const panel = await screen.findByRole("tabpanel", { name: "Maria" });
  const glance = within(
    await within(panel).findByRole("region", {
      name: "Maria's investments at a glance",
    }),
  );
  expect(glance.getByText("Worth today")).toBeInTheDocument();
  expect(glance.getByText("Since January")).toBeInTheDocument();
  expect(glance.getAllByText("€500.00").length).toBeGreaterThan(0);
  const table = within(panel).getByRole("table", { name: "Holdings" });
  expect(
    within(table).getByRole("heading", { name: "Crypto" }),
  ).toBeInTheDocument();
  expect(within(table).getByText("Example Coin")).toBeInTheDocument();

  await user.click(within(strip).getByRole("tab", { name: "Teo" }));
  await waitFor(() => expect(history.location.pathname).toBe("/children/c-1"));
  const teoPanel = await screen.findByRole("tabpanel", { name: "Teo" });
  expect(
    await within(teoPanel).findByText("Global Index Fund"),
  ).toBeInTheDocument();
  expect(asked).toEqual(expect.arrayContaining(["c-1", "c-2"]));
  // The household's own figures are never read here.
  expect(asked).not.toContain("");
});

test("a child's tab lists the accounts in their name, or says how to give them one", async () => {
  const { user } = showAt("/children/c-1", {
    children: [teo, maria],
    overviews: { "c-1": teoOverview, "c-2": mariaOverview },
  });
  const card = within(
    await screen.findByRole("region", { name: "Accounts in their name" }),
  );
  const row = card.getByRole("listitem");
  expect(row).toHaveTextContent("Junior savings");
  expect(row).toHaveTextContent("€2,000.00");
  // What it is moves to the name's tooltip at this size, once the accounts are read.
  await waitFor(() =>
    expect(card.getByText("Junior savings")).toHaveAttribute(
      "title",
      "Junior savings · Physical cash",
    ),
  );
  expect(row).not.toHaveTextContent("Physical cash");

  await user.click(screen.getByRole("tab", { name: "Maria" }));
  const empty = within(
    await screen.findByRole("region", { name: "Accounts in their name" }),
  );
  await waitFor(() =>
    expect(
      empty.getByText(/None yet\. Give one from its Manage account on/),
    ).toBeInTheDocument(),
  );
  expect(empty.getByRole("link", { name: "Admin → Accounts" })).toHaveAttribute(
    "href",
    "/admin/accounts",
  );
  expect(empty.queryByRole("list")).not.toBeInTheDocument();
});

test("an unknown child's address shows the first child instead", async () => {
  const { history } = showAt("/children/gone", {
    children: [teo, maria],
    overviews: { "c-1": teoOverview, "c-2": mariaOverview },
  });
  await waitFor(() => expect(history.location.pathname).toBe("/children/c-1"));
  expect(
    await screen.findByRole("tab", { name: "Teo", selected: true }),
  ).toBeInTheDocument();
});

test("nothing for a child yet: Trade for them, or give them an account", async () => {
  showAt("/children/c-1", {
    children: [{ ...teo, holdings: 0, accounts: 0 }],
    overviews: {
      "c-1": overviewFixture({ groups: [], split: [], owned_accounts: [] }),
    },
  });
  expect(
    await screen.findByRole("heading", {
      level: 2,
      name: "Nothing for Teo yet",
    }),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Trade for Teo, or give Teo one of your accounts."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Trade" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open Accounts" })).toHaveAttribute(
    "href",
    "/admin/accounts",
  );
  expect(
    screen.queryByRole("region", { name: "Accounts in their name" }),
  ).not.toBeInTheDocument();
});

test("accounts but no holdings: start their holdings, the accounts below", async () => {
  showAt("/children/c-1", {
    children: [{ ...teo, holdings: 0 }],
    overviews: {
      "c-1": overviewFixture({
        groups: [],
        split: [],
        owned_accounts: teoOverview.owned_accounts,
      }),
    },
  });
  expect(
    await screen.findByRole("heading", { name: "No holdings for Teo yet" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Add what Teo holds. Prices update on their own."),
  ).toBeInTheDocument();
  expect(
    await screen.findByRole("region", { name: "Accounts in their name" }),
  ).toBeInTheDocument();
});

test("Trade from a child's page opens for that child", async () => {
  const { user } = showAt("/children/c-1", {
    children: [{ ...teo, holdings: 0, accounts: 0 }],
    overviews: {
      "c-1": overviewFixture({ groups: [], split: [], owned_accounts: [] }),
    },
  });
  await user.click(await screen.findByRole("button", { name: "Trade" }));
  expect(
    await screen.findByRole("dialog", { name: "Trade · Teo" }),
  ).toBeInTheDocument();
});

// The row beside the split (Ruling 64, UX review children-row)

const junior = {
  account_id: "a-junior",
  display_name: "Junior savings",
  cash: { amount: "2000.00", currency: "EUR" },
  holdings_value: "300.00",
};
const piggy = {
  account_id: "a-piggy",
  display_name: "Piggy bank",
  cash: { amount: "-15.00", currency: "EUR" },
  holdings_value: "0.00",
};
const broker = {
  account_id: "a-kid-broker",
  display_name: "Kid broker",
  cash: null,
  holdings_value: "0.00",
};

/** Teo with two holdings, so the split shows, and these accounts in his name. */
const withSplit = (owned: Overview["owned_accounts"] = [junior]) =>
  overviewFixture({ owned_accounts: owned });

const gix = lineFixture().instrument;
const exc = coinLine().instrument;
const gone = { ...gix, id: "i-old", symbol: "OLD", name: "Old Fund" };

/** `count` buys of GIX, newest first, a day apart from 23 Oct. */
const buys = (count: number): RecentEntry[] =>
  Array.from({ length: count }, (_, i) =>
    recentFixture({
      id: `e-${i}`,
      day: `2026-10-${String(23 - (i % 20)).padStart(2, "0")}`,
    }),
  );

function showTeo(opts: Partial<Parameters<typeof serve>[0]> = {}) {
  return showAt("/children/c-1", {
    children: [teo],
    overviews: { "c-1": withSplit() },
    ...opts,
  });
}

const region = async (name: string) => screen.findByRole("region", { name });

test("left column: the split then accounts; right: recent activity alone; nothing stretches", async () => {
  showTeo();
  const split = await region("Split");
  const accounts = await region("Accounts in their name");
  const recent = await region("Recent activity");
  const column = split.parentElement!;
  expect([...column.children]).toEqual([split, accounts]);
  expect(column).toHaveClass("flex", "flex-col", "min-w-0");
  const row = column.parentElement!;
  expect([...row.children]).toEqual([column, recent]);
  // Top-aligned; half and half once the row is 44rem wide, never widened by a long name.
  expect(row).toHaveClass(
    "grid-cols-1",
    "items-start",
    "[@container(min-width:44rem)]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]",
  );
  expect(row.parentElement).toHaveClass("[container-type:inline-size]");
  expect(split).not.toHaveClass("h-full");
  expect(recent).not.toHaveClass("flex-1");
  // DOM order is the narrow order and the tab order: Split, Accounts, Recent.
  const follows = (a: Element, b: Element) =>
    a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
  expect(follows(split, accounts)).toBeTruthy();
  expect(follows(accounts, recent)).toBeTruthy();
  // The accounts sit in the row now, above the holdings, never under them.
  const table = screen.getByRole("table", { name: "Holdings" });
  expect(follows(recent, table)).toBeTruthy();
  expect(
    screen.getAllByRole("region", { name: "Accounts in their name" }),
  ).toHaveLength(1);
});

test("with no accounts in their name, the one-line card sits under the split", async () => {
  showTeo({ overviews: { "c-1": withSplit([]) } });
  const split = await region("Split");
  const accounts = await region("Accounts in their name");
  expect([...split.parentElement!.children]).toEqual([split, accounts]);
  expect(
    within(accounts).getByRole("link", { name: /accounts/i }),
  ).toHaveAttribute("href", expect.stringContaining("/admin/accounts"));
});

test("two accounts at most, then +N more expands in place and Show less folds it", async () => {
  const { user } = showTeo({
    overviews: { "c-1": withSplit([piggy, junior, broker]) },
  });
  const card = within(await region("Accounts in their name"));
  // Sorted by name: Junior savings, Kid broker; Piggy bank behind +1 more.
  expect(card.getAllByRole("listitem").map((r) => r.textContent)).toEqual([
    expect.stringContaining("Junior savings"),
    expect.stringContaining("Kid broker"),
  ]);
  const more = card.getByRole("button", { name: "+1 more" });
  expect(more).toHaveAttribute("aria-expanded", "false");
  expect(more).toHaveAttribute("aria-controls", card.getByRole("list").id);
  await user.click(more);
  expect(card.getAllByRole("listitem")).toHaveLength(3);
  const less = card.getByRole("button", { name: "Show less" });
  expect(less).toHaveAttribute("aria-expanded", "true");
  // The control stays the card's last item.
  expect(card.getByRole("list").compareDocumentPosition(less)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  await user.click(less);
  expect(card.getAllByRole("listitem")).toHaveLength(2);
});

test("an account's row: its balance, red below zero, and what it holds in investments", async () => {
  const { user } = showTeo({
    overviews: { "c-1": withSplit([junior, piggy, broker]) },
  });
  const card = within(await region("Accounts in their name"));
  expect(card.queryByRole("button", { name: /more/ })).toBeInTheDocument();
  await user.click(card.getByRole("button", { name: "+1 more" }));
  const [first, second, third] = card.getAllByRole("listitem");
  expect(first).toHaveTextContent("€2,000.00");
  const chip = within(first!).getByTitle("In investments");
  expect(chip).toHaveTextContent("€300.00");
  expect(within(first!).getByText("€300.00 in investments")).toHaveClass(
    "sr-only",
  );
  // Kid broker has no balance and nothing invested.
  expect(second).toHaveTextContent("No balance yet");
  expect(within(second!).queryByTitle("In investments")).toBeNull();
  // Piggy bank is overdrawn.
  expect(within(third!).getByText("−€15.00").closest(".text-danger")).not.toBe(
    null,
  );
});

test("two accounts: no +N more", async () => {
  showTeo({ overviews: { "c-1": withSplit([junior, piggy]) } });
  const card = within(await region("Accounts in their name"));
  expect(card.getAllByRole("listitem")).toHaveLength(2);
  expect(card.queryByRole("button")).not.toBeInTheDocument();
});

test("no buys or sales yet: one line says what will show", async () => {
  showTeo({ recent: { "c-1": [] } });
  const card = within(await region("Recent activity"));
  expect(
    await card.findByText("Nothing yet. Buys and sales you record show here."),
  ).toBeInTheDocument();
  expect(card.queryByRole("list")).not.toBeInTheDocument();
  expect(card.queryByRole("button")).not.toBeInTheDocument();
});

test("recent activity: newest first, Buy and Sell pills, signed amounts, a dash for no cash", async () => {
  showTeo({
    recent: {
      "c-1": [
        recentFixture({
          id: "e-sell",
          day: "2026-10-23",
          type: "sell",
          units: "-0.2500000000",
          price: "1280.0000000000",
          cash_amount: "320.0000",
          instrument: exc,
        }),
        recentFixture({ id: "e-buy", day: "2026-10-20" }),
        recentFixture({
          id: "e-free",
          day: "2025-12-30",
          units: "1.0000000000",
          price: null,
          fees: null,
          cash_amount: null,
          cash_currency: null,
        }),
        recentFixture({
          id: "e-nocash",
          day: "2025-12-29",
          cash_amount: null,
          cash_currency: null,
        }),
      ],
    },
  });
  const card = within(await region("Recent activity"));
  const rows = await card.findAllByRole("listitem");
  expect(rows).toHaveLength(4);
  const [sale, buy, free, nocash] = rows.map((r) => within(r));
  // Date, tag, ticker, units, amount: the reading order.
  expect(rows[0]).toHaveTextContent(/^23 OctSellEEXC0\.25\+€320\.00$/);
  expect(sale!.getByText("Sell")).toHaveClass(
    "rounded-full",
    "border-danger/50",
    "text-danger",
  );
  expect(sale!.getByText("+€320.00").closest(".text-success")).not.toBe(null);
  expect(sale!.getByText("EXC")).toHaveAttribute("title", "Example Coin");
  // A buy's amount is money out: plain, never red; the tag carries the colour.
  expect(buy!.getByText("Buy")).toHaveClass(
    "border-success/60",
    "text-success",
  );
  const out = buy!.getByText("−€201.00");
  expect(out.closest(".text-text")).not.toBe(null);
  expect(out.closest(".text-danger")).toBe(null);
  expect(rows[1]).toHaveTextContent("2");
  // Nothing moved in cash: a dash, never price x units; and another year shows its year.
  expect(free!.getByTitle("No price")).toHaveTextContent("–");
  expect(free!.getByText("30 Dec 25")).toBeInTheDocument();
  // A priced entry with no cash says so, in a fragment.
  expect(nocash!.getByTitle("No cash moved")).toHaveTextContent("–");
  // Four entries: the card shows them all, so no link to more.
  expect(
    card.queryByRole("button", { name: "See all history" }),
  ).not.toBeInTheDocument();
});

test("four entries: all shown, no See all history", async () => {
  showTeo({ recent: { "c-1": buys(4) } });
  const card = within(await region("Recent activity"));
  expect(await card.findAllByRole("listitem")).toHaveLength(4);
  expect(
    card.queryByRole("button", { name: "See all history" }),
  ).not.toBeInTheDocument();
});

test("five entries: four shown, and See all history lists every one; Close returns focus", async () => {
  const { user } = showTeo({ recent: { "c-1": buys(5) } });
  const card = within(await region("Recent activity"));
  expect(await card.findAllByRole("listitem")).toHaveLength(4);
  const seeAll = card.getByRole("button", { name: "See all history" });
  await user.click(seeAll);
  const dialog = within(
    await screen.findByRole("dialog", { name: "History of Teo" }),
  );
  expect(await dialog.findAllByRole("listitem")).toHaveLength(5);
  expect(
    dialog.queryByRole("button", { name: "Show more" }),
  ).not.toBeInTheDocument();
  // Read-only here: deleting stays in a holding's own History.
  expect(dialog.queryByRole("button", { name: /Delete/ })).toBeNull();
  const closes = dialog.getAllByRole("button", { name: "Close" });
  expect(closes.at(-1)).toHaveFocus();
  await user.click(closes.at(-1)!);
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "History of Teo" }),
    ).not.toBeInTheDocument(),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "See all history" }),
    ).toHaveFocus(),
  );
});

test("all history: fifty at first, then Show more adds the rest", async () => {
  const { user } = showTeo({ recent: { "c-1": buys(60) } });
  const card = within(await region("Recent activity"));
  await user.click(
    await card.findByRole("button", { name: "See all history" }),
  );
  const dialog = within(
    await screen.findByRole("dialog", { name: "History of Teo" }),
  );
  expect(await dialog.findAllByRole("listitem")).toHaveLength(50);
  await user.click(dialog.getByRole("button", { name: "Show more" }));
  await waitFor(() => expect(dialog.getAllByRole("listitem")).toHaveLength(60));
  expect(
    dialog.queryByRole("button", { name: "Show more" }),
  ).not.toBeInTheDocument();
});

test("all history: a ticker still held opens its own History; one long gone is plain text", async () => {
  server.use(
    http.get("/api/v1/investments/instruments/:id/entries", () =>
      HttpResponse.json([entryFixture()]),
    ),
  );
  const entries = [
    ...buys(4),
    recentFixture({ id: "e-old", day: "2026-03-01", instrument: gone }),
  ];
  const { user } = showTeo({ recent: { "c-1": entries } });
  await user.click(
    await within(await region("Recent activity")).findByRole("button", {
      name: "See all history",
    }),
  );
  const dialog = within(
    await screen.findByRole("dialog", { name: "History of Teo" }),
  );
  const rows = await dialog.findAllByRole("listitem");
  expect(within(rows[4]!).queryByRole("button")).toBeNull();
  expect(within(rows[4]!).getByText("OLD")).toBeInTheDocument();
  await user.click(within(rows[0]!).getByRole("button", { name: /GIX/ }));
  expect(
    await screen.findByRole("dialog", { name: "History of GIX · Teo" }),
  ).toBeInTheDocument();
  // The list stays open under it.
  expect(
    screen.getByRole("dialog", { name: "History of Teo", hidden: true }),
  ).toBeInTheDocument();
});

test("recent activity that fails to load says so in one line, and Try again reloads it", async () => {
  const { user } = showTeo({
    recent: { "c-1": buys(2) },
    recentFails: { count: 1 },
  });
  const card = within(await region("Recent activity"));
  expect(await card.findByText("Couldn't load recent activity.")).toHaveClass(
    "text-danger",
  );
  expect(card.queryByRole("alert")).toBeNull();
  await user.click(card.getByRole("button", { name: "Try again" }));
  expect(await card.findAllByRole("listitem")).toHaveLength(2);
});

test("one holding, no split: the accounts alone on the left, recent activity on the right", async () => {
  showTeo({ overviews: { "c-1": teoOverview } });
  const accounts = await region("Accounts in their name");
  const recent = await region("Recent activity");
  expect(screen.queryByRole("region", { name: "Split" })).toBeNull();
  const column = accounts.parentElement!;
  expect([...column.children]).toEqual([accounts]);
  const row = column.parentElement!;
  expect([...row.children]).toEqual([column, recent]);
  expect(row).toHaveClass(
    "items-start",
    "[@container(min-width:44rem)]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]",
  );
});
