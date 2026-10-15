import { screen, waitFor, within } from "@testing-library/react";
import { delay, http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { counts, page, summary, SYNCED_ACCOUNT, txn } from "../fixtures";
import type { TxnPage } from "../api";
import { renderExpenses } from "../testing";

const account = (o: Record<string, unknown> = {}) => ({
  id: "a1",
  kind: "bank",
  display_name: "CGD",
  last_synced_at: "2026-09-30T07:00:00Z",
  archived_at: null,
  in_expenses: true,
  ...o,
});

test("no accounts points at Accounts and at the import", async () => {
  renderExpenses("/expenses?month=2026-09", { accounts: [] });
  expect(
    await screen.findByRole("heading", {
      name: "Connect a bank to see your transactions",
    }),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Connect a bank" })).toHaveAttribute(
    "href",
    "/admin/accounts",
  );
  expect(
    screen.getByRole("link", { name: "or import past months" }),
  ).toHaveAttribute("href", "/expenses/import");
});

test("waiting for the first sync is not 'no transactions'", async () => {
  renderExpenses("/expenses?month=2026-09", {
    accounts: [account({ last_synced_at: null })],
  });
  expect(
    await screen.findByRole("heading", { name: "Waiting for the first sync" }),
  ).toBeInTheDocument();
  // Beside Go to Accounts, both secondary: nothing here is the one thing to do.
  const add = await screen.findByRole("button", { name: "Add transaction" });
  const go = screen.getByRole("link", { name: "Go to Accounts" });
  expect(add.parentElement).toBe(go.parentElement);
  expect(add.parentElement).toHaveClass("flex", "flex-wrap", "justify-center");
  expect(add).toHaveClass("border-border-strong");
  expect(go).toHaveClass("border-border-strong");
});

test("an empty month says so and when the bank last synced", async () => {
  const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  renderExpenses("/expenses?month=2026-09", {
    accounts: [account({ last_synced_at: twoHoursAgo })],
  });
  expect(
    await screen.findByRole("heading", { name: "No entries in September" }),
  ).toBeInTheDocument();
  expect(screen.getByText("Last synced 2 hours ago")).toBeInTheDocument();
  // The month has no table to hold Add transaction: the empty state does.
  const add = await screen.findByRole("button", { name: "Add transaction" });
  expect(add).toHaveClass("border-border-strong");
  // Its label shows at every width here: an empty state's action says what it does.
  expect(add).toHaveTextContent("Add transaction");
  expect(within(add).getByText("Add transaction")).not.toHaveClass("sr-only");
});

test("an empty month with only accounts kept by hand says where hand entries go", async () => {
  renderExpenses("/expenses?month=2026-09", {
    accounts: [
      account({ id: "a-wallet", kind: "manual", display_name: "Wallet" }),
    ],
  });
  expect(
    await screen.findByRole("heading", { name: "No entries in September" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Entries you add by hand appear here."),
  ).toBeInTheDocument();
  expect(
    await screen.findByRole("button", { name: "Add transaction" }),
  ).toBeInTheDocument();
});

test("no categories points at Categories", async () => {
  server.use(http.get("/api/v1/categories", () => HttpResponse.json([])));
  renderExpenses("/expenses?month=2026-09");
  expect(
    await screen.findByRole("heading", {
      name: "Add categories to start categorising",
    }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: "Manage categories" }),
  ).toHaveAttribute("href", "/admin/categories");
  // Nothing could be categorised yet: no Add transaction either.
  expect(
    screen.queryByRole("button", { name: "Add transaction" }),
  ).not.toBeInTheDocument();
});

describe("adding the first entry of an empty month", () => {
  // The month is empty until the POST lands; then it holds an older entry and the new one,
  // so landing on the first row by chance would not pass.
  const serveMonth = () => {
    let added = false;
    server.use(
      http.post("/api/v1/transactions", () => {
        added = true;
        return HttpResponse.json(
          txn({
            id: "m1",
            description: "Corner Bakery",
            source: "manual",
            search_text: "Corner Bakery",
          }),
          { status: 201 },
        );
      }),
      http.get("/api/v1/transactions/counts", () =>
        HttpResponse.json(
          added ? counts({ triage: 2, all: 2 }) : counts({ triage: 0, all: 0 }),
        ),
      ),
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(
          page(
            added
              ? [
                  txn({ id: "t1", description: "Village Butcher" }),
                  txn({
                    id: "m1",
                    description: "Corner Bakery",
                    source: "manual",
                    search_text: "Corner Bakery",
                  }),
                ]
              : [],
          ),
        ),
      ),
    );
  };
  const addOne = async (user: ReturnType<typeof renderExpenses>["user"]) => {
    await screen.findByRole("heading", { name: "No entries in September" });
    await user.click(
      await screen.findByRole("button", { name: "Add transaction" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Add a transaction",
    });
    await user.type(
      within(dialog).getByLabelText("Description"),
      "Corner Bakery",
    );
    await user.type(within(dialog).getByLabelText("Amount (EUR)"), "3.50");
    await user.click(
      within(dialog).getByRole("button", { name: "Add transaction" }),
    );
  };

  test("the table that replaces the empty state puts the keyboard on the new entry", async () => {
    serveMonth();
    const { user } = renderExpenses("/expenses?month=2026-09", {
      accounts: [account({ currency: "EUR" })],
    });
    await addOne(user);
    const picker = await screen.findByRole("combobox", {
      name: /Category for Corner Bakery/,
    });
    await waitFor(() => expect(picker).toHaveFocus());
  });

  describe("on a phone", () => {
    beforeEach(() => {
      vi.spyOn(window, "matchMedia").mockImplementation(
        (q: string) =>
          ({
            matches: false,
            media: q,
            addEventListener() {},
            removeEventListener() {},
          }) as never,
      );
    });

    test("the list that replaces the empty state puts focus on the new entry's row", async () => {
      serveMonth();
      const { user } = renderExpenses("/expenses?month=2026-09", {
        accounts: [account({ currency: "EUR" })],
      });
      await addOne(user);
      const row = await screen.findByRole("button", { name: /Corner Bakery/ });
      await waitFor(() => expect(row).toHaveFocus());
    });
  });
});

describe("a month imported as totals", () => {
  beforeEach(() =>
    server.use(
      http.get("/api/v1/expenses/summary", () =>
        HttpResponse.json(summary({ source: "imported" })),
      ),
      http.get("/api/v1/transactions/counts", () =>
        HttpResponse.json(counts({ triage: 0, all: 0 })),
      ),
    ),
  );

  test("offers Add transaction beside See where the money went", async () => {
    renderExpenses("/expenses?month=2026-09");
    await screen.findByRole("heading", {
      name: "September was imported as totals",
    });
    const add = await screen.findByRole("button", { name: "Add transaction" });
    const see = screen.getByRole("link", { name: "See where the money went" });
    expect(add.parentElement).toBe(see.parentElement);
    expect(add.parentElement).toHaveClass(
      "flex",
      "flex-wrap",
      "justify-center",
    );
  });

  test("with no account shown in Expenses, only See where the money went", async () => {
    renderExpenses("/expenses?month=2026-09", {
      accounts: [account({ in_expenses: false })],
    });
    await screen.findByRole("heading", {
      name: "September was imported as totals",
    });
    expect(
      screen.getByRole("link", { name: "See where the money went" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add transaction" }),
    ).not.toBeInTheDocument();
  });
});

test("a fully sorted month celebrates quietly and points at the next one", async () => {
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(
        counts({ triage: 0, all: 58, latest_unsorted_month: "2026-08" }),
      ),
    ),
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(
        summary({ spent: "1842.3000", booked: 58, sorted: 58 }),
      ),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=triage");
  expect(
    await screen.findByText(
      "September is fully categorised ✓ — 58 entries, €1,842.30 spent",
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "See overview" })).toHaveAttribute(
    "href",
    expect.stringContaining("/expenses/overview"),
  );
  expect(
    screen.getByRole("link", { name: /Next month to categorise: August/ }),
  ).toBeInTheDocument();
});

test("hide sorted refetches the page", async () => {
  let calls = 0;
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(
        counts({ triage: 1, all: 2, latest_unsorted_month: "2026-09" }),
      ),
    ),
    http.get("/api/v1/transactions", () => {
      calls++;
      return HttpResponse.json(
        page([
          txn({ id: "t1" }),
          txn({
            id: "t2",
            classification: "excluded",
            triage_source: "manual",
          }),
        ]),
      );
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  const hide = await screen.findByRole("button", {
    name: "Hide categorised (1)",
  });
  // Anything clickable looks like a button.
  expect(hide).toHaveClass("border-border-strong", "min-h-10");
  await user.click(hide);
  await waitFor(() => expect(calls).toBeGreaterThanOrEqual(2));
});

test("archived-only accounts with entries still show the table", async () => {
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ triage: 1, all: 1 })),
    ),
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(page([txn({ id: "t1" })])),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=triage", {
    accounts: [account({ archived_at: "2026-01-01T00:00:00Z" })],
  });
  expect(await screen.findByRole("grid")).toBeInTheDocument();
});

