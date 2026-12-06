import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { delay, http, HttpResponse } from "msw";
import { server } from "@/test/server";
import {
  BILL,
  CATEGORIES,
  counts,
  page,
  SYNCED_ACCOUNT,
  txn,
} from "../fixtures";
import { renderExpenses, searchSchema } from "../testing";
import { TRACKER_CATEGORIES, tracker } from "@/features/trackers/fixtures";
import { renderTrackerEntries } from "@/features/trackers/testing";

beforeEach(() => {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as never;
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({ id: "t1", description: "Corner Grocer" }),
          txn({
            id: "t2",
            description: "Farmácia Silva",
            shortlist: ["c-health", "c-child"],
          }),
          txn({ id: "t3", description: "Café Central", status: "pending" }),
        ]),
      ),
    ),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(
        counts({ triage: 3, all: 3, latest_unsorted_month: "2026-09" }),
      ),
    ),
  );
});
afterEach(() => {
  // restore the desktop default from setup.ts
  window.matchMedia = ((q: string) => ({
    matches: /min-width/.test(q),
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as never;
});

test("rows are tappable and open a bottom sheet with search", async () => {
  let body: unknown;
  server.use(
    http.put("/api/v1/transactions/t1/triage", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ previous: [], rule: null, applied: 0 });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  await user.click(
    await screen.findByRole("button", { name: /Corner Grocer/ }),
  );
  const sheet = await screen.findByRole("dialog", { name: "Corner Grocer" });
  await user.type(screen.getByRole("searchbox"), "foo");
  await user.click(screen.getByRole("button", { name: /Food/ }));
  await waitFor(() =>
    expect(body).toEqual({
      outcome: { kind: "category", category_id: "c-food" },
    }),
  );
  expect(sheet).not.toBeVisible();
});

test("an uncategorised row says so in muted text: the row is the control, not the hint", async () => {
  renderExpenses("/expenses?month=2026-09&view=triage");
  const row = await screen.findByRole("button", { name: /Corner Grocer/ });
  const hint = within(row).getByText("Choose a category");
  // Not link-blue, and no control of its own inside the row's button.
  expect(hint).not.toHaveClass("text-primary");
  expect(hint.closest("a, [role=link]")).toBeNull();
  expect(row).toHaveTextContent(/Choose a category/);
  expect(row).not.toHaveTextContent("Choose…");
});

test("shortlist options are one tap away on the row", async () => {
  let body: unknown;
  server.use(
    http.put("/api/v1/transactions/t2/triage", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ previous: [], rule: null, applied: 0 });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await user.click(
    await screen.findByRole("button", { name: "🩺 Child health" }),
  );
  await waitFor(() =>
    expect(body).toEqual({
      outcome: { kind: "category", category_id: "c-child" },
    }),
  );
});

test("a pending row opens a sheet that says why it waits, with nothing to pick", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  const row = await screen.findByRole("button", { name: /Café Central/ });
  expect(row).toHaveTextContent("Bank still processing");
  await user.click(row);
  const sheet = await screen.findByRole("dialog", { name: "Café Central" });
  expect(
    within(sheet).getByText(
      "The bank is still processing this. You can categorise it once it’s done — the amount may change, or it may disappear.",
    ),
  ).toBeInTheDocument();
  expect(within(sheet).queryByRole("searchbox")).not.toBeInTheDocument();
  expect(within(sheet).queryByRole("switch")).not.toBeInTheDocument();
});

test("the sheet shows the bank's text when it says more than the description, and the row never does", async () => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({
            id: "t1",
            description: "Corner Bakery",
            remittance_information: "CARD 0042 CORNER BAKERY LISBOA",
          }),
          txn({
            id: "t2",
            description: "Bookshop",
            remittance_information: " bookshop ",
          }),
        ]),
      ),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const bakery = await screen.findByRole("button", { name: /Corner Bakery/ });
  expect(bakery).not.toHaveTextContent(/CARD 0042/);
  await user.click(bakery);
  const sheet = await screen.findByRole("dialog", { name: "Corner Bakery" });
  const text = within(sheet).getByText(
    "Bank’s text: CARD 0042 CORNER BAKERY LISBOA",
  );
  expect(text).toHaveClass("text-xs", "text-text-muted", "line-clamp-3");
  // Among the facts, under the amount line, before the search; focus still starts on Close.
  const facts = within(sheet).getByTestId("sheet-facts");
  expect(facts).toContainElement(text);
  expect(text.previousElementSibling).toHaveTextContent(/€42\.10/);
  expect(within(sheet).getByRole("button", { name: "Close" })).toHaveFocus();
  await user.click(within(sheet).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(sheet).not.toBeVisible());

  await user.click(screen.getByRole("button", { name: /Bookshop/ }));
  const plain = await screen.findByRole("dialog", { name: "Bookshop" });
  expect(within(plain).queryByText(/Bank’s text/)).not.toBeInTheDocument();
});

test("filters sit behind a disclosure and the hint line is gone", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await screen.findByRole("button", { name: /Corner Grocer/ });
  expect(screen.queryByText(/assign & remember/)).not.toBeInTheDocument();
  expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Filters (0)" }));
  await user.type(screen.getByRole("searchbox"), "corner");
  expect(
    await screen.findByRole("button", { name: "Filters (1)" }),
  ).toBeInTheDocument();
});

