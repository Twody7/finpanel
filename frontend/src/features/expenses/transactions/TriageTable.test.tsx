import { screen, waitFor, within } from "@testing-library/react";
import { focusManager } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { counts, page, summary, SYNCED_ACCOUNT, txn } from "../fixtures";
import { renderExpenses } from "../testing";

const rows = [
  txn({ id: "t1", description: "Corner Grocer", amount: "-42.1000" }),
  txn({
    id: "t2",
    description: "Farmácia Silva",
    amount: "-12.4000",
    shortlist: ["c-health", "c-child"],
  }),
  txn({
    id: "t3",
    description: "EDP",
    amount: "-61.0200",
    classification: "categorised",
    category_id: "c-food",
    triage_source: "rule",
    rule: { id: "r1", pattern: "edp" },
  }),
  txn({
    id: "t4",
    description: "Card purchase",
    status: "pending",
    booking_date: null,
  }),
];

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(page(rows, { total: 4 })),
    ),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(
        counts({
          triage: 2,
          rule: 1,
          all: 4,
          latest_unsorted_month: "2026-09",
        }),
      ),
    ),
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(summary({ booked: 3, sorted: 1, unsorted: 2 })),
    ),
  );
});

test("a rule-sorted row carries a labelled rule icon in its own column, read with its picker", async () => {
  renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const icon = within(grid).getByRole("img", { name: "Sorted by rule: edp" });
  expect(icon).toHaveAttribute("title", "Sorted by rule: edp");
  // Not a tab stop, and no visible "by rule" line any more: the icon is the cue.
  expect(icon).not.toHaveAttribute("tabindex");
  expect(within(grid).queryByText("by rule")).not.toBeInTheDocument();
  const row = icon.closest("tr") as HTMLElement;
  const cells = within(row).getAllByRole("gridcell");
  expect(cells[5]).toContainElement(icon);
  expect(cells[1]).not.toContainElement(icon);
  // Keyboard users hear the pattern on the picker itself.
  expect(
    within(row).getByRole("combobox", { name: /Category for EDP/ }),
  ).toHaveAccessibleDescription("Sorted by rule: edp");
  // A manual or unsorted row leaves the column empty and its picker undescribed.
  const unsorted = within(grid)
    .getByRole("combobox", { name: /Category for Corner Grocer/ })
    .closest("tr") as HTMLElement;
  expect(within(unsorted).getAllByRole("gridcell")[5]).toBeEmptyDOMElement();
  expect(within(unsorted).getByRole("combobox")).not.toHaveAttribute(
    "aria-describedby",
  );
});

test("a matched transfer reads as matched automatically, with a neutral amount", async () => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page(
          [
            txn({
              id: "t9",
              description: "Transfer from Current",
              amount: "250.0000",
              account_name: "Savings",
              classification: "transfer",
              triage_source: "transfer_match",
              transfer_peer: {
                id: "t10",
                account_name: "Current",
                amount: "-250.0000",
                currency: "EUR",
                effective_date: "2026-10-03",
              },
            }),
            txn({ id: "t11", description: "Refund", amount: "12.0000" }),
          ],
          { total: 2 },
        ),
      ),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const icon = within(grid).getByRole("img", { name: "Matched automatically" });
  expect(icon).toHaveAttribute("title", "Matched automatically");
  const row = icon.closest("tr") as HTMLElement;
  expect(
    within(row).getByRole("combobox", { name: /Transfer from Current/ }),
  ).toHaveAccessibleDescription("Matched automatically");
  // Money moving between the household's own accounts is neither in nor out.
  const amount = within(row).getByText("+€250.00");
  expect(amount).not.toHaveClass("text-success");
  // Money that did come in still reads as income.
  const refund = within(grid)
    .getByRole("combobox", { name: /Category for Refund/ })
    .closest("tr") as HTMLElement;
  expect(within(refund).getByText("+€12.00")).toHaveClass("text-success");
});