test("no categories with entries still show the table", async () => {
  server.use(
    http.get("/api/v1/categories", () => HttpResponse.json([])),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ triage: 1, all: 1 })),
    ),
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(page([txn({ id: "t1" })])),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=triage");
  expect(await screen.findByRole("grid")).toBeInTheDocument();
});

test("the sorted card shows without the spent figure while the summary fails", async () => {
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ triage: 0, all: 1 })),
    ),
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json({}, { status: 500 }),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=triage");
  expect(
    await screen.findByText("September is fully categorised ✓ — 1 entry"),
  ).toBeInTheDocument();
});

test("cards show placeholders after a beat while the month loads, not a blank page", async () => {
  server.use(
    http.get("/api/v1/expenses/summary", async () => {
      await delay("infinite");
      return HttpResponse.json(summary());
    }),
    http.get("/api/v1/transactions/counts", async () => {
      await delay("infinite");
      return HttpResponse.json(counts());
    }),
  );
  renderExpenses("/expenses?month=2026-09");
  await screen.findByRole("tablist");
  // Nothing flashes for a fast answer…
  expect(screen.queryByTestId("summary-skeleton")).not.toBeInTheDocument();
  expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  // …but a slow one gets card-shaped placeholders.
  expect(await screen.findByTestId("summary-skeleton")).toHaveClass(
    "h-36",
    "animate-pulse",
  );
  // The table's placeholder keeps its own beat, which may start a render later: wait for it.
  expect(await screen.findByText("Loading…")).toBeInTheDocument();
});