test("the controls row holds Filters, then Select and Add transaction; Add opens the dialog", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  const filters = await screen.findByRole("button", { name: "Filters (0)" });
  const row = filters.parentElement!;
  expect(row).toHaveClass("flex", "justify-between");
  const right = row.lastElementChild as HTMLElement;
  expect(right).toHaveClass("flex", "gap-2");
  const select = within(right).getByRole("button", { name: "Select" });
  const add = await within(right).findByRole("button", {
    name: "Add transaction",
  });
  expect(
    select.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // A 44px square below 640px, its label from there on.
  expect(add).toHaveClass("min-h-11", "max-sm:w-11");
  await user.click(add);
  expect(
    await screen.findByRole("dialog", { name: "Add a transaction" }),
  ).toBeInTheDocument();
});

test("the filters open in the row's reading order: search, account, category", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage", {
    accounts: [
      { ...SYNCED_ACCOUNT, id: "a1" },
      { ...SYNCED_ACCOUNT, id: "a2", display_name: "Revolut" },
    ],
  });
  await user.click(await screen.findByRole("button", { name: "Filters (0)" }));
  const search = screen.getByRole("searchbox", { name: "Search" });
  const account = screen.getByRole("combobox", { name: "Account" });
  const category = screen.getByRole("combobox", { name: "Category" });
  expect(
    search.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    account.compareDocumentPosition(category) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // Full width, with their labels in view.
  expect(screen.getByText("Search", { selector: "label" })).not.toHaveClass(
    "sr-only",
  );
});

test("select mode taps toggle rows and the bulk bar assigns them", async () => {
  let body: unknown;
  server.use(
    http.post("/api/v1/transactions/triage", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ previous: [], rule: null, applied: 2 });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await user.click(await screen.findByRole("button", { name: "Select" }));
  await user.click(screen.getByRole("checkbox", { name: /Corner Grocer/ }));
  await user.click(screen.getByRole("checkbox", { name: /Farmácia Silva/ }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  const dock = screen.getByTestId("bulk-dock");
  const list = screen.getAllByRole("list")[0]!;
  expect(
    list.compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(dock).toHaveClass("sticky", "bottom-0");
  expect(within(dock).getByRole("toolbar")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Exclude" }));
  await waitFor(() =>
    expect(body).toEqual({ ids: ["t1", "t2"], outcome: { kind: "excluded" } }),
  );
});

test("the remember switch opens the rule dialog after picking", async () => {
  server.use(
    http.put("/api/v1/transactions/t1/triage", () =>
      HttpResponse.json({ previous: [], rule: null, applied: 0 }),
    ),
    http.get("/api/v1/rules", () => HttpResponse.json([])),
    http.get("/api/v1/rules/preview", () =>
      HttpResponse.json({ matches: 0, sample: [], conflicts: [] }),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await user.click(
    await screen.findByRole("button", { name: /Corner Grocer/ }),
  );
  await user.click(await screen.findByRole("switch", { name: "Create rule" }));
  await user.click(screen.getByRole("button", { name: /Food/ }));
  expect(
    await screen.findByRole("dialog", {
      name: "New rule",
    }),
  ).toBeInTheDocument();
});

test("the sheet keeps search and Remember fixed; only the options scroll", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await user.click(
    await screen.findByRole("button", { name: /Corner Grocer/ }),
  );
  const sheet = await screen.findByRole("dialog", { name: "Corner Grocer" });
  expect(sheet).toHaveClass("open:flex", "open:flex-col");
  const search = within(sheet).getByRole("searchbox");
  const remember = within(sheet).getByRole("switch");
  const scroller = within(sheet)
    .getByRole("button", { name: /Food/ })
    .closest("ul")!;
  expect(scroller).toHaveClass("overflow-y-auto", "min-h-0", "flex-1");
  expect(scroller).not.toContainElement(search);
  expect(scroller).not.toContainElement(remember);
});

test("a sorted row's sheet clears the outcome with No category, its first choice", async () => {
  let called = false;
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({
            id: "t9",
            description: "EDP",
            classification: "categorised",
            category_id: "c-food",
            triage_source: "manual",
          }),
        ]),
      ),
    ),
    http.delete("/api/v1/transactions/t9/triage", () => {
      called = true;
      return HttpResponse.json({ previous: [], rule: null, applied: 0 });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  await user.click(await screen.findByRole("button", { name: /EDP/ }));
  const sheet = await screen.findByRole("dialog", { name: "EDP" });
  const scroller = within(sheet)
    .getByRole("button", { name: /Food/ })
    .closest("ul")!;
  const first = within(scroller).getAllByRole("button")[0]!;
  expect(first).toHaveAccessibleName("No category");
  expect(first).toHaveClass("text-text-muted");
  // No separate Clear among the sheet's actions any more.
  expect(
    within(sheet).queryByRole("button", { name: "Clear" }),
  ).not.toBeInTheDocument();
  await user.click(first);
  await waitFor(() => expect(called).toBe(true));
  expect(
    await screen.findByRole("button", { name: "Undo" }),
  ).toBeInTheDocument();
});

test("a row to categorise has no No category in its sheet", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await user.click(
    await screen.findByRole("button", { name: /Corner Grocer/ }),
  );
  const sheet = await screen.findByRole("dialog", { name: "Corner Grocer" });
  await within(sheet).findByRole("button", { name: /Food/ });
  expect(
    within(sheet).queryByRole("button", { name: "No category" }),
  ).not.toBeInTheDocument();
});

test("No category with Create rule on still only clears: no rule is offered", async () => {
  let called = false;
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({
            id: "t9",
            description: "EDP",
            classification: "categorised",
            category_id: "c-food",
            triage_source: "manual",
          }),
        ]),
      ),
    ),
    http.delete("/api/v1/transactions/t9/triage", () => {
      called = true;
      return HttpResponse.json({ previous: [], rule: null, applied: 0 });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  await user.click(await screen.findByRole("button", { name: /EDP/ }));
  const sheet = await screen.findByRole("dialog", { name: "EDP" });
  await user.click(within(sheet).getByRole("switch", { name: "Create rule" }));
  await user.click(within(sheet).getByRole("button", { name: "No category" }));
  await waitFor(() => expect(called).toBe(true));
  expect(
    screen.queryByRole("dialog", { name: /rule/i }),
  ).not.toBeInTheDocument();
});