test("presets show counts and the rows render with their outcome", async () => {
  renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  expect(screen.getByRole("button", { name: "To sort 2" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  expect(screen.getByRole("button", { name: "All 4" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(
    within(grid).getByLabelText("Sorted by rule: edp"),
  ).toBeInTheDocument();
  expect(within(grid).getByText("Sort once booked")).toBeInTheDocument();
  // The footer sits outside the grid so its buttons are not grid tab stops.
  expect(within(grid).queryByText("1–4 of 4")).not.toBeInTheDocument();
  expect(screen.getByText("1–4 of 4")).toBeInTheDocument();
});

test("typing filters the picker and Enter assigns, keeps the row and moves on", async () => {
  let body: unknown;
  server.use(
    http.put("/api/v1/transactions/t1/triage", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({
        previous: [
          {
            id: "t1",
            classification: null,
            category_id: null,
            triage_source: null,
            rule_id: null,
            suggested_rule_id: null,
            transfer_peer_id: null,
          },
        ],
        rule: null,
        applied: 0,
      });
    }),
  );
  let gets = 0;
  server.use(
    http.get("/api/v1/transactions", () => {
      gets += 1;
      // Any refetch would see the sorted row drop out of the To sort list.
      return HttpResponse.json(
        page(gets === 1 ? rows : rows.slice(1), { total: 4 }),
      );
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  const first = await screen.findByRole("combobox", {
    name: /Category for Corner Grocer/,
  });
  first.focus();
  await user.keyboard("fo{Enter}");
  await waitFor(() =>
    expect(body).toEqual({
      outcome: { kind: "category", category_id: "c-food" },
    }),
  );
  // Returning to the tab must not refetch the list and drop the sorted row.
  await new Promise((r) => setTimeout(r, 20));
  focusManager.setFocused(false);
  focusManager.setFocused(undefined);
  await new Promise((r) => setTimeout(r, 80));
  expect(gets).toBe(1);
  expect(screen.getByText("Corner Grocer")).toBeInTheDocument(); // stays in place
  expect(
    screen.getByRole("combobox", { name: /Category for Farmácia Silva/ }),
  ).toHaveFocus();
});

test("number keys pick from a shortlist", async () => {
  let body: unknown;
  server.use(
    http.put("/api/v1/transactions/t2/triage", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ previous: [], rule: null, applied: 0 });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (
    await screen.findByRole("combobox", { name: /Category for Farmácia Silva/ })
  ).focus();
  await user.keyboard("2");
  await waitFor(() =>
    expect(body).toEqual({
      outcome: { kind: "category", category_id: "c-child" },
    }),
  );
});

test("switching preset writes the view to the URL", async () => {
  const { router, user } = renderExpenses("/expenses?month=2026-09&view=all");
  await user.click(await screen.findByRole("button", { name: "By rule 1" }));
  expect(router.state.location.search).toMatchObject({
    view: "rule",
    month: "2026-09",
  });
});

test("next page uses the cursor", async () => {
  const seen: (string | null)[] = [];
  server.use(
    http.get("/api/v1/transactions", ({ request }) => {
      const cursor = new URL(request.url).searchParams.get("cursor");
      seen.push(cursor);
      return HttpResponse.json(
        cursor
          ? page([txn({ id: "t9" })], {
              total: 101,
              start_index: 100,
              prev_cursor: "p",
            })
          : page(rows, { total: 101, next_cursor: "n" }),
      );
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  await user.click(await screen.findByRole("button", { name: "Next" }));
  expect(await screen.findByText("101–101 of 101")).toBeInTheDocument();
  expect(seen).toContain("n");
});

const emptyUndo = { previous: [], rule: null, applied: 0 };

test("a new page starts on its first row, with the selection cleared", async () => {
  server.use(
    http.get("/api/v1/transactions", ({ request }) => {
      const cursor = new URL(request.url).searchParams.get("cursor");
      return HttpResponse.json(
        cursor
          ? page([txn({ id: "t9", description: "Next page row" })], {
              total: 3,
              start_index: 2,
              prev_cursor: "p",
            })
          : page(rows.slice(0, 2), { total: 3, next_cursor: "n" }),
      );
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  (
    await screen.findByRole("combobox", { name: /Category for Farmácia Silva/ })
  ).focus();
  await user.keyboard("{ArrowDown}");
  expect(
    await screen.findByRole("combobox", { name: /Category for Next page row/ }),
  ).toHaveFocus();
});

test("Enter on the Next button pages instead of opening a picker", async () => {
  const seen: (string | null)[] = [];
  server.use(
    http.get("/api/v1/transactions", ({ request }) => {
      const cursor = new URL(request.url).searchParams.get("cursor");
      seen.push(cursor);
      return HttpResponse.json(
        page(rows, { total: 101, next_cursor: cursor ? null : "n" }),
      );
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  const next = await screen.findByRole("button", { name: "Next" });
  next.focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(seen).toContain("n"));
});

test("bulk selection sorts the selected booked rows and skips pending ones", async () => {
  let body: unknown;
  server.use(
    http.post("/api/v1/transactions/triage", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json(emptyUndo);
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  await user.click(
    await screen.findByRole("checkbox", { name: "Select Corner Grocer" }),
  );
  await user.click(
    screen.getByRole("checkbox", { name: "Select Farmácia Silva" }),
  );
  await user.click(
    screen.getByRole("checkbox", { name: "Select Card purchase" }),
  );
  screen.getByRole("combobox", { name: /Category for Corner Grocer/ }).focus();
  await user.keyboard("fo{Enter}");
  await waitFor(() =>
    expect(body).toEqual({
      ids: ["t1", "t2"],
      outcome: { kind: "category", category_id: "c-food" },
    }),
  );
});

test("a selection with no booked rows on this page falls back to the active row", async () => {
  let single: unknown;
  let bulk = false;
  server.use(
    http.put("/api/v1/transactions/t1/triage", async ({ request }) => {
      single = await request.json();
      return HttpResponse.json(emptyUndo);
    }),
    http.post("/api/v1/transactions/triage", () => {
      bulk = true;
      return HttpResponse.json(emptyUndo);
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  await user.click(
    await screen.findByRole("checkbox", { name: "Select Card purchase" }),
  );
  screen.getByRole("combobox", { name: /Category for Corner Grocer/ }).focus();
  await user.keyboard("fo{Enter}");
  await waitFor(() => expect(single).toBeTruthy());
  expect(bulk).toBe(false);
});

test("Delete clears the active row's sorting", async () => {
  let hit = false;
  server.use(
    http.delete("/api/v1/transactions/t3/triage", () => {
      hit = true;
      return HttpResponse.json(emptyUndo);
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  (await screen.findByRole("combobox", { name: /Category for EDP/ })).focus();
  await user.keyboard("{Delete}");
  await waitFor(() => expect(hit).toBe(true));
});

test("] and [ step the month in the URL", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 2) });
  const { router, user } = renderExpenses("/expenses?month=2026-09&view=all");
  (
    await screen.findByRole("combobox", { name: /Category for Corner Grocer/ })
  ).focus();
  await user.keyboard("]");
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({ month: "2026-10" }),
  );
  await user.keyboard("[[");
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({ month: "2026-09" }),
  );
});

test("the account filter only appears with more than one account", async () => {
  const first = renderExpenses("/expenses?month=2026-09&view=all", {
    accounts: [{ ...SYNCED_ACCOUNT, id: "a1", display_name: "Acc a1" }],
  });
  await screen.findByRole("grid", { name: "Transactions" });
  expect(screen.queryByLabelText("Account")).not.toBeInTheDocument();
  void first;
});

test("with two accounts the account filter is offered", async () => {
  renderExpenses("/expenses?month=2026-09&view=all", {
    accounts: [
      { ...SYNCED_ACCOUNT, id: "a1" },
      { ...SYNCED_ACCOUNT, id: "a2", display_name: "Revolut" },
    ],
  });
  expect(await screen.findByLabelText("Account")).toBeInTheDocument();
});

test("changing a filter returns to the first page", async () => {
  const seen: { cursor: string | null; category: string | null }[] = [];
  server.use(
    http.get("/api/v1/transactions", ({ request }) => {
      const u = new URL(request.url).searchParams;
      seen.push({ cursor: u.get("cursor"), category: u.get("category_id") });
      return HttpResponse.json(
        page(rows, {
          total: 101,
          next_cursor: "n",
          prev_cursor: u.get("cursor") ? "p" : null,
        }),
      );
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  await user.click(await screen.findByRole("button", { name: "Next" }));
  await waitFor(() => expect(seen.some((s) => s.cursor === "n")).toBe(true));
  await user.selectOptions(screen.getByLabelText("Category"), "c-food");
  await waitFor(() =>
    expect(seen.at(-1)).toEqual({ cursor: null, category: "c-food" }),
  );
});

test("a failed assignment shows the error and does not throw", async () => {
  const unhandled = vi.fn();
  window.addEventListener("unhandledrejection", unhandled);
  server.use(
    http.put("/api/v1/transactions/t1/triage", () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/conflict",
          title: "conflict",
          status: 409,
          detail: "That entry changed; refresh and try again.",
        },
        { status: 409 },
      ),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  (
    await screen.findByRole("combobox", { name: /Category for Corner Grocer/ })
  ).focus();
  await user.keyboard("fo{Enter}");
  expect(
    await screen.findByText("That entry changed; refresh and try again."),
  ).toBeInTheDocument();
  window.removeEventListener("unhandledrejection", unhandled);
  expect(unhandled).not.toHaveBeenCalled();
});

test("Shift+Enter assigns, then opens the Remember dialog prefilled from the row", async () => {
  server.use(
    http.put("/api/v1/transactions/t1/triage", () =>
      HttpResponse.json({
        previous: [
          {
            id: "t1",
            classification: null,
            category_id: null,
            triage_source: null,
            rule_id: null,
            suggested_rule_id: null,
            transfer_peer_id: null,
          },
        ],
        rule: null,
        applied: 0,
      }),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (
    await screen.findByRole("combobox", { name: /Category for Corner Grocer/ })
  ).focus();
  await user.keyboard("fo{Shift>}{Enter}{/Shift}");
  expect(
    await screen.findByLabelText("Matches when the description contains"),
  ).toHaveValue("corner grocer");
  expect(screen.getByRole("button", { name: "Save rule" })).toBeInTheDocument();
});

describe("opening the Remember dialog", () => {
  const rule = {
    id: "r1",
    pattern: "edp",
    action: "categorise",
    category_ids: ["c-food"],
    is_recurring: false,
    enabled: true,
    paused: false,
    matched_this_year: 3,
    last_match: "2026-09-01",
    created_at: "2026-01-01T00:00:00Z",
  };
  beforeEach(() => {
    server.use(http.get("/api/v1/rules", () => HttpResponse.json([rule])));
  });

  test("Remember on a sorted row's menu prefills from its outcome", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("button", { name: /More actions for EDP/ }),
    );
    await user.click(
      await screen.findByRole("menuitem", {
        name: "Remember for similar entries",
      }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Remember for similar entries",
      }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("dialog")).getByLabelText("Category"),
    ).toHaveValue("c:c-food");
  });

  test("Edit rule on a rule-sorted row opens that rule", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=all");
    await user.click(
      await screen.findByRole("button", { name: /More actions for EDP/ }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Edit rule “edp”…" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Edit rule" }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText("Matches when the description contains"),
    ).toHaveValue("edp");
  });

  test("the assignment toast's Remember action opens the dialog", async () => {
    server.use(
      http.put("/api/v1/transactions/t1/triage", () =>
        HttpResponse.json({
          previous: [
            {
              id: "t1",
              classification: null,
              category_id: null,
              triage_source: null,
              rule_id: null,
              suggested_rule_id: null,
              transfer_peer_id: null,
            },
          ],
          rule: null,
          applied: 0,
        }),
      ),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
    (
      await screen.findByRole("combobox", { name: /Category for Corner Grocer/ })
    ).focus();
    await user.keyboard("fo{Enter}");
    await user.click(await screen.findByRole("button", { name: "Remember" }));
    expect(
      await screen.findByLabelText("Matches when the description contains"),
    ).toHaveValue("corner grocer");
  });
});

test("rows a new rule sorts stay in place, shown sorted by it, without refetching the list", async () => {
  const twin = txn({
    id: "t5",
    description: "Corner Grocer Braga",
    counterparty_name: "Corner Grocer Braga",
  });
  let gets = 0;
  let countsGets = 0;
  let summaryGets = 0;
  server.use(
    http.get("/api/v1/transactions/counts", () => {
      countsGets += 1;
      return HttpResponse.json(
        counts({
          triage: 2,
          rule: 1,
          all: 4,
          latest_unsorted_month: "2026-09",
        }),
      );
    }),
    http.get("/api/v1/expenses/summary", () => {
      summaryGets += 1;
      return HttpResponse.json(summary({ booked: 3, sorted: 1, unsorted: 2 }));
    }),
    http.get("/api/v1/transactions", () => {
      gets += 1;
      // A refetch would drop every sorted row out of the To sort list.
      return HttpResponse.json(
        page(gets === 1 ? [...rows, twin] : [rows[1]!], { total: 5 }),
      );
    }),
    http.put("/api/v1/transactions/t1/triage", () =>
      HttpResponse.json({ previous: [], rule: null, applied: 0 }),
    ),
    http.post("/api/v1/rules/preview", () =>
      HttpResponse.json({
        pattern: "corner grocer",
        matches: 2,
        unsorted_in_month: 1,
        samples: [],
        already_sorted: 0,
        already_sorted_samples: [],
        overlaps: [],
      }),
    ),
    http.post("/api/v1/rules", () =>
      HttpResponse.json(
        {
          rule: {
            id: "r7",
            pattern: "corner grocer",
            action: "categorise",
            category_ids: ["c-food"],
            is_recurring: false,
            enabled: true,
            paused: false,
            matched_this_year: 2,
            last_match: "2026-09-27",
            created_at: "2026-09-30T00:00:00Z",
          },
          applied: 1,
          applied_ids: ["t5"],
        },
        { status: 201 },
      ),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (
    await screen.findByRole("combobox", { name: /Category for Corner Grocer,/ })
  ).focus();
  await user.keyboard("fo{Shift>}{Enter}{/Shift}");
  const save = await screen.findByRole("button", { name: "Save rule" });
  const countsBefore = countsGets;
  const summaryBefore = summaryGets;
  await user.click(save);
  await screen.findByText(/Rule saved · applied to 1 other entry/);
  await waitFor(() => {
    expect(countsGets).toBeGreaterThan(countsBefore);
    expect(summaryGets).toBeGreaterThan(summaryBefore);
  });
  await new Promise((r) => setTimeout(r, 80));
  expect(gets).toBe(1);
  const grid = screen.getByRole("grid", { name: "Transactions" });
  const twinRow = within(grid)
    .getByRole("combobox", { name: /Category for Corner Grocer Braga/ })
    .closest("tr")!;
  expect(within(twinRow).getByText(/Food/)).toBeInTheDocument();
  expect(
    within(twinRow).getByLabelText("Sorted by rule: corner grocer"),
  ).toBeInTheDocument();
  expect(
    within(grid).getByRole("combobox", { name: /Category for Corner Grocer,/ }),
  ).toBeInTheDocument();
});

describe("a still table", () => {
  test("fixed layout with set column widths, and the actions column on every row", async () => {
    renderExpenses("/expenses?month=2026-09&view=all");
    const grid = await screen.findByRole("grid", { name: "Transactions" });
    expect(grid).toHaveClass("table-fixed", "w-full");
    const widths = within(grid)
      .getAllByRole("columnheader")
      .map((th) => th.className.match(/\bw-\S+/)?.[0] ?? null);
    expect(widths).toEqual([
      "w-10",
      "w-20",
      null,
      "w-32",
      "w-56",
      "w-7",
      "w-11",
    ]);
    // The rule column names itself for assistive tech only.
    expect(
      within(grid).getByRole("columnheader", { name: "Sorted by" }),
    ).toHaveClass("w-7");
    // An unsorted row has no actions yet; its ⋯ keeps the column's place, unseen.
    const unsorted = within(grid)
      .getByRole("combobox", { name: /Category for Corner Grocer/ })
      .closest("tr")!;
    const spacer = unsorted.querySelectorAll("td")[6]!.firstElementChild;
    expect(spacer).toHaveClass("invisible");
    expect(spacer).toHaveAttribute("aria-hidden", "true");
    expect(
      screen.queryByRole("button", { name: /More actions for Corner Grocer/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /More actions for EDP/ }),
    ).toBeInTheDocument();
  });

  test("rows are one 48px line: every cell centred, the picker alone in its cell", async () => {
    renderExpenses("/expenses?month=2026-09&view=all");
    const box = await screen.findByRole("combobox", {
      name: /Category for EDP/,
    });
    const row = box.closest("tr")!;
    expect(row).toHaveClass("h-12");
    for (const cell of within(row).getAllByRole("gridcell"))
      expect(cell).toHaveClass("align-middle");
    const cell = box.closest("td")!;
    // The picker is alone in its cell; the rule icon has a column of its own.
    expect(cell.firstElementChild).toBe(box.closest("div"));
    expect(
      within(cell).queryByLabelText(/Sorted by rule/),
    ).not.toBeInTheDocument();
    expect(box).toHaveClass("h-8");
    // No tick and no second line in the date cell: one line, its full text on hover.
    const date = within(row).getAllByRole("gridcell")[1]!;
    expect(date).toHaveTextContent(/^27 Sept$/);
    expect(date).toHaveAttribute("title", "27 Sept");
    // Description and its meta share one line; the whole text stays on hover.
    const description = within(row).getAllByRole("gridcell")[2]!;
    expect(description.firstElementChild).toHaveClass("flex", "min-w-0");
    expect(description.firstElementChild).toHaveAttribute(
      "title",
      "EDP · COMPRA 4421 CORNER GROCER",
    );
  });

  test("a sorted row's trigger is the chip itself; an unsorted one is a field", async () => {
    renderExpenses("/expenses?month=2026-09&view=all");
    const sorted = await screen.findByRole("combobox", {
      name: /Category for EDP/,
    });
    expect(sorted).toHaveClass(
      "inline-flex",
      "max-w-full",
      "bg-surface-subtle",
    );
    expect(sorted).not.toHaveClass("w-full");
    expect(sorted).toHaveTextContent("Food");
    expect(sorted).not.toHaveTextContent("✓");
    expect(sorted.querySelector("svg.lucide-chevron-down")).toBeInTheDocument();
    const unsorted = screen.getByRole("combobox", {
      name: /Category for Corner Grocer/,
    });
    expect(unsorted).toHaveClass("w-full", "border-input", "bg-surface");
    expect(unsorted).toHaveTextContent("Choose…");
  });

  test("filters share one line: hidden labels, options that say what they show", async () => {
    renderExpenses("/expenses?month=2026-09&view=all", {
      accounts: [
        { ...SYNCED_ACCOUNT, id: "a1" },
        { ...SYNCED_ACCOUNT, id: "a2", display_name: "Revolut" },
      ],
    });
    const category = await screen.findByRole("combobox", { name: "Category" });
    const account = screen.getByRole("combobox", { name: "Account" });
    expect(
      within(category).getByRole("option", { name: "All categories" }),
    ).toBeInTheDocument();
    expect(category).toHaveDisplayValue("All categories");
    expect(account).toHaveDisplayValue("All accounts");
    expect(document.querySelector("label")).toBeNull();
    const searchbox = screen.getByRole("searchbox", { name: "Search" });
    expect(searchbox).toHaveAttribute("placeholder", "Search descriptions");
    const toolbar = screen.getByTestId("table-toolbar");
    expect(toolbar).toHaveClass("min-h-10");
    expect(toolbar.firstElementChild).toHaveClass(
      "flex",
      "flex-wrap",
      "items-end",
    );
    // select -> Select's chevron wrapper -> Select's field -> the toolbar's fixed-width slot.
    expect(category.parentElement!.parentElement!.parentElement).toHaveClass(
      "w-48",
    );
    expect(account.parentElement!.parentElement!.parentElement).toHaveClass(
      "w-48",
    );
    expect(searchbox.closest(".flex-1")).toHaveClass("min-w-48", "max-w-sm");
  });
});

describe("sorting the last row on the default landing", () => {
  const undoOf = (id: string) => ({
    previous: [
      {
        id,
        classification: null,
        category_id: null,
        triage_source: null,
        rule_id: null,
        suggested_rule_id: null,
        transfer_peer_id: null,
      },
    ],
    rule: null,
    applied: 0,
  });
  function lastRow() {
    let sorted = false;
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(page([rows[0]!], { total: 1 })),
      ),
      http.get("/api/v1/transactions/counts", () =>
        HttpResponse.json(
          counts({
            triage: sorted ? 0 : 1,
            all: 1,
            latest_unsorted_month: "2026-09",
          }),
        ),
      ),
      http.put("/api/v1/transactions/t1/triage", () => {
        sorted = true;
        return HttpResponse.json(undoOf("t1"));
      }),
      http.post("/api/v1/transactions/triage/restore", () => {
        sorted = false;
        return HttpResponse.json({});
      }),
    );
  }

  test("the view is written to the URL once, and the sorted card shows", async () => {
    lastRow();
    const { router, user } = renderExpenses("/expenses?month=2026-09");
    const first = await screen.findByRole("combobox", {
      name: /Category for Corner Grocer/,
    });
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ view: "triage" }),
    );
    first.focus();
    await user.keyboard("fo{Enter}");
    expect(await screen.findByText(/September is sorted/)).toBeInTheDocument();
    expect(router.state.location.search).toMatchObject({ view: "triage" });
  });

  test("Cmd+Z still undoes after the sorted card replaced the table", async () => {
    lastRow();
    const { user } = renderExpenses("/expenses?month=2026-09");
    (
      await screen.findByRole("combobox", { name: /Category for Corner Grocer/ })
    ).focus();
    await user.keyboard("fo{Enter}");
    await screen.findByText(/September is sorted/);
    await user.keyboard("{Meta>}z{/Meta}");
    expect(
      await screen.findByRole("combobox", { name: /Category for Corner Grocer/ }),
    ).toBeInTheDocument();
  });

  test("after the undo from the sorted card the restored row has focus, and Cmd+Z keeps going", async () => {
    const done = new Set<string>();
    const restored: { previous: { id: string }[] }[] = [];
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(page([rows[0]!, rows[1]!], { total: 2 })),
      ),
      http.get("/api/v1/transactions/counts", () =>
        HttpResponse.json(
          counts({
            triage: 2 - done.size,
            all: 2,
            latest_unsorted_month: "2026-09",
          }),
        ),
      ),
      http.put("/api/v1/transactions/:id/triage", ({ params }) => {
        done.add(String(params.id));
        return HttpResponse.json(undoOf(String(params.id)));
      }),
      http.post("/api/v1/transactions/triage/restore", async ({ request }) => {
        const body = (await request.json()) as (typeof restored)[number];
        restored.push(body);
        body.previous.forEach((p) => done.delete(p.id));
        return HttpResponse.json({});
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
    (
      await screen.findByRole("combobox", { name: /Category for Corner Grocer/ })
    ).focus();
    await user.keyboard("fo{Enter}");
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: /Category for Farmácia Silva/ }),
      ).toHaveFocus(),
    );
    await user.keyboard("fo{Enter}");
    await screen.findByText(/September is sorted/);
    await user.keyboard("{Meta>}z{/Meta}");
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: /Category for Farmácia Silva/ }),
      ).toHaveFocus(),
    );
    expect(restored.map((r) => r.previous[0]!.id)).toEqual(["t2"]);
    await user.keyboard("{Meta>}z{/Meta}");
    await waitFor(() => expect(restored).toHaveLength(2));
    expect(restored[1]!.previous[0]!.id).toBe("t1");
  });
});

test("] stops at the latest month the switcher allows", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 2) });
  const { router, user } = renderExpenses("/expenses?month=2026-09&view=all");
  (
    await screen.findByRole("combobox", { name: /Category for Corner Grocer/ })
  ).focus();
  const max = await screen.findByRole("button", { name: "Next month" });
  await user.keyboard("]]]]");
  await waitFor(() => expect(max).toBeDisabled());
  const month = (router.state.location.search as { month: string }).month;
  expect(month).toBe("2026-10");
});

test("a toast's Undo restores its own entry, not the newest", async () => {
  const snap = (id: string) => ({
    id,
    classification: null,
    category_id: null,
    triage_source: null,
    rule_id: null,
    suggested_rule_id: null,
    transfer_peer_id: null,
  });
  const restored: unknown[] = [];
  server.use(
    http.put("/api/v1/transactions/:id/triage", ({ params }) =>
      HttpResponse.json({
        previous: [snap(String(params.id))],
        rule: null,
        applied: 0,
      }),
    ),
    http.post("/api/v1/transactions/triage/restore", async ({ request }) => {
      restored.push(await request.json());
      return HttpResponse.json({});
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (
    await screen.findByRole("combobox", { name: /Category for Corner Grocer/ })
  ).focus();
  await user.keyboard("fo{Enter}");
  await waitFor(() =>
    expect(
      screen.getByRole("combobox", { name: /Category for Farmácia Silva/ }),
    ).toHaveFocus(),
  );
  await user.keyboard("fo{Enter}");
  // Two sortings with the same wording: both toasts stay, each with its own Undo.
  const undos = await screen.findAllByRole("button", { name: "Undo" });
  expect(undos).toHaveLength(2);
  await user.click(undos[0]!);
  await waitFor(() => expect(restored).toHaveLength(1));
  expect(restored[0]).toEqual({ previous: [snap("t1")] });
  // The newest entry is still on the stack for Cmd+Z.
  await user.keyboard("{Meta>}z{/Meta}");
  await waitFor(() => expect(restored).toHaveLength(2));
  expect(restored[1]).toEqual({ previous: [snap("t2")] });
});

test("after an undo the list is marked stale without refetching under the person", async () => {
  let gets = 0;
  server.use(
    http.get("/api/v1/transactions", () => {
      gets += 1;
      return HttpResponse.json(page(rows, { total: 4 }));
    }),
    http.put("/api/v1/transactions/t1/triage", () =>
      HttpResponse.json({
        previous: [
          {
            id: "t1",
            classification: null,
            category_id: null,
            triage_source: null,
            rule_id: null,
            suggested_rule_id: null,
            transfer_peer_id: null,
          },
        ],
        rule: null,
        applied: 0,
      }),
    ),
    http.post("/api/v1/transactions/triage/restore", () =>
      HttpResponse.json({}),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (
    await screen.findByRole("combobox", { name: /Category for Corner Grocer/ })
  ).focus();
  await user.keyboard("fo{Enter}");
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  await new Promise((r) => setTimeout(r, 80));
  // Not refetched straight away: the optimistic rows stay put...
  expect(gets).toBe(1);
  // ...but stale, so coming back to the list brings back what the snapshot cannot, such as
  // a transfer pair's ⇄ label.
  await user.click(screen.getByRole("button", { name: "Previous month" }));
  await waitFor(() => expect(gets).toBe(2));
  await user.click(await screen.findByRole("button", { name: "Next month" }));
  await waitFor(() => expect(gets).toBe(3));
});

describe("with Hide amounts on", () => {
  beforeEach(() => localStorage.setItem("finpanel.hideAmounts", "true"));
  afterEach(() => localStorage.removeItem("finpanel.hideAmounts"));

  test("a transaction's own amount stays readable: triage needs it", async () => {
    renderExpenses("/expenses?month=2026-09&view=all");
    const grid = await screen.findByRole("grid", { name: "Transactions" });
    const row = within(grid)
      .getByRole("combobox", { name: /Category for Corner Grocer/ })
      .closest("tr") as HTMLElement;
    const amount = within(row).getByText("\u2212€42.10");
    expect(amount.closest('[aria-hidden="true"]')).toBeNull();
    expect(within(row).queryByText("hidden")).not.toBeInTheDocument();
  });
});