test("the table body shows a placeholder while its first page loads", async () => {
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ triage: 1, all: 1 })),
    ),
    http.get("/api/v1/transactions", async () => {
      await delay("infinite");
      return HttpResponse.json(page([]));
    }),
  );
  renderExpenses("/expenses?month=2026-09");
  await screen.findByRole("grid", { name: "Transactions" });
  expect(await screen.findByText("Loading…")).toBeInTheDocument();
});

describe("on a phone", () => {
  beforeEach(() => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (q: string) =>
        ({
          matches: false,
          media: q,
          addEventListener() {},
          removeEventListener() {},
        }) as never,
    );
  });

  test("a fully sorted month shows the same card", async () => {
    server.use(
      http.get("/api/v1/transactions/counts", () =>
        HttpResponse.json(counts({ triage: 0, all: 58 })),
      ),
      http.get("/api/v1/expenses/summary", () =>
        HttpResponse.json(summary({ spent: "1842.3000" })),
      ),
    );
    renderExpenses("/expenses?month=2026-09&view=triage");
    expect(
      await screen.findByText(/September is fully categorised ✓ — 58 entries/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "See overview" }),
    ).toBeInTheDocument();
  });

  test("hide sorted refetches the page", async () => {
    let calls = 0;
    server.use(
      http.get("/api/v1/transactions/counts", () =>
        HttpResponse.json(counts({ triage: 1, all: 2 })),
      ),
      http.get("/api/v1/transactions", () => {
        calls++;
        return HttpResponse.json(
          page([
            txn({ id: "t1" }),
            txn({
              id: "t2",
              classification: "excluded",
              triage_source: "manual",
            }),
          ]),
        );
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
    const hide = await screen.findByRole("button", {
      name: "Hide categorised (1)",
    });
    expect(hide).toHaveClass("border-border-strong", "min-h-11");
    await user.click(hide);
    await waitFor(() => expect(calls).toBeGreaterThanOrEqual(2));
  });
});

test("a failed counts request shows an error instead of a blank body", async () => {
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(
        { title: "Boom", detail: "Counts unavailable" },
        { status: 500 },
      ),
    ),
  );
  renderExpenses("/expenses?month=2026-09");
  expect(await screen.findByRole("alert")).toBeInTheDocument();
});

test("when every account is left out of Expenses, it says so and links to Accounts", async () => {
  renderExpenses("/expenses?month=2026-09", {
    accounts: [account({ in_expenses: false })],
  });
  expect(
    await screen.findByRole("heading", {
      name: "No account is shown in Expenses",
    }),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Go to Accounts" })).toHaveAttribute(
    "href",
    "/admin/accounts",
  );
  // Not the first-run copy: accounts exist.
  expect(
    screen.queryByRole("heading", {
      name: "Connect a bank to see your transactions",
    }),
  ).not.toBeInTheDocument();
});