const rule = {
  id: "r1",
  pattern: "edp",
  action: "categorise",
  category_ids: ["c-food"],
  month_shift: { months_earlier: 0, next_month_from_day: null },
  is_recurring: false,
  enabled: true,
  paused: false,
  matched_this_year: 3,
  matched_year: 2026,
  last_match: "2026-09-01",
  created_at: "2026-01-01T00:00:00Z",
};

describe("rows set automatically", () => {
  beforeEach(() => {
    server.use(
      http.get("/api/v1/rules", () => HttpResponse.json([rule])),
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(
          page([
            txn({
              id: "t9",
              description: "EDP",
              classification: "categorised",
              category_id: "c-food",
              triage_source: "rule",
              rule: { id: "r1", pattern: "edp" },
            }),
            txn({
              id: "t10",
              description: "Transfer from Current",
              amount: "250.0000",
              classification: "transfer",
              triage_source: "transfer_match",
            }),
          ]),
        ),
      ),
    );
  });

  test("a rule-set row says which rule, and its sheet offers to update that rule", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const row = await screen.findByRole("button", { name: /EDP/ });
    expect(row).toHaveAccessibleName(/Set by rule “edp”/);
    await user.click(row);
    const sheet = await screen.findByRole("dialog", { name: "EDP" });
    expect(within(sheet).getByText("Set by rule “edp”")).toBeInTheDocument();
    expect(
      within(sheet).getByRole("switch", { name: "Also update rule “edp”" }),
    ).toBeInTheDocument();
    expect(
      within(sheet).queryByRole("switch", { name: /Create rule/ }),
    ).not.toBeInTheDocument();
  });

  test("a matched transfer's sheet offers no rule", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const row = await screen.findByRole("button", {
      name: /Transfer from Current/,
    });
    expect(row).toHaveAccessibleName(/Matched automatically/);
    await user.click(row);
    const sheet = await screen.findByRole("dialog", {
      name: "Transfer from Current",
    });
    expect(
      within(sheet).getByText("Matched automatically"),
    ).toBeInTheDocument();
    expect(within(sheet).queryByRole("switch")).not.toBeInTheDocument();
  });

  test("the sheet marks the current outcome, and tapping it changes nothing", async () => {
    let calls = 0;
    server.use(
      http.put("/api/v1/transactions/t9/triage", () => {
        calls += 1;
        return HttpResponse.json({ previous: [], rule: null, applied: 0 });
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(await screen.findByRole("button", { name: /EDP/ }));
    const sheet = await screen.findByRole("dialog", { name: "EDP" });
    const current = within(sheet).getByRole("button", {
      name: /Food, current/,
    });
    expect(current.querySelector("svg.lucide-check")).toBeInTheDocument();
    await user.click(current);
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toBe(0);
    expect(screen.queryByText("Food assigned")).not.toBeInTheDocument();
  });

  test("a row set by a named rule offers to update it by that name", async () => {
    server.use(
      http.get("/api/v1/rules", () =>
        HttpResponse.json([
          { ...rule, pattern: "bluebird lettings", label: "Flat rent" },
        ]),
      ),
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(
          page([
            txn({
              id: "t11",
              description: "Bluebird Lettings",
              classification: "categorised",
              category_id: "c-food",
              triage_source: "rule",
              rule: {
                id: "r1",
                pattern: "bluebird lettings",
                label: "Flat rent",
              },
            }),
          ]),
        ),
      ),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const row = await screen.findByRole("button", {
      name: /Bluebird Lettings/,
    });
    expect(row).toHaveAccessibleName(/Set by rule “Flat rent”/);
    await user.click(row);
    const sheet = await screen.findByRole("dialog", {
      name: "Bluebird Lettings",
    });
    expect(
      within(sheet).getByRole("switch", {
        name: "Also update rule “Flat rent”",
      }),
    ).toBeInTheDocument();
  });
});

test("pending money in recedes on the phone: never green", async () => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({
            id: "t21",
            description: "Market takings",
            amount: "40.0000",
            status: "pending",
          }),
          txn({ id: "t22", description: "Refund", amount: "12.0000" }),
        ]),
      ),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=all");
  const row = await screen.findByRole("button", { name: /Market takings/ });
  expect(within(row).getByText("+€40.00")).not.toHaveClass("text-success");
  const refund = screen.getByRole("button", { name: /Refund/ });
  expect(within(refund).getByText("+€12.00")).toHaveClass("text-success");
});

test("money in under an expense reads as a refund, not as income", async () => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({
            id: "t20",
            description: "Zara refund",
            amount: "30.0000",
            classification: "categorised",
            category_id: "c-food",
            triage_source: "manual",
          }),
        ]),
      ),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=all");
  const row = await screen.findByRole("button", { name: /Zara refund/ });
  const amount = within(row).getByText("+€30.00");
  expect(amount).not.toHaveClass("text-success");
  expect(amount.parentElement).toHaveTextContent(/refund\s*\+€30\.00$/);
});

