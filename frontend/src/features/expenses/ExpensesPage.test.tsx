import { screen, waitFor, within } from "@testing-library/react";
import { delay, http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { counts, page, SYNCED_ACCOUNT, txn } from "./fixtures";
import { renderExpenses } from "./testing";

test("shows the heading, the month and four tabs", async () => {
  renderExpenses("/expenses?month=2026-09");
  expect(
    await screen.findByRole("heading", { name: "Expenses" }),
  ).toBeInTheDocument();
  expect(screen.getByText("September 2026")).toBeInTheDocument();
  expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
    "Transactions",
    "Overview",
    "Rules",
    "Import",
  ]);
});

test("lands on the latest month that still has entries to sort", async () => {
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ latest_unsorted_month: "2026-08" })),
    ),
  );
  const { router } = renderExpenses("/expenses");
  expect(await screen.findByText("August 2026")).toBeInTheDocument();
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({ month: "2026-08" }),
  );
});

test("the month survives a tab change and the switcher moves it", async () => {
  const { router, user } = renderExpenses("/expenses?month=2026-09");
  await user.click(await screen.findByRole("tab", { name: "Rules" }));
  expect(router.state.location.pathname).toBe("/expenses/rules");
  expect(router.state.location.search).toMatchObject({ month: "2026-09" });
  await user.click(screen.getByRole("tab", { name: "Overview" }));
  expect(router.state.location.search).toMatchObject({ month: "2026-09" });
  await user.click(
    await screen.findByRole("button", { name: "Previous month" }),
  );
  expect(router.state.location.search).toMatchObject({ month: "2026-08" });
});

test.each([
  ["/expenses?month=2026-09", true],
  ["/expenses/overview?month=2026-09", true],
  ["/expenses/rules?month=2026-09", false],
  ["/expenses/import?month=2026-09", false],
])("the switcher on %s is shown: %s", async (url, shown) => {
  renderExpenses(url);
  await screen.findByRole("heading", { name: "Expenses" });
  await screen.findByRole("tab", { selected: true });
  if (shown) {
    expect(
      await screen.findByRole("button", { name: "Previous month" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("month-slot-empty")).not.toBeInTheDocument();
  } else {
    expect(
      screen.queryByRole("button", { name: "Previous month" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("September 2026")).not.toBeInTheDocument();
    const slot = screen.getByTestId("month-slot-empty");
    expect(slot).toHaveClass("h-10", "w-52", "sm:w-60");
    expect(slot).toHaveAttribute("aria-hidden", "true");
  }
});

test("the tab strip keeps its place in the DOM whatever the tab", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09");
  const tablist = await screen.findByRole("tablist");
  const index = () =>
    Array.from(tablist.parentElement!.parentElement!.children).indexOf(
      tablist.parentElement!,
    );
  const before = index();
  await user.click(screen.getByRole("tab", { name: "Import" }));
  await screen.findByRole("tab", { name: "Import", selected: true });
  expect(index()).toBe(before);
});

test("rule mode spans a year: no month switcher, and its box keeps the header's height", async () => {
  renderExpenses("/expenses?month=2026-09&rule=r1&year=2026");
  expect(
    await screen.findByRole("heading", { name: "Expenses" }),
  ).toBeInTheDocument();
  await screen.findByRole("tab", { name: "Transactions", selected: true });
  expect(
    screen.queryByRole("button", { name: "Previous month" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("September 2026")).not.toBeInTheDocument();
  const slot = screen.getByTestId("month-slot-empty");
  expect(slot).toHaveClass("h-10", "w-52", "sm:w-60");
  expect(slot).toHaveAttribute("aria-hidden", "true");
});

test("switching tabs leaves rule mode and keeps the month", async () => {
  const { router, user } = renderExpenses(
    "/expenses?month=2026-09&rule=r1&year=2026",
  );
  await user.click(await screen.findByRole("tab", { name: "Overview" }));
  expect(router.state.location.pathname).toBe("/expenses/overview");
  expect(router.state.location.search).toEqual({ month: "2026-09" });
});

test("the switcher reaches a later month that still has entries to sort", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 2) });
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ latest_unsorted_month: "2026-11" })),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-10");
  const next = await screen.findByRole("button", { name: "Next month" });
  await waitFor(() => expect(next).toBeEnabled());
  await user.click(next);
  expect(await screen.findByText("November 2026")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Next month" })).toBeDisabled();
  vi.useRealTimers();
});