const wide = () =>
  vi.spyOn(window, "matchMedia").mockImplementation(
    (q: string) =>
      ({
        matches: /min-width/.test(q),
        media: q,
        addEventListener() {},
        removeEventListener() {},
      }) as never,
  );

afterEach(() => {
  vi.restoreAllMocks();
});

test("the account filter offers only accounts shown in Expenses", async () => {
  // The phone tests above leave matchMedia narrow; the toolbar filters are the wide layout.
  wide();
  // Entries, so the table (and its filter row) shows instead of an empty state.
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ all: 1 })),
    ),
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(page([txn({ id: "t1" })])),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=all", {
    accounts: [
      { ...SYNCED_ACCOUNT, id: "a1" },
      { ...SYNCED_ACCOUNT, id: "a2", display_name: "Revolut" },
      {
        ...SYNCED_ACCOUNT,
        id: "a3",
        display_name: "Rainy day",
        in_expenses: false,
      },
    ],
  });
  const filter = await screen.findByRole("combobox", { name: "Account" });
  expect(
    within(filter).getByRole("option", { name: "Revolut" }),
  ).toBeInTheDocument();
  expect(
    within(filter).queryByRole("option", { name: "Rainy day" }),
  ).not.toBeInTheDocument();
});

test("one shown account and one hidden: no account filter", async () => {
  wide();
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ all: 1 })),
    ),
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(page([txn({ id: "t1" })])),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=all", {
    accounts: [
      { ...SYNCED_ACCOUNT, id: "a1" },
      {
        ...SYNCED_ACCOUNT,
        id: "a3",
        display_name: "Rainy day",
        in_expenses: false,
      },
    ],
  });
  await screen.findByRole("grid", { name: "Transactions" });
  expect(
    screen.queryByRole("combobox", { name: "Account" }),
  ).not.toBeInTheDocument();
});

test("a never-synced shown bank waits for its first sync, even if a hidden one has synced", async () => {
  renderExpenses("/expenses?month=2026-09", {
    accounts: [
      account({ id: "a1", last_synced_at: null }),
      account({ id: "a2", display_name: "Rainy day", in_expenses: false }),
    ],
  });
  expect(
    await screen.findByRole("heading", { name: "Waiting for the first sync" }),
  ).toBeInTheDocument();
});