test("the sheet's Count in another month opens the month dialog", async () => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({
            id: "t1",
            description: "Corner Grocer",
            classification: "categorised",
            category_id: "c-food",
            triage_source: "manual",
          }),
          txn({ id: "t3", description: "Café Central", status: "pending" }),
        ]),
      ),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await user.click(
    await screen.findByRole("button", { name: /Corner Grocer/ }),
  );
  const sheet = await screen.findByRole("dialog", { name: "Corner Grocer" });
  await user.click(
    within(sheet).getByRole("button", { name: "Count in another month" }),
  );
  expect(
    await screen.findByRole("dialog", { name: "Count in another month" }),
  ).toBeInTheDocument();
});

test("a pending row's sheet has no Count in another month", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await user.click(await screen.findByRole("button", { name: /Café Central/ }));
  const sheet = await screen.findByRole("dialog", { name: "Café Central" });
  expect(
    within(sheet).queryByRole("button", { name: "Count in another month" }),
  ).not.toBeInTheDocument();
});

test("a moved-in row has its note on its own line; a counted-elsewhere row is muted", async () => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({
            id: "m1",
            description: "Gym",
            effective_date: "2026-08-30",
            counts_in_month: "2026-09",
            counts_in_source: "manual",
          }),
          txn({
            id: "e1",
            description: "Salary",
            amount: "1500.0000",
            counts_in_month: "2026-10",
            counts_in_source: "manual",
            counted_elsewhere: true,
          }),
        ]),
      ),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=triage");
  const gym = await screen.findByRole("button", { name: /Gym/ });
  expect(within(gym).getByText("Counts in Sept")).toHaveClass("text-xs");
  const salary = screen.getByRole("button", { name: /Salary/ });
  expect(within(salary).getByText("Counts in Oct")).toBeInTheDocument();
  expect(salary).toHaveClass("text-text-muted");
  expect(within(salary).getByText("+€1,500.00")).not.toHaveClass(
    "text-success",
  );
  expect(within(salary).getByText("Salary")).not.toHaveClass("font-medium");
});

test("an entry added by hand says so on its own line; its sheet edits from the pencil and ends with Delete", async () => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({
            id: "m1",
            description: "Corner Bakery",
            remittance_information: null,
            source: "manual",
          }),
          txn({ id: "t2", description: "Village Butcher" }),
        ]),
      ),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  const bakery = await screen.findByRole("button", { name: /Corner Bakery/ });
  expect(within(bakery).getByText("Added by hand")).toHaveClass("text-xs");
  const butcher = screen.getByRole("button", { name: /Village Butcher/ });
  expect(within(butcher).queryByText(/Added by hand/)).not.toBeInTheDocument();

  await user.click(bakery);
  const sheet = await screen.findByRole("dialog", { name: "Corner Bakery" });
  const names = within(sheet)
    .getAllByRole("button")
    .map((b) => b.textContent);
  expect(names.slice(-1)).toEqual(["Delete transaction"]);
  expect(names).not.toContain("Edit transaction");
  await user.click(
    within(sheet).getByRole("button", { name: "Edit transaction" }),
  );
  expect(
    await screen.findByRole("dialog", { name: "Edit transaction" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("dialog", { name: "Corner Bakery" }),
  ).not.toBeInTheDocument();
});

test("a synced entry's sheet offers neither Edit nor Delete, and says why", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await user.click(
    await screen.findByRole("button", { name: /Corner Grocer/ }),
  );
  const sheet = await screen.findByRole("dialog", { name: "Corner Grocer" });
  const why = within(sheet).getByText(
    "From the bank: its date, description and amount can't be changed.",
  );
  expect(why).toHaveClass("text-xs", "text-text-muted");
  expect(within(sheet).getByTestId("sheet-facts")).toContainElement(why);
  expect(
    within(sheet).queryByRole("button", { name: "Edit transaction" }),
  ).not.toBeInTheDocument();
  expect(
    within(sheet).queryByRole("button", { name: "Delete transaction" }),
  ).not.toBeInTheDocument();
});