test("the heading, tabs and a held place for the month show before anything loads", async () => {
  server.use(
    http.get("/api/v1/transactions/counts", async () => {
      await delay("infinite");
      return HttpResponse.json(counts());
    }),
  );
  renderExpenses("/expenses");
  expect(
    await screen.findByRole("heading", { name: "Expenses" }),
  ).toBeInTheDocument();
  expect(screen.getAllByRole("tab")).toHaveLength(4);
  // The switcher's own fixed box, so its arrival moves nothing.
  expect(screen.getByTestId("month-placeholder")).toHaveClass(
    "h-10",
    "w-52",
    "sm:w-60",
  );
  // After a beat the body shows it is loading rather than sitting blank.
  expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  expect(
    await screen.findByText("Loading…", {}, { timeout: 1000 }),
  ).toBeInTheDocument();
});

test("Add transaction sits in the transactions table's header, not the page header", async () => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([txn({ id: "t1", description: "Corner Bakery" })]),
      ),
    ),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ triage: 1, all: 1 })),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09");
  const add = await screen.findByRole("button", { name: "Add transaction" });
  expect(screen.getByTestId("table-toolbar")).toContainElement(add);
  // The month switcher is alone on the right of the page header.
  const header = screen
    .getByRole("heading", { name: "Expenses" })
    .closest("header")!;
  expect(
    within(header).queryByRole("button", { name: "Add transaction" }),
  ).not.toBeInTheDocument();
  expect(
    within(header).getByRole("button", { name: "Previous month" }),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("tab", { name: "Rules" }));
  await screen.findByRole("tab", { name: "Rules", selected: true });
  expect(
    screen.queryByRole("button", { name: "Add transaction" }),
  ).not.toBeInTheDocument();
});

test("no account, no Add transaction", async () => {
  renderExpenses("/expenses?month=2026-09", { accounts: [] });
  await screen.findByRole("heading", {
    name: "Connect a bank to see your transactions",
  });
  expect(
    screen.queryByRole("button", { name: "Add transaction" }),
  ).not.toBeInTheDocument();
});

test("no account shown in Expenses, no Add transaction", async () => {
  renderExpenses("/expenses?month=2026-09", {
    accounts: [{ ...SYNCED_ACCOUNT, in_expenses: false }],
  });
  await screen.findByRole("heading", {
    name: "No account is shown in Expenses",
  });
  expect(
    screen.queryByRole("button", { name: "Add transaction" }),
  ).not.toBeInTheDocument();
});

test("an entry that counts in another month says where it went, and Show goes there", async () => {
  server.use(
    http.post("/api/v1/transactions", () =>
      HttpResponse.json(
        txn({
          id: "m1",
          description: "Corner Bakery",
          source: "manual",
          counts_in_month: "2026-10",
        }),
        { status: 201 },
      ),
    ),
  );
  const navigate = vi.fn();
  const { user } = renderExpenses("/expenses?month=2026-09", { navigate });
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
  expect(
    await screen.findByText("Added “Corner Bakery” to October"),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Show" }));
  const call = navigate.mock.calls[0]?.[0] as {
    to: string;
    search: (prev: Record<string, unknown>) => Record<string, unknown>;
  };
  // The Expenses list by name: a toast can outlive the tab it was raised on.
  expect(call.to).toBe("/expenses");
  expect(call.search({ month: "2026-09", view: "all" })).toEqual({
    month: "2026-10",
    view: "all",
  });
});