describe("rule mode: the entries a rule's year count counted", () => {
  const RULE = {
    id: "r1",
    pattern: "corner grocer",
    label: null,
    amount: null,
    action: "categorise",
    category_ids: ["c-food"],
    month_shift: { months_earlier: 0, next_month_from_day: null },
    is_recurring: false,
    enabled: true,
    paused: false,
    matched_this_year: 14,
    matched_year: 2026,
    last_match: "2026-09-27",
    created_at: "2026-01-01T00:00:00Z",
  };
  const byRule = (o: Parameters<typeof txn>[0] = {}) =>
    txn({
      classification: "categorised",
      category_id: "c-food",
      triage_source: "rule",
      rule: { id: "r1", pattern: "corner grocer", label: null },
      ...o,
    });
  let seen: URLSearchParams[];
  let entries: () => TxnPage;
  beforeEach(() => {
    seen = [];
    entries = () =>
      page(
        [
          byRule({ id: "t1" }),
          byRule({
            id: "t2",
            effective_date: "2026-03-02",
            booking_date: "2026-03-02",
            counts_in_month: "2026-03",
          }),
        ],
        { total: 14, next_cursor: "c2" },
      );
    server.use(
      http.get("/api/v1/rules", () => HttpResponse.json([RULE])),
      http.get("/api/v1/transactions", ({ request }) => {
        seen.push(new URL(request.url).searchParams);
        return HttpResponse.json(entries());
      }),
      http.get("/api/v1/transactions/counts", () =>
        HttpResponse.json(counts({ triage: 3, rule: 5, all: 9 })),
      ),
      http.get("/api/v1/expenses/summary", () =>
        HttpResponse.json(summary({ spent: "100.0000", booked: 9, sorted: 6 })),
      ),
    );
  });

  test("lists the rule's year, with no month, views, summary or Add", async () => {
    const { router } = renderExpenses(
      "/expenses?month=2026-09&rule=r1&year=2026",
    );
    expect(
      await screen.findByText("14 entries matched by “corner grocer” in 2026"),
    ).toBeInTheDocument();
    const query = seen.at(-1)!;
    expect(query.get("rule_id")).toBe("r1");
    expect(query.get("year")).toBe("2026");
    expect(query.get("view")).toBe("all");
    expect(query.has("month")).toBe(false);
    // Entries from several months, in one list.
    const grid = screen.getByRole("grid", { name: "Transactions" });
    expect(within(grid).getAllByRole("row")).toHaveLength(3);
    expect(screen.getByText("1–2 of 14")).toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: "Show" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Spent")).not.toBeInTheDocument();
    expect(screen.queryByTestId("summary-skeleton")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add transaction" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Previous month" }),
    ).not.toBeInTheDocument();
    // The filters stay: they narrow within the rule's entries.
    expect(
      screen.getByRole("searchbox", { name: "Search" }),
    ).toBeInTheDocument();
    // The landing view is never written while the rule is set.
    await new Promise((r) => setTimeout(r, 50));
    expect(router.state.location.search).not.toHaveProperty("view");
  });

  test("Back to September 2026 returns to the kept month's usual view", async () => {
    const { router, user } = renderExpenses(
      "/expenses?month=2026-09&rule=r1&year=2026",
    );
    await user.click(
      await screen.findByRole("button", { name: "Back to September 2026" }),
    );
    await waitFor(() =>
      expect(router.state.location.search).toEqual({
        month: "2026-09",
        // The landing view, picked as usual from the month's counts.
        view: "triage",
      }),
    );
    expect(
      await screen.findByRole("button", { name: "Previous month" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Show" })).toBeInTheDocument();
    expect(screen.getByText("Spent")).toBeInTheDocument();
    expect(seen.at(-1)!.get("month")).toBe("2026-09");
    expect(seen.at(-1)!.has("rule_id")).toBe(false);
    // It replaced the rule-mode entry, as the browser's Back would leave it: no way "forward"
    // into the list just left, and one Back less to reach where the link was clicked.
    expect(router.history.length).toBe(1);
  });

  test("a link without a year means this year", async () => {
    const thisYear = new Date().getFullYear();
    renderExpenses("/expenses?month=2026-09&rule=r1");
    expect(
      await screen.findByText(
        `14 entries matched by “corner grocer” in ${thisYear}`,
      ),
    ).toBeInTheDocument();
    expect(seen.at(-1)!.get("year")).toBe(String(thisYear));
  });

  test("a filter narrows within the rule's entries", async () => {
    const { user } = renderExpenses(
      "/expenses?month=2026-09&rule=r1&year=2026",
    );
    await user.type(
      await screen.findByRole("searchbox", { name: "Search" }),
      "braga",
    );
    await waitFor(() => expect(seen.at(-1)!.get("q")).toBe("braga"));
    const query = seen.at(-1)!;
    expect(query.get("rule_id")).toBe("r1");
    expect(query.get("year")).toBe("2026");
  });

  test("no entry left in the rule's list: says what the list holds, with the way back", async () => {
    entries = () => page([]);
    const { router, user } = renderExpenses(
      "/expenses?month=2026-09&rule=r1&year=2026",
    );
    expect(
      await screen.findByRole("heading", {
        name: "No entries matched by “corner grocer” in 2026",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "The entries this rule sorted in 2026 show here. Any you categorise differently leave the list.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    // One way back, not one in the toolbar and another in the empty state.
    expect(
      screen.getAllByRole("button", { name: "Back to September 2026" }),
    ).toHaveLength(1);
    await user.click(
      screen.getByRole("button", { name: "Back to September 2026" }),
    );
    await waitFor(() =>
      expect(router.state.location.search).not.toHaveProperty("rule"),
    );
  });

  test("a rule that no longer exists says so, with the way back", async () => {
    const { router, user } = renderExpenses(
      "/expenses?month=2026-09&rule=gone&year=2026",
    );
    expect(
      await screen.findByRole("heading", {
        name: "This rule no longer exists.",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Back to September 2026" }),
    );
    await waitFor(() =>
      expect(router.state.location.search).not.toHaveProperty("year"),
    );
  });

  const recategorise = () =>
    server.use(
      http.put("/api/v1/transactions/:id/triage", ({ params }) =>
        HttpResponse.json({
          previous: [
            {
              id: String(params.id),
              classification: "categorised",
              category_id: "c-food",
              triage_source: "rule",
              rule_id: "r1",
              suggested_rule_id: null,
              transfer_peer_id: null,
            },
          ],
          rule: null,
          applied: 0,
        }),
      ),
    );
  const byRuleRequests = () => seen.filter((q) => q.get("rule_id") === "r1");

  test("after a change, the count's link reads the list afresh", async () => {
    recategorise();
    const { user } = renderExpenses("/expenses/rules?month=2026-09");
    await user.click(
      await screen.findByRole("link", {
        name: "Show the 14 entries “corner grocer” matched in 2026",
      }),
    );
    const box = (
      await screen.findAllByRole("combobox", {
        name: /Category for Corner Grocer/,
      })
    )[0]!;
    expect(byRuleRequests()).toHaveLength(1);
    box.focus();
    await user.keyboard("{Enter}rent{Enter}");
    await screen.findByRole("button", { name: "Undo" });
    await user.click(screen.getByRole("tab", { name: "Rules" }));
    await user.click(
      await screen.findByRole("link", {
        name: "Show the 14 entries “corner grocer” matched in 2026",
      }),
    );
    // Within the list's 30 s staleTime: still a fresh read, so the list is what was counted.
    await waitFor(() => expect(byRuleRequests()).toHaveLength(2));
  });

  test("no month counts are read, and a pick is announced without a count left", async () => {
    recategorise();
    const countsAsked: URLSearchParams[] = [];
    server.use(
      http.get("/api/v1/transactions/counts", ({ request }) => {
        countsAsked.push(new URL(request.url).searchParams);
        return HttpResponse.json(counts({ triage: 3, rule: 5, all: 9 }));
      }),
    );
    const { user } = renderExpenses(
      "/expenses?month=2026-09&rule=r1&year=2026",
    );
    const box = (
      await screen.findAllByRole("combobox", {
        name: /Category for Corner Grocer/,
      })
    )[0]!;
    box.focus();
    await user.keyboard("{Enter}rent{Enter}");
    await waitFor(() =>
      expect(
        Array.from(
          document.querySelectorAll<HTMLElement>('[role="status"].sr-only'),
        ).map((e) => e.textContent),
      ).toContain("Rent assigned."),
    );
    // The page's own landing read has no month; the table's month counts are never read.
    expect(countsAsked.filter((q) => q.has("month"))).toHaveLength(0);
  });

  test("another rule's link starts its list afresh: no filter carried over", async () => {
    server.use(
      http.get("/api/v1/rules", () =>
        HttpResponse.json([RULE, { ...RULE, id: "r2", pattern: "edp" }]),
      ),
    );
    const { router, user } = renderExpenses(
      "/expenses?month=2026-09&rule=r1&year=2026",
    );
    await user.type(
      await screen.findByRole("searchbox", { name: "Search" }),
      "braga",
    );
    await waitFor(() => expect(seen.at(-1)!.get("q")).toBe("braga"));
    await router.navigate({
      to: "/expenses/{-$tab}",
      params: { tab: undefined },
      search: { month: "2026-09", rule: "r2", year: 2026 },
    });
    expect(
      await screen.findByText("14 entries matched by “edp” in 2026"),
    ).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "Search" })).toHaveValue("");
    const last = seen.at(-1)!;
    expect(last.get("rule_id")).toBe("r2");
    expect(last.has("q")).toBe(false);
  });

  test("rules that fail to load still leave the way back", async () => {
    server.use(
      http.get("/api/v1/rules", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 }),
      ),
    );
    const { router, user } = renderExpenses(
      "/expenses?month=2026-09&rule=r1&year=2026",
    );
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Back to September 2026" }),
    );
    await waitFor(() =>
      expect(router.state.location.search).not.toHaveProperty("rule"),
    );
  });

  describe("on a phone", () => {
    beforeEach(() => {
      vi.spyOn(window, "matchMedia").mockImplementation(
        (q: string) =>
          ({
            matches: false,
            media: q,
            addEventListener() {},
            removeEventListener() {},
          }) as never,
      );
    });

    test("the title and Back stand where the views were; Filters and Select stay, Add goes", async () => {
      renderExpenses("/expenses?month=2026-09&rule=r1&year=2026");
      expect(
        await screen.findByText(
          "14 entries matched by “corner grocer” in 2026",
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Back to September 2026" }),
      ).toHaveClass("min-h-11");
      expect(
        screen.queryByRole("group", { name: "Show" }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /^Filters/ }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Select" }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /Add transaction/ }),
      ).not.toBeInTheDocument();
    });
  });
});