describe("searching an entry on the web", () => {
  const bakery = (o: Partial<Parameters<typeof txn>[0]> = {}) =>
    txn({
      id: "t1",
      description: "Corner Bakery",
      search_text: "Corner Bakery",
      ...o,
    });
  const serve = (row: ReturnType<typeof txn>) =>
    server.use(
      http.get("/api/v1/transactions", () => HttpResponse.json(page([row]))),
    );

  const LINK = "Search Google for “Corner Bakery” (opens in a new tab)";

  test("the sheet's web search sits left of its title, a 44px target", async () => {
    serve(
      bakery({
        classification: "categorised",
        category_id: "c-food",
        triage_source: "manual",
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("button", { name: /Corner Bakery/ }),
    );
    const sheet = await screen.findByRole("dialog", { name: "Corner Bakery" });
    const link = await within(sheet).findByRole("link", { name: LINK });
    expect(link).toHaveAttribute(
      "href",
      "https://www.google.com/search?q=Corner%20Bakery",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveAttribute("tabindex", "0");
    expect(link).toHaveClass("h-11", "w-11");
    // Before the title, on the title's line.
    const title = within(sheet).getByRole("heading", { name: "Corner Bakery" });
    expect(link.parentElement).toBe(title.parentElement);
    expect(
      link.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("the sheet opens with focus on Close, not on the web search", async () => {
    serve(bakery());
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("button", { name: /Corner Bakery/ }),
    );
    const sheet = await screen.findByRole("dialog", { name: "Corner Bakery" });
    const link = await within(sheet).findByRole("link", { name: LINK });
    expect(within(sheet).getByRole("button", { name: "Close" })).toHaveFocus();
    expect(link).not.toHaveFocus();
  });

  test("the sheet's actions are a compact two-column grid, with no search among them", async () => {
    serve(
      bakery({
        classification: "categorised",
        category_id: "c-food",
        triage_source: "manual",
        source: "manual",
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("button", { name: /Corner Bakery/ }),
    );
    const sheet = await screen.findByRole("dialog", { name: "Corner Bakery" });
    const grid = (
      await within(sheet).findByRole("button", {
        name: "Count in another month",
      })
    ).parentElement;
    // An entry typed by hand has nothing to look up: no search beside its description.
    expect(
      within(sheet).queryByRole("link", { name: LINK }),
    ).not.toBeInTheDocument();
    expect(grid).toHaveClass("grid", "grid-cols-2");
    const actions = Array.from(grid?.children ?? []);
    // Edit is the pencil in the header now, not one of the actions.
    expect(actions.map((a) => a.textContent?.trim())).toEqual([
      "Count in another month",
      "Delete transaction",
    ]);
    // The rest pair up; the odd last one keeps its own column, not stretched across.
    for (const a of actions) {
      expect(a).not.toHaveClass("col-span-2");
      expect(a).toHaveClass("min-h-10", "w-full");
    }
  });

  test("a pending row's sheet offers it too, and nothing else", async () => {
    serve(bakery({ status: "pending" }));
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("button", { name: /Corner Bakery/ }),
    );
    const sheet = await screen.findByRole("dialog", { name: "Corner Bakery" });
    expect(
      await within(sheet).findByRole("link", { name: LINK }),
    ).toBeInTheDocument();
    // Close is the only button: no actions to offer.
    expect(
      within(sheet)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Close"]);
  });

  test("the list rows themselves carry no search", async () => {
    serve(bakery());
    renderExpenses("/expenses?month=2026-09&view=all");
    const row = await screen.findByRole("button", { name: /Corner Bakery/ });
    expect(screen.queryByRole("link", { name: /Search/ })).toBeNull();
    expect(within(row.closest("li")!).queryAllByRole("button")).toHaveLength(1);
  });

  test("with a Brave key the results open over the sheet, which stays open", async () => {
    serve(bakery());
    server.use(
      searchSchema({ brave: true }),
      http.get("/api/v1/transactions/t1/web-search", () =>
        HttpResponse.json({ query: "Corner Bakery", results: [] }),
      ),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("button", { name: /Corner Bakery/ }),
    );
    const sheet = await screen.findByRole("dialog", { name: "Corner Bakery" });
    await user.click(
      await within(sheet).findByRole("button", {
        name: "Search the web for “Corner Bakery”",
      }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Web results for “Corner Bakery”",
      }),
    ).toBeInTheDocument();
    expect((sheet as HTMLDialogElement).open).toBe(true);
  });
});

test("the sheet offers Link to recurring bill first, and it opens the chooser", async () => {
  server.use(http.get("/api/v1/rules/bills", () => HttpResponse.json([BILL])));
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await user.click(
    await screen.findByRole("button", { name: /Corner Grocer/ }),
  );
  const sheet = await screen.findByRole("dialog", { name: "Corner Grocer" });
  const link = await within(sheet).findByRole("button", {
    name: "Link to recurring bill",
  });
  const actions = link.parentElement as HTMLElement;
  expect(within(actions).getAllByRole("button")[0]).toBe(link);
  await user.click(link);
  expect(
    await screen.findByRole("dialog", { name: "Link to recurring bill" }),
  ).toBeInTheDocument();
});

test("the sheet has no Link to recurring bill without a bill", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await user.click(
    await screen.findByRole("button", { name: /Corner Grocer/ }),
  );
  const sheet = await screen.findByRole("dialog", { name: "Corner Grocer" });
  expect(
    within(sheet).queryByRole("button", { name: "Link to recurring bill" }),
  ).toBeNull();
});

test("a pending row's sheet has no Link to recurring bill, even with a bill", async () => {
  server.use(http.get("/api/v1/rules/bills", () => HttpResponse.json([BILL])));
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  // A booked row's sheet offers it: the bills are read.
  await user.click(
    await screen.findByRole("button", { name: /Corner Grocer/ }),
  );
  const booked = await screen.findByRole("dialog", { name: "Corner Grocer" });
  await within(booked).findByRole("button", { name: "Link to recurring bill" });
  await user.click(within(booked).getByRole("button", { name: "Close" }));
  await user.click(await screen.findByRole("button", { name: /Café Central/ }));
  const pending = await screen.findByRole("dialog", { name: "Café Central" });
  expect(
    within(pending).queryByRole("button", { name: "Link to recurring bill" }),
  ).toBeNull();
});

test("on the phone, a tracker's entry names its tracker and an uncounted side says so", async () => {
  server.use(
    http.get("/api/v1/trackers", () =>
      HttpResponse.json([tracker({ id: "tr-pottery", name: "Pottery stall" })]),
    ),
    http.get("/api/v1/categories", () =>
      HttpResponse.json([...CATEGORIES, ...TRACKER_CATEGORIES]),
    ),
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({
            id: "m1",
            description: "Market day",
            amount: "120.0000",
            classification: "categorised",
            category_id: "c-sales",
            tracker_id: "tr-pottery",
          }),
          txn({
            id: "m2",
            description: "Kiln hire",
            amount: "-35.0000",
            account_id: "a-pottery",
            tracker_id: "tr-pottery",
          }),
        ]),
      ),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=all");
  const market = await screen.findByRole("button", { name: /Market day/ });
  expect(within(market).getByText("Not counted")).toBeInTheDocument();
  expect(market).toHaveTextContent(/Pottery stall ›\s*🏺\s*Sales/);
  const kiln = screen.getByRole("button", { name: /Kiln hire/ });
  expect(within(kiln).getByText(/Pottery stall/)).toBeInTheDocument();
});

test("on the phone, a long chip truncates its own parts instead of collapsing to an ellipsis", async () => {
  server.use(
    http.get("/api/v1/trackers", () =>
      HttpResponse.json([tracker({ id: "tr-pottery", name: "Pottery stall" })]),
    ),
    http.get("/api/v1/categories", () =>
      HttpResponse.json([...CATEGORIES, ...TRACKER_CATEGORIES]),
    ),
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({
            id: "m1",
            description: "Market day",
            amount: "120.0000",
            classification: "categorised",
            category_id: "c-sales",
            tracker_id: "tr-pottery",
          }),
        ]),
      ),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=all");
  const market = await screen.findByRole("button", { name: /Market day/ });
  const chip = within(market).getByTitle(/^Pottery stall › Sales/);
  // An atomic inline-flex chip inside a text-truncating span is cut whole ("✓ …"): the
  // chip sits in a flex line instead, free to shrink, its name and prefix truncating.
  expect(chip).toHaveClass("min-w-0");
  const line = chip.parentElement!;
  expect(line).toHaveClass("flex", "min-w-0");
  expect(line).not.toHaveClass("truncate");
  expect(within(line).getByText("✓")).toHaveClass("shrink-0");
});

describe("a tracker's page on a phone: entries without a date", () => {
  const dated = txn({
    id: "t-bowl",
    description: "Bowl sale",
    amount: "84.0000",
    account_id: "a-pottery",
    account_name: "Pottery account",
    effective_date: "2025-05-10",
    counts_in_month: "2025-05",
    classification: "categorised",
    category_id: "c-sales",
    tracker_id: "tr-pottery",
    triage_source: "manual",
  });
  const sharedDateless = txn({
    id: "t-glaze",
    description: "Glaze tins",
    amount: "-60.0000",
    account_id: "a-everyday",
    account_name: "Everyday",
    effective_date: "2026-11-20",
    counts_in_month: "2026-10",
    classification: "categorised",
    category_id: "c-clay",
    tracker_id: "tr-pottery",
    triage_source: "manual",
    source: "manual",
    date_known: false,
  });

  test("its meta line says No date in words, with no counts-in note", async () => {
    renderTrackerEntries([dated, sharedDateless]);
    const row = await screen.findByRole("button", { name: /Glaze tins/ });
    expect(row).toHaveTextContent("No date · Everyday");
    expect(row).not.toHaveTextContent(/Counts in/);
    expect(row).not.toHaveTextContent(/20 Nov/);
  });

  test("the dateless rows sit in a section under a No date heading", async () => {
    renderTrackerEntries([dated, sharedDateless]);
    await screen.findByRole("button", { name: /Glaze tins/ });
    const heading = screen.getByRole("heading", { level: 3, name: "No date" });
    const section = heading.closest("section")!;
    expect(
      within(section).getByRole("button", { name: /Glaze tins/ }),
    ).toBeInTheDocument();
    expect(
      within(section).queryByRole("button", { name: /Bowl sale/ }),
    ).not.toBeInTheDocument();
  });

  test("dateless rows alone have no heading", async () => {
    renderTrackerEntries([sharedDateless]);
    await screen.findByRole("button", { name: /Glaze tins/ });
    expect(
      screen.queryByRole("heading", { name: "No date" }),
    ).not.toBeInTheDocument();
  });

  test("a later page that starts inside the dateless rows opens with the No date heading", async () => {
    // The dated rows came on an earlier page: this one has only dateless rows.
    renderTrackerEntries([sharedDateless], { page: { prev_cursor: "p1" } });
    await screen.findByRole("button", { name: /Glaze tins/ });
    const heading = screen.getByRole("heading", { level: 3, name: "No date" });
    expect(
      within(heading.closest("section")!).getByRole("button", {
        name: /Glaze tins/,
      }),
    ).toBeInTheDocument();
  });

  test("its sheet on a shared account: the tracker's categories, the note, no No category or month", async () => {
    const { user } = renderTrackerEntries([sharedDateless]);
    await user.click(await screen.findByRole("button", { name: /Glaze tins/ }));
    const sheet = await screen.findByRole("dialog", { name: "Glaze tins" });
    expect(within(sheet).getByRole("button", { name: /Sales/ })).toBeTruthy();
    for (const name of [
      /Food/,
      /Internal transfer/,
      /Exclude/,
      /^Clear$/,
      /No category/,
      /Count in another month/,
    ])
      expect(
        within(sheet).queryByRole("button", { name }),
      ).not.toBeInTheDocument();
    expect(
      within(sheet).getByText(
        "It has no date, so it stays in one of Pottery stall's categories. Give it a date with the pencil above.",
      ),
    ).toBeInTheDocument();
    expect(
      within(sheet).getByRole("button", { name: "Edit transaction" }),
    ).toBeInTheDocument();
  });
});

describe("the sheet is the entry's view", () => {
  const BAKERY = txn({
    id: "m1",
    description: "Corner Bakery",
    counterparty_name: "Corner Bakery",
    remittance_information: null,
    amount: "-3.5000",
    source: "manual",
    account_name: "Wallet",
  });
  const GROCER = txn({ id: "t1", description: "Corner Grocer" });
  const serve = (rows: { current: ReturnType<typeof txn>[] }) =>
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(page(rows.current)),
      ),
    );
  /** Escape on an open dialog: jsdom has no `cancel` of its own. */
  const escape = (dialog: HTMLElement) =>
    fireEvent(dialog, new Event("cancel", { cancelable: true }));

  test("under its title and before the search: the signed amount, the full date and the account", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
    await user.click(
      await screen.findByRole("button", { name: /Corner Grocer/ }),
    );
    const sheet = await screen.findByRole("dialog", { name: "Corner Grocer" });
    const facts = within(sheet).getByTestId("sheet-facts");
    expect(facts).toHaveClass("text-sm");
    const first = facts.firstElementChild as HTMLElement;
    expect(first).toHaveTextContent(/€42\.10/);
    expect(first).toHaveTextContent(/27 Sept 2026 · CGD/);
    const amount = within(first).getByText(/€42\.10/);
    expect(amount).toHaveClass("font-medium");
    // Money out stays in the body colour.
    expect(amount).not.toHaveClass("text-success");
    expect(
      facts.compareDocumentPosition(within(sheet).getByRole("searchbox")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // A synced entry has no pencil.
    expect(
      within(sheet).queryByRole("button", { name: "Edit transaction" }),
    ).not.toBeInTheDocument();
  });

  test("an entry moved to another month, and one paired as a transfer, say so", async () => {
    serve({
      current: [
        txn({
          id: "t5",
          description: "Rent",
          counts_in_month: "2026-10",
          counts_in_source: "manual",
          counted_elsewhere: true,
        }),
        txn({
          id: "t6",
          description: "To savings",
          amount: "-100.0000",
          classification: "transfer",
          triage_source: "transfer_match",
          transfer_peer: {
            id: "p1",
            account_name: "Savings",
            amount: "100.0000",
            currency: "EUR",
            effective_date: "2026-09-28",
          },
        }),
      ],
    });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(await screen.findByRole("button", { name: /Rent/ }));
    let sheet = await screen.findByRole("dialog", { name: "Rent" });
    expect(
      within(within(sheet).getByTestId("sheet-facts")).getByText(
        "Booked 27 Sept · counts in October · set by hand",
      ),
    ).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: /To savings/ }));
    sheet = await screen.findByRole("dialog", { name: "To savings" });
    const facts = within(sheet).getByTestId("sheet-facts");
    expect(
      within(facts).getByText("Paired with Savings · +€100.00 · 28 Sept"),
    ).toBeInTheDocument();
    expect(
      within(facts).getByText("Matched automatically"),
    ).toBeInTheDocument();
  });

  test("a tracker's entry says when it counts nowhere, and names the tracker whose account it is on", async () => {
    server.use(
      http.get("/api/v1/trackers", () =>
        HttpResponse.json([
          tracker({ id: "tr-pottery", name: "Pottery stall" }),
        ]),
      ),
      http.get("/api/v1/categories", () =>
        HttpResponse.json([...CATEGORIES, ...TRACKER_CATEGORIES]),
      ),
    );
    serve({
      current: [
        txn({
          id: "m1",
          description: "Market day",
          amount: "120.0000",
          classification: "categorised",
          category_id: "c-sales",
          tracker_id: "tr-pottery",
        }),
        txn({
          id: "m2",
          description: "Kiln hire",
          amount: "-35.0000",
          account_id: "a-pottery",
          account_name: "Pottery account",
          tracker_id: "tr-pottery",
        }),
      ],
    });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(await screen.findByRole("button", { name: /Market day/ }));
    let sheet = await screen.findByRole("dialog", { name: "Market day" });
    let facts = within(sheet).getByTestId("sheet-facts");
    expect(
      within(facts).getByText(
        "+€120.00 · in Pottery stall only, not in Expenses’ totals",
      ),
    ).toBeInTheDocument();
    expect(within(facts).getByText("Not counted")).toBeInTheDocument();
    // Not counted: never green.
    expect(within(facts).getByText("+€120.00")).not.toHaveClass("text-success");
    await user.click(within(sheet).getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: /Kiln hire/ }));
    sheet = await screen.findByRole("dialog", { name: "Kiln hire" });
    facts = within(sheet).getByTestId("sheet-facts");
    expect(facts.firstElementChild).toHaveTextContent(
      /27 Sept 2026 · Pottery account · Pottery stall/,
    );
  });

  test("a pending entry says why it waits, not that the bank's entries can't change", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
    await user.click(
      await screen.findByRole("button", { name: /Café Central/ }),
    );
    const sheet = await screen.findByRole("dialog", { name: "Café Central" });
    expect(
      within(sheet).getByText(/The bank is still processing this/),
    ).toBeInTheDocument();
    expect(within(sheet).queryByText(/From the bank/)).not.toBeInTheDocument();
  });

  test("an entry added by hand has a pencil left of Close, a 44px target", async () => {
    serve({ current: [BAKERY, GROCER] });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("button", { name: /Corner Bakery/ }),
    );
    const sheet = await screen.findByRole("dialog", { name: "Corner Bakery" });
    const pencil = within(sheet).getByRole("button", {
      name: "Edit transaction",
    });
    const close = within(sheet).getByRole("button", { name: "Close" });
    expect(pencil).toHaveClass("h-11", "w-11", "border");
    expect(pencil.nextElementSibling).toBe(close);
    // Focus still starts on Close: a stray Enter edits nothing.
    expect(close).toHaveFocus();
    expect(within(sheet).queryByText(/From the bank/)).not.toBeInTheDocument();
    expect(
      within(within(sheet).getByTestId("sheet-facts")).getByText(
        /27 Sept 2026 · Wallet/,
      ),
    ).toBeInTheDocument();
  });

  test("the pencil hands over to the editor; Cancel and Escape come back to the sheet, on the pencil", async () => {
    serve({ current: [BAKERY, GROCER] });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("button", { name: /Corner Bakery/ }),
    );
    let sheet = await screen.findByRole("dialog", { name: "Corner Bakery" });
    await user.click(
      within(sheet).getByRole("button", { name: "Edit transaction" }),
    );
    let editor = await screen.findByRole("dialog", {
      name: "Edit transaction",
    });
    expect(
      screen.queryByRole("dialog", { name: "Corner Bakery" }),
    ).not.toBeInTheDocument();
    expect(within(editor).getByLabelText("Description")).toHaveValue(
      "Corner Bakery",
    );
    await user.click(within(editor).getByRole("button", { name: "Cancel" }));
    sheet = await screen.findByRole("dialog", { name: "Corner Bakery" });
    expect(
      screen.queryByRole("dialog", { name: "Edit transaction" }),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(sheet).getByRole("button", { name: "Edit transaction" }),
      ).toHaveFocus(),
    );

    await user.click(
      within(sheet).getByRole("button", { name: "Edit transaction" }),
    );
    editor = await screen.findByRole("dialog", { name: "Edit transaction" });
    escape(editor);
    sheet = await screen.findByRole("dialog", { name: "Corner Bakery" });
    await waitFor(() =>
      expect(
        within(sheet).getByRole("button", { name: "Edit transaction" }),
      ).toHaveFocus(),
    );
  });

  test("the editor's Close closes everything, and the keys go back to the row", async () => {
    serve({ current: [BAKERY, GROCER] });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    const row = await screen.findByRole("button", { name: /Corner Bakery/ });
    await user.click(row);
    const sheet = await screen.findByRole("dialog", { name: "Corner Bakery" });
    await user.click(
      within(sheet).getByRole("button", { name: "Edit transaction" }),
    );
    const editor = await screen.findByRole("dialog", {
      name: "Edit transaction",
    });
    await user.click(within(editor).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: /Corner Bakery/ })).toHaveFocus();
  });

  test("Save comes back to the sheet showing what was saved", async () => {
    const rows = { current: [BAKERY, GROCER] };
    serve(rows);
    const saved = { ...BAKERY, description: "Corner Bakery & Café" };
    server.use(
      // The list reads again slowly: the sheet must not wait for it, nor show the old copy.
      http.get("/api/v1/transactions", async () => {
        if (rows.current[0] === saved) await delay(300);
        return HttpResponse.json(page(rows.current));
      }),
      http.patch("/api/v1/transactions/m1", () => {
        rows.current = [saved, GROCER];
        return HttpResponse.json({
          entry: saved,
          before: {
            effective_date: "2026-09-27",
            amount: "-3.5000",
            description: "Corner Bakery",
            date_known: true,
          },
          previous: [],
        });
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("button", { name: /Corner Bakery/ }),
    );
    const sheet = await screen.findByRole("dialog", { name: "Corner Bakery" });
    await user.click(
      within(sheet).getByRole("button", { name: "Edit transaction" }),
    );
    const editor = await screen.findByRole("dialog", {
      name: "Edit transaction",
    });
    const description = within(editor).getByLabelText("Description");
    await user.clear(description);
    await user.type(description, "Corner Bakery & Café");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    const back = await screen.findByRole("dialog", {
      name: "Corner Bakery & Café",
    });
    await waitFor(() =>
      expect(
        within(back).getByRole("button", { name: "Edit transaction" }),
      ).toHaveFocus(),
    );
    // Once the list has it too, the sheet still reads the saved values.
    await screen.findByRole("button", { name: /^Corner Bakery & Café/ });
    expect(
      screen.getByRole("dialog", { name: "Corner Bakery & Café" }),
    ).toBeInTheDocument();
  });

  test("an edit that moves it to another month keeps the saved copy in the sheet", async () => {
    const rows = { current: [BAKERY, GROCER] };
    serve(rows);
    const saved = {
      ...BAKERY,
      effective_date: "2026-10-03",
      booking_date: "2026-10-03",
      counts_in_month: "2026-10",
    };
    server.use(
      http.patch("/api/v1/transactions/m1", () => {
        rows.current = [GROCER];
        return HttpResponse.json({
          entry: saved,
          before: {
            effective_date: "2026-09-27",
            amount: "-3.5000",
            description: "Corner Bakery",
            date_known: true,
          },
          previous: [],
        });
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("button", { name: /Corner Bakery/ }),
    );
    const sheet = await screen.findByRole("dialog", { name: "Corner Bakery" });
    await user.click(
      within(sheet).getByRole("button", { name: "Edit transaction" }),
    );
    const editor = await screen.findByRole("dialog", {
      name: "Edit transaction",
    });
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    const back = await screen.findByRole("dialog", { name: "Corner Bakery" });
    await waitFor(() =>
      expect(within(back).getByTestId("sheet-facts")).toHaveTextContent(
        /3 Oct 2026/,
      ),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /^Corner Bakery/ }),
      ).not.toBeInTheDocument(),
    );
    expect(within(back).getByTestId("sheet-facts")).toHaveTextContent(
      /3 Oct 2026/,
    );
    // Closed, the keys go to the row now at its place.
    await user.click(within(back).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /Corner Grocer/ }),
      ).toHaveFocus(),
    );
  });

  test("in select mode a tap on an entry added by hand still only ticks it", async () => {
    serve({ current: [BAKERY, GROCER] });
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(await screen.findByRole("button", { name: "Select" }));
    const box = screen.getByRole("checkbox", { name: /Corner Bakery/ });
    await user.click(box);
    expect(box).toBeChecked();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
